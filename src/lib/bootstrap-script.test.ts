import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * `scripts/bootstrap.sh`, run for real as the two-command install runs it: on
 * its own, in a directory that is not a checkout, fetching the Compose files.
 *
 * They are fetched from this repository through a `file://` address, so
 * nothing leaves the machine and what is installed is what is about to merge.
 */

const ROOT = process.cwd();

let dir: string;
let install: string;

function bootstrap() {
  const result = spawnSync(
    "sh",
    [
      path.join(dir, "download", "bootstrap.sh"),
      "--defaults",
      "--dir",
      install,
    ],
    {
      cwd: path.join(dir, "download"),
      encoding: "utf8",
      env: {
        NODE_ENV: "test",
        HOME: dir,
        PATH: process.env.PATH ?? "",
        BALANCIA_RAW_BASE: pathToFileURL(dir).href,
        BALANCIA_VERSION: "main",
      },
    },
  );
  return { status: result.status, output: result.stdout + result.stderr };
}

const modeOf = (...parts: string[]) =>
  statSync(path.join(install, ...parts)).mode & 0o777;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), "balancia-install-")));
  install = path.join(dir, "balancia");
  mkdirSync(path.join(dir, "download"));
  copyFileSync(
    path.join(ROOT, "scripts", "bootstrap.sh"),
    path.join(dir, "download", "bootstrap.sh"),
  );
  // `$raw_base/$version/<file>`, as raw.githubusercontent.com lays it out.
  symlinkSync(ROOT, path.join(dir, "main"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("a standalone install", () => {
  /**
   * compose.yaml mounts this directory into a container that runs as a user
   * of its own, and the app lists it as it starts. The script works under
   * umask 077, for the secrets it writes, so the directory used to come out
   * readable by its owner alone: EACCES in the container, and an app that
   * never became ready on any host whose own user was not uid 1001.
   */
  it("leaves the payment logos where the container can read them", () => {
    const run = bootstrap();

    expect(run.status, run.output).toBe(0);
    expect(modeOf("public")).toBe(0o755);
    expect(modeOf("public", "payment-methods")).toBe(0o755);
  });

  it("repairs an install made before that, by being run again", () => {
    expect(bootstrap().status).toBe(0);
    chmodSync(path.join(install, "public", "payment-methods"), 0o700);
    chmodSync(path.join(install, "public"), 0o700);

    const run = bootstrap();

    expect(run.status, run.output).toBe(0);
    expect(modeOf("public")).toBe(0o755);
    expect(modeOf("public", "payment-methods")).toBe(0o755);
  });

  it("still keeps the secrets to their owner", () => {
    expect(bootstrap().status).toBe(0);

    expect(existsSync(path.join(install, "compose.yaml"))).toBe(true);
    expect(modeOf(".env")).toBe(0o600);
  });
});
