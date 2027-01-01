import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Guards on the two workflow files, read as text.
 *
 * Nothing here can run GitHub Actions, and a workflow mistake is invisible
 * until a pull request runs it — or, in release.yml, until the merge after it.
 * What can be checked without running anything is the shape behind two
 * promises. Nothing is published that CI has not passed on the same commit:
 * before this was written down, 31 of 120 merges to main had their image
 * published while CI for that commit failed or was cancelled by the next
 * merge. And nothing runs code its owner can swap out without a commit here:
 * every action used to float on a major tag, one of them with the Docker Hub
 * token in hand.
 *
 * Read with regular expressions rather than a YAML parser, the way
 * env.test.ts reads compose.yaml. The repository has no YAML dependency of its
 * own, and every shape below is a key at a fixed two-space indent.
 */

const WORKFLOWS = path.join(process.cwd(), ".github", "workflows");
const read = (file: string): string =>
  readFileSync(path.join(WORKFLOWS, file), "utf8");

interface Job {
  readonly id: string;
  readonly body: string;
  readonly name: string | undefined;
  readonly needs: readonly string[];
  readonly uses: string | undefined;
}

/** The value of a key at the job's own level — four spaces in. */
function jobKey(body: string, key: string): string | undefined {
  return new RegExp(`^ {4}${key}:[ \\t]*(.*?)[ \\t]*$`, "m").exec(body)?.[1];
}

/** `needs: a`, `needs: [a, b]`, or a block list under `needs:`. */
function parseNeeds(body: string): string[] {
  const inline = jobKey(body, "needs");
  if (inline === undefined) return [];
  if (inline !== "") {
    return inline
      .replace(/^\[|\]$/g, "")
      .split(",")
      .map((need) => need.trim())
      .filter(Boolean);
  }
  const block = /^ {4}needs:[ \t]*\n((?: {6}- .*\n)+)/m.exec(body);
  return block
    ? [...block[1].matchAll(/^ {6}- (\S+)/gm)].map((match) => match[1])
    : [];
}

/** Every job under `jobs:`, keyed by id. */
function jobsOf(source: string): Map<string, Job> {
  const lines = source.split("\n");
  const start = lines.findIndex((line) => /^jobs:\s*$/.test(line));
  expect(start, "the workflow has no jobs: block").toBeGreaterThan(-1);

  const jobs = new Map<string, Job>();
  let id: string | undefined;
  let body: string[] = [];
  const flush = (): void => {
    if (id === undefined) return;
    const text = body.join("\n") + "\n";
    jobs.set(id, {
      id,
      body: text,
      name: jobKey(text, "name")?.replace(/^"|"$/g, ""),
      needs: parseNeeds(text),
      uses: jobKey(text, "uses"),
    });
  };

  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break;
    const header = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (header) {
      flush();
      id = header[1];
      body = [];
    } else {
      body.push(line);
    }
  }
  flush();
  return jobs;
}

interface Step {
  /** Its first line, for a failure to point at. */
  readonly title: string;
  readonly body: string;
  readonly condition: string | undefined;
}

/** The steps of a job, in order: each a `- ` six spaces in. */
function stepsOf(job: Job): Step[] {
  const [, steps = ""] = job.body.split(/^ {4}steps:[ \t]*\n/m);
  return steps
    .split(/^ {6}- /m)
    .slice(1)
    .map((body) => ({
      title: body.split("\n", 1)[0],
      body,
      condition: /^(?: {8})?if:[ \t]*(.*?)[ \t]*$/m.exec(body)?.[1],
    }));
}

/** A top-level block — `on:`, `concurrency:` — up to the next top-level key. */
function topLevel(source: string, key: string): string {
  const match = new RegExp(`^${key}:[^\\n]*\\n((?:[ #].*\\n|\\n)*)`, "m").exec(
    source,
  );
  expect(match, `the workflow has no ${key}: block`).not.toBe(null);
  return match![1];
}

const ci = read("ci.yml");
const release = read("release.yml");

