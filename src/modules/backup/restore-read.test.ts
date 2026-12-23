import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetEnvCache } from "@/lib/env";
import { onlyAgeFiles } from "./ciphertext";
import { streamObject } from "./rclone";
import type { RcloneRemote } from "./rclone-config";

/**
 * What a restore hands to the browser: an age file or nothing.
 *
 * The child process is a shell script standing in for rclone, so that each
 * awkward moment can be arranged exactly — a header in two pieces, a failure
 * halfway through it, silence — and its process id read back to see that it
 * was stopped.
 */

const HEADER = "age-encryption.org/v1\n";
const REMOTE: RcloneRemote = { env: {}, directory: "d", secrets: [] };
const NAME = "balancia-backup-20261009T033012Z.json.gz.age";

let root: string;
let script: string;
let pidFile: string;

beforeAll(async () => {
  process.env.AUTH_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
  process.env.DATABASE_URL = "postgres://balancia:pw@localhost:5432/balancia";
  process.env.APP_URL = "https://balancia.example.com";
  root = await mkdtemp(join(tmpdir(), "balancia-fake-rclone-"));
  script = join(root, "rclone");
  pidFile = join(root, "pid");
  process.env.BACKUP_RCLONE_PATH = script;
  resetEnvCache();
});

afterAll(async () => {
  delete process.env.BACKUP_RCLONE_PATH;
  resetEnvCache();
  await rm(root, { recursive: true, force: true });
});

beforeEach(async () => {
  await rm(pidFile, { force: true });
});

async function rcloneDoes(body: string): Promise<void> {
  await writeFile(script, `#!/bin/sh\necho $$ > '${pidFile}'\n${body}\n`);
  await chmod(script, 0o755);
}

/** Says something, then stays: `exec` so the pid is still the one recorded. */
const printThenHang = (text: string) => `printf '${text}'\nexec sleep 30`;

async function childPid(): Promise<number> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const text = await readFile(pidFile, "utf8").catch(() => "");
    if (text.trim()) return Number(text);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("the child never started");
}

async function expectStopped(pid: number): Promise<void> {
  await expect
    .poll(() => spawnSync("kill", ["-0", String(pid)]).status, {
      timeout: 5000,
    })
    .not.toBe(0);
}

const read = async (signal?: AbortSignal) =>
  onlyAgeFiles(await streamObject(REMOTE, NAME, { signal }));

async function textOf(stream: ReadableStream<Uint8Array>): Promise<string> {
  return new Response(stream).text();
}

describe("a file read back for a restore", () => {
  it("is passed on whole when it is an age file, header in two pieces and all", async () => {
    await rcloneDoes(
      `printf 'age-encr'\nsleep 0.2\nprintf 'yption.org/v1\\nbody'`,
    );

    expect(await textOf(await read())).toBe(`${HEADER}body`);
  });

  it("is refused when it is something else, and the child is stopped", async () => {
    await rcloneDoes(printThenHang("internal status page, not a backup"));

    await expect(read()).rejects.toMatchObject({ code: "unknown" });
    await expectStopped(await childPid());
  });

  it("is refused at the first wrong byte, without waiting for the rest", async () => {
    await rcloneDoes(printThenHang("<html>"));

    await expect(read()).rejects.toMatchObject({ code: "unknown" });
    await expectStopped(await childPid());
  });

  it.each([
    ["empty", "true"],
    ["shorter than the header", "printf 'age-encryption.org/v1'"],
  ])("is refused when it is %s", async (_, body) => {
    await rcloneDoes(body);

    await expect(read()).rejects.toMatchObject({ code: "unknown" });
  });

  it("is refused when the read fails partway through the header", async () => {
    await rcloneDoes(
      `printf 'age-encr'\nsleep 0.2\necho 'connection reset' >&2\nexit 1`,
    );

    await expect(read()).rejects.toMatchObject({ code: "unreachable" });
  });

  it("errors the stream, rather than ending it, when the read fails after the header", async () => {
    await rcloneDoes(
      `printf 'age-encryption.org/v1\\n'\nsleep 0.2\nprintf body\nexit 1`,
    );

    await expect(textOf(await read())).rejects.toMatchObject({
      code: "unknown",
    });
  });

  it.each([
    ["before a byte has arrived", "exec sleep 30"],
    ["partway through the header", printThenHang("age-encr")],
  ])("stops the child when the client goes away %s", async (_, body) => {
    await rcloneDoes(body);
    const gone = new AbortController();
    const attempt = read(gone.signal);
    const refused = expect(attempt).rejects.toMatchObject({
      code: "interrupted",
    });

    const pid = await childPid();
    await new Promise((resolve) => setTimeout(resolve, 100));
    gone.abort();

    await refused;
    await expectStopped(pid);
  });

  it("starts no child for a client that has already gone", async () => {
    await rcloneDoes(printThenHang(HEADER));

    await expect(read(AbortSignal.abort())).rejects.toMatchObject({
      code: "interrupted",
    });
    await expect(readFile(pidFile)).rejects.toThrow();
  });

  it("stops the child when the reader gives up on a file already under way", async () => {
    // More than the stream will hold, so the child is paused when it is dropped.
    await rcloneDoes(`printf 'age-encryption.org/v1\\n'\nexec cat /dev/zero`);
    const stream = await read();
    await new Promise((resolve) => setTimeout(resolve, 200));
    const pid = await childPid();

    await stream.cancel();

    await expectStopped(pid);
  });
});
