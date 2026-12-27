import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * What decides whether a pull request may skip the slow half of CI, run
 * against a throwaway repository.
 *
 * `scripts/ci-scope.sh` is the only thing in ci.yml that can make a required
 * check pass without doing its work, so the cases that matter most here are
 * the ones where it must refuse: any event but a pull request, any file that
 * is not prose, and any checkout it cannot read the change from.
 */

const SCRIPT = path.join(process.cwd(), "scripts/ci-scope.sh");

let root = "";
let repo = "";
let env: NodeJS.ProcessEnv = { ...process.env };

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
  return result.stdout.trim();
}

function write(file: string, content = `${file}\n`): void {
  const full = path.join(repo, file);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content);
}

/**
 * Leaves the repository as actions/checkout leaves a pull request: detached at
 * a merge of the branch into main, with main as the first parent. Main has
 * moved on since the branch was cut, as it usually has.
 */
function pullRequest(change: () => void): void {
  git(repo, "switch", "--quiet", "--detach", "start");
  change();
  git(repo, "add", "--all");
  git(repo, "commit", "--quiet", "--allow-empty", "-m", "change");
  const head = git(repo, "rev-parse", "HEAD");
  git(repo, "switch", "--quiet", "--detach", "main");
  git(repo, "merge", "--quiet", "--no-ff", "--no-edit", head);
}

function scope(
  cwd = repo,
  event: string | undefined = "pull_request",
): { status: number | null; stdout: string; output: string } {
  const file = path.join(root, "github-output");
  writeFileSync(file, "");
  const result = spawnSync("bash", [SCRIPT], {
    cwd,
    env: { ...env, GITHUB_OUTPUT: file, GITHUB_EVENT_NAME: event },
    encoding: "utf8",
  });
  return {
    status: result.status,
    stdout: result.stdout,
    output: readFileSync(file, "utf8"),
  };
}

const SKIPS = { status: 0, output: "text_only=true\n" };
const RUNS = { status: 0, output: "text_only=false\n" };

beforeAll(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "ci-scope-")));
  repo = path.join(root, "repo");

  // Nobody's git configuration, and nothing of the run these tests are in:
  // on GitHub this process has a GITHUB_EVENT_NAME and a GIT_DIR of its own.
  env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (/^(GIT|GITHUB)_/.test(name)) delete env[name];
  }
  Object.assign(env, {
    HOME: root,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Scope test",
    GIT_AUTHOR_EMAIL: "scope@example.test",
    GIT_COMMITTER_NAME: "Scope test",
    GIT_COMMITTER_EMAIL: "scope@example.test",
  });

  git(root, "init", "--quiet", "-b", "main", repo);
  write("README.md");
  write("todo/now/item.md");
  write("docs/guide.md");
  write("src/code.ts", "export const answer = 42;\n".repeat(20));
  // So that moving code.ts out does not read to git as src/ being renamed.
  write("src/stays.ts");
  git(repo, "add", "--all");
  git(repo, "commit", "--quiet", "-m", "start");
  git(repo, "tag", "start");
  write("src/landed-meanwhile.ts");
  git(repo, "add", "--all");
  git(repo, "commit", "--quiet", "-m", "main moves on");
}, 60_000);

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe("a pull request that may skip the heavy jobs", () => {
  it.each([
    ["files an item", () => write("todo/done/item-2.md")],
    ["edits the docs, at any depth", () => write("docs/design/deep/a.md")],
    ["edits the prose at the root", () => write("README.md", "new\n")],
    ["deletes a page", () => rmSync(path.join(repo, "docs/guide.md"))],
    [
      "moves an item from now to done",
      () => {
        mkdirSync(path.join(repo, "todo/done"), { recursive: true });
        renameSync(
          path.join(repo, "todo/now/item.md"),
          path.join(repo, "todo/done/item.md"),
        );
      },
    ],
  ])("%s", (_, change) => {
    pullRequest(change);
    expect(scope()).toMatchObject(SKIPS);
  });
});

describe("a pull request that runs everything", () => {
  it.each([
    ["touches code", () => write("src/code.ts", "changed\n")],
    [
      "touches code beside the prose",
      () => {
        write("todo/done/item-2.md");
        write("src/new.ts");
      },
    ],
    ["touches a workflow", () => write(".github/workflows/ci.yml")],
    // Everything in public/ is served, so this one is in the image.
    ["touches Markdown that ships", () => write("public/logos/README.md")],
    ["touches Markdown among the sources", () => write("src/notes.md")],
    ["touches Markdown among the tests", () => write("tests/notes.md")],
    ["touches a docs file that is not prose", () => write("docs/film/a.mjs")],
    ["deletes code", () => rmSync(path.join(repo, "src/code.ts"))],
    // Listed as a rename, git would name only docs/code.md.
    [
      "moves code into the docs",
      () =>
        renameSync(
          path.join(repo, "src/code.ts"),
          path.join(repo, "docs/code.md"),
        ),
    ],
    // Read a line at a time, the second half of this name is a docs page.
    ["hides code behind a line break", () => write("src/a\ndocs/b.md")],
    ["changes nothing", () => undefined],
  ])("%s", (_, change) => {
    pullRequest(change);
    expect(scope()).toMatchObject(RUNS);
  });

  it("prints a file name as text, never as a workflow command", () => {
    pullRequest(() => write("src/a\n::error::b"));
    const { stdout } = scope();
    expect(stdout).toContain("::error::b");
    expect(stdout).not.toMatch(/^::/m);
  });
});

describe("anything that is not a readable pull request", () => {
  // Under workflow_call the event is the caller's: a push to main, or a tag.
  it.each(["push", "workflow_dispatch", "workflow_call", ""])(
    "runs everything on %j, even for prose alone",
    (event) => {
      pullRequest(() => write("todo/done/item-2.md"));
      expect(scope(repo, event)).toMatchObject(RUNS);
    },
  );

  it("runs everything when HEAD is not a merge", () => {
    git(repo, "switch", "--quiet", "--detach", "start");
    write("todo/done/item-2.md");
    git(repo, "add", "--all");
    git(repo, "commit", "--quiet", "-m", "no merge");
    expect(scope()).toMatchObject(RUNS);
  });

  it("needs two commits of history, and runs everything on one", () => {
    pullRequest(() => write("todo/done/item-2.md"));
    git(repo, "tag", "--force", "merged");
    const clone = (depth: number): string => {
      const where = path.join(root, `depth-${depth}`);
      git(
        root,
        ...["clone", "--quiet", "--depth", String(depth), "--branch", "merged"],
        ...[pathToFileURL(repo).href, where],
      );
      return where;
    };
    expect(scope(clone(2))).toMatchObject(SKIPS);
    expect(scope(clone(1))).toMatchObject(RUNS);
  });

  it("runs everything where there is no repository at all", () => {
    expect(scope(root)).toMatchObject(RUNS);
  });
});