describe("publishing waits for CI", () => {
  it("calls CI as a job of the release, on every event it publishes on", () => {
    const job = jobsOf(release).get("ci");

    expect(
      job?.uses,
      "release.yml should call ci.yml as a job named `ci`; that job is the gate",
    ).toBe("./.github/workflows/ci.yml");
    // A condition on the gate is a way round it: a tag push that skipped CI
    // would publish :latest untested.
    expect(jobKey(job!.body, "if")).toBeUndefined();
  });

  it("builds nothing for publishing until that job has passed", () => {
    const jobs = jobsOf(release);

    const waitsForCi = (id: string, seen = new Set<string>()): boolean => {
      if (seen.has(id)) return false;
      seen.add(id);
      const job = jobs.get(id);
      expect(
        job,
        `release.yml names a job it does not have: ${id}`,
      ).toBeDefined();
      return job!.needs.some((need) => need === "ci" || waitsForCi(need, seen));
    };

    const ungated = [...jobs.keys()].filter(
      (id) => id !== "ci" && !waitsForCi(id),
    );

    expect(
      ungated,
      "these jobs in release.yml can run without CI having passed; give each " +
        "a `needs:` that leads back to `ci`",
    ).toEqual([]);
  });

  it("is the only CI run on main, and one release.yml can call", () => {
    const on = topLevel(ci, "on");
    const triggers = [...on.matchAll(/^ {2}([a-z_]+):/gm)].map(
      (match) => match[1],
    );

    expect(triggers).toContain("pull_request");
    expect(triggers).toContain("workflow_call");
    // release.yml already runs all of this on every push it publishes from. A
    // push trigger here would be a second run nobody waits for — and the one
    // the next merge used to cancel.
    expect(triggers).not.toContain("push");
  });

  it("cancels superseded pull-request runs and nothing else", () => {
    const concurrency = topLevel(ci, "concurrency");

    expect(concurrency).toMatch(
      /^ {2}cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}$/m,
    );
  });
});

describe("the checks the ruleset requires", () => {
  /**
   * The ruleset on main asks for these by name. A renamed job leaves every pull
   * request waiting on a check that will never report; a job behind an `if:`
   * reports as skipped, which the ruleset accepts as passed.
   */
  const REQUIRED = [
    "Lint, types and format",
    "Unit and property tests",
    "Integration tests",
    "Production build",
    "Playwright journeys",
    "Docker image",
    "Dependency audit",
  ];
  const jobs = [...jobsOf(ci).values()];

  it.each(REQUIRED)("reports %j from exactly one job", (name) => {
    expect(jobs.filter((job) => job.name === name)).toHaveLength(1);
  });

  /**
   * A job with `needs:` is skipped when one of them fails, so for that job no
   * condition at all is the way to be skipped, and `always()` is what runs it
   * unconditionally. It then has to ask how its needs came out.
   */
  it.each(REQUIRED)("runs %j unconditionally", (name) => {
    const job = jobs.find((candidate) => candidate.name === name)!;
    expect(jobKey(job.body, "if"), `the condition on "${name}"`).toBe(
      job.needs.length === 0 ? undefined : "always()",
    );
    for (const need of job.needs) {
      expect(job.body).toContain(`\${{ needs.${need}.result }}`);
    }
  });

  it("lets no job or step fail without saying so", () => {
    expect(ci).not.toMatch(/^\s*(?:- )?continue-on-error:/m);
  });
});

describe("the integration tests, split over runners", () => {
  const jobs = jobsOf(ci);
  const shards = jobs.get("integration-shards")!;
  const gate = jobs.get("integration")!;

  /**
   * The denominator is the number of shards there are, so the parts add up to
   * the whole however many runners the list names, provided it counts from 1.
   */
  it("runs every part of the suite", () => {
    const list = /^ {8}shard: \[(.*)\]$/m.exec(shards.body)?.[1].split(", ");
    expect(list?.length).toBeGreaterThan(1);
    expect(list).toEqual(list!.map((_, index) => String(index + 1)));

    // Nothing else may multiply or thin the matrix the total is taken from.
    expect(shards.body).toMatch(/^ {6}matrix:\n {8}shard: .*\n(?! {8}\S)/m);

    const runs = stepsOf(shards).filter((step) =>
      step.body.includes("pnpm test:integration"),
    );
    expect(runs.map((step) => step.title)).toEqual([
      "run: pnpm test:integration " +
        "--shard=${{ matrix.shard }}/${{ strategy.job-total }}",
    ]);
  });

  it("passes only when every shard has", () => {
    expect(gate.needs).toEqual(["integration-shards"]);

    const script = /^ {8}run: \|\n((?: {10}.*\n)+)/m.exec(gate.body)?.[1];
    expect(script, "the gate runs no script").toBeDefined();
    // As the runner calls it for a step that names no shell.
    const verdict = (result: string): number | null =>
      spawnSync("bash", ["-e", "-c", script!], {
        env: { PATH: process.env.PATH ?? "", SHARDS: result } as never,
      }).status;

    expect(gate.body).toMatch(
      /^ {10}SHARDS: \$\{\{ needs\.integration-shards\.result \}\}$/m,
    );
    expect(verdict("success")).toBe(0);
    for (const result of ["failure", "cancelled", "skipped", ""]) {
      expect(verdict(result), `a "${result}" result`).not.toBe(0);
    }
  });
});

/**
 * Four jobs do nothing on a pull request that changes only prose. They decide
 * it in a step, after which every step is conditional, so that the job itself
 * always reports; `ci-scope.test.ts` covers the decision.
 */
describe("the work a text-only pull request skips", () => {
  const jobs = jobsOf(ci);
  const SCOPED = ["integration-shards", "build", "e2e", "docker"];
  const asks = (step: Step): boolean => step.body.includes("ci-scope.sh");

  it.each(SCOPED)("is decided first thing in %s", (id) => {
    const [checkout, scope, ...rest] = stepsOf(jobs.get(id)!);

    expect(checkout.title).toMatch(/^uses: actions\/checkout@/);
    // One commit fewer and the script cannot see what changed, so it would
    // run everything, always.
    expect(checkout.body).toMatch(/^ {10}fetch-depth: 2$/m);
    expect(checkout.condition).toBeUndefined();

    expect(scope.body.trim()).toBe(
      "id: scope\n        run: ./scripts/ci-scope.sh",
    );

    // `!= 'true'` and not `== 'false'`: an answer that never came runs the
    // step. `failure()` is the report uploaded after a failed journey.
    expect(rest.length).toBeGreaterThan(0);
    expect(
      rest
        .filter(
          (step) =>
            step.condition !== "steps.scope.outputs.text_only != 'true'" &&
            step.condition !== "failure()",
        )
        .map((step) => step.title),
      "give these steps the condition the others in the job have",
    ).toEqual([]);
  });

  it("is never in the jobs that check prose", () => {
    const others = [...jobs.values()].filter((job) => !SCOPED.includes(job.id));
    expect(others.map((job) => job.id)).toEqual([
      "static",
      "unit",
      "integration",
      "audit",
    ]);
    for (const step of others.flatMap(stepsOf)) {
      expect(asks(step), step.title).toBe(false);
      expect(step.condition, step.title).toBeUndefined();
    }
  });

  /**
   * The script skips nothing unless the event is a pull request, and a called
   * workflow is given its caller's event.
   */
  it("is never skipped in a release", () => {
    expect(topLevel(release, "on")).not.toMatch(/pull_request/);
  });

  /**
   * What makes Markdown irrelevant to a build. Tailwind takes class names from
   * every file git does not ignore, prose included: 344 Markdown files were
   * being read, and a class named in one of them was in the stylesheet. This
   * asks the plugin itself which files it read.
   */
  it("cannot reach the stylesheet", async () => {
    const require = createRequire(import.meta.url);
    const entry = require.resolve("@tailwindcss/postcss");
    const { default: tailwind } = await import("@tailwindcss/postcss");
    // PostCSS is the plugin's dependency and not ours, so it is found from there.
    const postcss = createRequire(entry)("postcss") as (plugins: unknown[]) => {
      process(
        css: string,
        options: { from: string },
      ): Promise<{ messages: { type: string; file?: string }[] }>;
    };
    const from = path.join(process.cwd(), "src/app/globals.css");
    const { messages } = await postcss([
      tailwind({ base: process.cwd(), optimize: false }),
    ]).process(readFileSync(from, "utf8"), { from });

    const read = messages.flatMap(({ type, file }) =>
      type === "dependency" && file !== undefined ? [file] : [],
    );
    expect(read.length).toBeGreaterThan(100);
    expect(read.filter((file) => /\.mdx?$/.test(file))).toEqual([]);
  }, 30_000);
});

describe("the actions it runs", () => {
  const usesLines = readdirSync(WORKFLOWS)
    .filter((file) => /\.ya?ml$/.test(file))
    .flatMap((file) =>
      [...read(file).matchAll(/^\s*(?:-\s+)?uses:\s*(.+?)\s*$/gm)].map(
        (match) => ({ file, uses: match[1] }),
      ),
    );

  it("finds some to check", () => {
    expect(usesLines.length).toBeGreaterThan(10);
  });

  /**
   * A tag is a pointer its owner can move, so `@v7` runs whatever that
   * repository says v7 is today. A commit cannot move. The version beside it
   * is for the reader and for Dependabot, which rewrites the two together.
   */
  it("pins every one to a full commit, with the release beside it", () => {
    const floating = usesLines.filter(
      ({ uses }) =>
        !uses.startsWith("./") &&
        !/^[\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/.test(uses),
    );

    expect(
      floating.map(({ file, uses }) => `${file}: ${uses}`),
      "pin these as owner/repo@<40-character commit> # vX.Y.Z; " +
        "`gh api repos/<owner>/<repo>/git/ref/tags/<tag>` resolves one",
    ).toEqual([]);
  });

  it("leaves Dependabot the job of moving the pins", () => {
    const dependabot = readFileSync(
      path.join(process.cwd(), ".github", "dependabot.yml"),
      "utf8",
    );
    expect(dependabot).toMatch(/package-ecosystem: github-actions/);
  });
});

describe("what the published image carries", () => {
  const jobs = jobsOf(release);

  it("builds each architecture with provenance and an SBOM", () => {
    const build = jobs.get("build")!.body;

    expect(build).not.toMatch(/provenance: false/);
    expect(build).toMatch(/^ {10}provenance: mode=max$/m);
    expect(build).toMatch(/^ {10}sbom: true$/m);
  });

  it("is told the release's number, before anything is built from it", () => {
    // Without both halves every release calls itself whatever package.json
    // says, which was 0.1.0 for all of them up to 3.0.1.
    expect(read("release.yml")).toMatch(
      /build-args: \|\n\s+APP_VERSION=\$\{\{ github\.ref_type == 'tag' && github\.ref_name/,
    );
    const dockerfile = readFileSync(
      path.join(process.cwd(), "Dockerfile"),
      "utf8",
    );
    const stamped = dockerfile.indexOf("npm pkg set version=");
    expect(stamped).toBeGreaterThan(-1);
    expect(stamped).toBeLessThan(dockerfile.indexOf("    pnpm build\n"));
  });

  it("signs the manifest list it tags, and only the jobs that attest may", () => {
    const publish = jobs.get("publish")!.body;
    const mirror = jobs.get("mirror")!.body;

    expect(publish).toMatch(/uses: actions\/attest@[0-9a-f]{40} /);
    expect(publish).toMatch(
      /subject-digest: \$\{\{ steps\.\w+\.outputs\.digest \}\}/,
    );

    // The GitHub Container Registry copy is attested on its own digest, as
    // read back from that registry, rather than vouched for by the first.
    expect(mirror).toMatch(/uses: actions\/attest@[0-9a-f]{40} /);
    expect(mirror).toMatch(
      /subject-digest: \$\{\{ steps\.\w+\.outputs\.digest \}\}/,
    );

    // An OIDC token is a signing identity. The jobs that attest need one;
    // no other job should be able to mint it.
    const withIdToken = [...jobs.values()]
      .filter((job) => /^ {6}id-token: write$/m.test(job.body))
      .map((job) => job.id);
    expect(withIdToken).toEqual(["publish", "mirror"]);
    expect(publish).toMatch(/^ {6}attestations: write$/m);
    expect(mirror).toMatch(/^ {6}attestations: write$/m);
  });
});

describe("the image CI builds", () => {
  const docker = [...jobsOf(ci).values()].find(
    (job) => job.name === "Docker image",
  )!.body;

  /**
   * It used to check that three files existed and that the user was not root.
   * The entrypoint, the migrator and the worker bundle were never run, so an
   * image that could not reach its database, or could not start its jobs,
   * passed.
   */
  it("boots both roles against a real PostgreSQL", () => {
    expect(docker).toMatch(
      /^ {4}services:\n {6}postgres:\n {8}image: postgres:18/m,
    );
    expect(docker).toContain("/api/health/ready");
    expect(docker).toMatch(/balancia:ci node dist\/worker\.js/);
  });

  /**
   * v3.1.1 passed every check and then could not be built: only a tag passed
   * a number, and writing it is what stopped `pnpm build`.
   */
  it("is built with a number, as a release is, and says so", () => {
    expect(docker).toMatch(/build-args: \|\n\s+APP_VERSION=v0\.0\.0-ci\n/);
    expect(docker).toContain('"softwareVersion":"0.0.0-ci"');
  });
});

/**
 * The step that puts the installer on the release, run against a stand-in `gh`.
 *
 * Every page that says how to install Balancia downloads the installer from
 * whatever release GitHub calls the latest. v3.1.0 was the latest for a week
 * without one, and every install in that week answered 404. So a release is
 * only published once the file is on it.
 */
describe("attaching the installer to the release", () => {
  /** What `gh` was asked to do, for a release that starts out as `release`. */
  function attach(
    tag: string,
    release: "missing" | "draft" | "published",
    options: { uploadFails?: boolean } = {},
  ): { calls: string[]; status: number | null } {
    const job = jobsOf(read("release.yml")).get("installer");
    const step = stepsOf(job!).find((candidate) =>
      candidate.title.includes("Attach it to the release"),
    );
    const [, block = ""] = step!.body.split(/^ {8}run: \|\n/m);
    const script = block.replace(/^ {10}/gm, "");
    expect(script.trim(), "the step has no script to run").not.toBe("");

    const directory = mkdtempSync(path.join(tmpdir(), "balancia-release-"));
    try {
      const log = path.join(directory, "calls");
      const state = path.join(directory, "state");
      writeFileSync(state, release);
      writeFileSync(path.join(directory, "bootstrap.sh"), "#!/bin/sh\n");
      writeFileSync(
        path.join(directory, "gh"),
        `#!/bin/sh
state=$(cat "${state}")
if [ "$2" = view ]; then
  [ "$state" = missing ] && { echo "release not found" >&2; exit 1; }
  case "$*" in *isDraft*) [ "$state" = draft ] && echo true || echo false ;; esac
  exit 0
fi
echo "$*" >> "${log}"
case "$2" in
  create)
    case "$*" in *--draft*) echo draft ;; *) echo published ;; esac > "${state}" ;;
  upload) ${options.uploadFails ? "exit 1" : ":"} ;;
esac
`,
      );
      chmodSync(path.join(directory, "gh"), 0o755);
      // The shell GitHub gives a `run:` block.
      const result = spawnSync("bash", ["-e", "-c", script], {
        cwd: directory,
        env: {
          ...process.env,
          PATH: `${directory}:${process.env.PATH}`,
          TAG: tag,
          GH_TOKEN: "none",
        },
        encoding: "utf8",
      });
      return {
        calls: existsSync(log)
          ? readFileSync(log, "utf8").trim().split("\n")
          : [],
        status: result.status,
      };
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }

  it("publishes a new release only once the installer is on it", () => {
    expect(attach("v9.0.0", "missing")).toEqual({
      status: 0,
      calls: [
        "release create v9.0.0 --draft --verify-tag --generate-notes",
        "release upload v9.0.0 bootstrap.sh --clobber",
        "release edit v9.0.0 --draft=false",
      ],
    });
  });

  it("leaves the release unpublished when the upload fails", () => {
    const { calls, status } = attach("v9.0.0", "missing", {
      uploadFails: true,
    });
    expect(status).not.toBe(0);
    expect(calls.some((call) => call.includes("--draft=false"))).toBe(false);
  });

  it("publishes a draft somebody wrote the notes in", () => {
    expect(attach("v9.0.0", "draft").calls).toEqual([
      "release upload v9.0.0 bootstrap.sh --clobber",
      "release edit v9.0.0 --draft=false",
    ]);
  });

  it("only adds the file to a release that is already published", () => {
    // Editing it as well could make an old release the latest again, when the
    // workflow of an old tag is run a second time.
    expect(attach("v9.0.0", "published").calls).toEqual([
      "release upload v9.0.0 bootstrap.sh --clobber",
    ]);
  });

  it("marks a pre-release as one, so it is never the latest", () => {
    expect(attach("v9.0.0-rc.1", "missing").calls[0]).toContain("--prerelease");
    expect(attach("v9.0.0-rc.1", "draft").calls).toContain(
      "release edit v9.0.0-rc.1 --draft=false --prerelease",
    );
  });
});

/**
 * The Run workflow button that cuts a release, its script run against a
 * stand-in `gh`.
 *
 * A tag made with the workflow's own token starts no run of its own, so the
 * button has to start release.yml on the tag itself. A tag with nothing
 * publishing it looks like a release and is none.
 */
describe("cutting a release with the button", () => {
  function cut(
    version: string,
    options: { ref?: string; tagRefused?: boolean } = {},
  ): { calls: string[]; status: number | null } {
    const job = jobsOf(read("cut-release.yml")).get("tag");
    const [step] = stepsOf(job!);
    const [, block = ""] = step.body.split(/^ {8}run: \|\n/m);
    const script = block.replace(/^ {10}/gm, "");
    expect(script.trim(), "the step has no script to run").not.toBe("");

    const directory = mkdtempSync(path.join(tmpdir(), "balancia-cut-"));
    try {
      const log = path.join(directory, "calls");
      writeFileSync(
        path.join(directory, "gh"),
        `#!/bin/sh
echo "$*" >> "${log}"
[ "$1" = api ] && exit ${options.tagRefused ? 1 : 0}
exit 0
`,
      );
      chmodSync(path.join(directory, "gh"), 0o755);
      const result = spawnSync("bash", ["-e", "-c", script], {
        cwd: directory,
        env: {
          ...process.env,
          PATH: `${directory}:${process.env.PATH}`,
          VERSION: version,
          GITHUB_REF: options.ref ?? "refs/heads/main",
          GITHUB_REPOSITORY: "sebitr/balancia",
          GITHUB_SHA: "abc123",
          GH_TOKEN: "none",
        },
        encoding: "utf8",
      });
      return {
        calls: existsSync(log)
          ? readFileSync(log, "utf8").trim().split("\n")
          : [],
        status: result.status,
      };
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }

  const tagged = (tag: string): string[] => [
    `api repos/sebitr/balancia/git/refs -f ref=refs/tags/${tag} -f sha=abc123`,
    `workflow run release.yml --repo sebitr/balancia --ref ${tag}`,
  ];

  it("tags the commit of main and starts the release on that tag", () => {
    expect(cut("v9.0.0")).toEqual({ status: 0, calls: tagged("v9.0.0") });
    expect(cut("v9.0.0-rc.1").calls).toEqual(tagged("v9.0.0-rc.1"));
  });

  it("takes the number with or without its v", () => {
    expect(cut("9.0.0").calls).toEqual(tagged("v9.0.0"));
  });

  it.each(["", "9.0", "v9", "latest", "v9.0.0 main", 'v9.0.0"; gh x; "'])(
    "refuses %j, which is not a version",
    (version) => {
      const { calls, status } = cut(version);
      expect(status).not.toBe(0);
      expect(calls).toEqual([]);
    },
  );

  it("refuses to tag anything but main", () => {
    const { calls, status } = cut("v9.0.0", { ref: "refs/heads/other" });
    expect(status).not.toBe(0);
    expect(calls).toEqual([]);
  });

  it("starts nothing when the tag cannot be made, as when it exists", () => {
    const { calls, status } = cut("v9.0.0", { tagRefused: true });
    expect(status).not.toBe(0);
    expect(calls).toHaveLength(1);
  });

  it("is a button, with what it needs and no more", () => {
    const source = read("cut-release.yml");
    const triggers = [
      ...topLevel(source, "on").matchAll(/^ {2}([a-z_]+):/gm),
    ].map((match) => match[1]);
    expect(triggers).toEqual(["workflow_dispatch"]);
    expect(source).toMatch(
      /^ {4}permissions:\n {6}contents: write\n {6}actions: write\n/m,
    );
    // The typed version reaches the script as a variable. Written into the
    // script by `${{ }}`, it would be run as part of it.
    expect(source).toMatch(/^ {10}VERSION: \$\{\{ inputs\.version \}\}$/m);
    expect(source.split(/^ {8}run: \|\n/m)[1]).not.toContain("${{");
    // `gh workflow run` needs release.yml to accept it.
    expect(topLevel(release, "on")).toMatch(/^ {2}workflow_dispatch:/m);
  });
});
