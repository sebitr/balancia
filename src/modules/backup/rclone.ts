import "server-only";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { STATUS_CODES } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { BackupError, classify, scrub } from "./errors";
import { REMOTE, type RcloneRemote } from "./rclone-config";

/**
 * rclone, as a child process, with exactly what it needs and nothing else.
 *
 * rclone is the transport for every provider (see `docs/cloud-backup.md` for why
 * it is a binary and not a client library per provider). Running another
 * program with a person's cloud credentials is only acceptable if the program
 * gets nothing it was not meant to have, so:
 *
 *  - **The environment is built, not inherited.** The child gets a `PATH`, a
 *    scratch directory to call home, proxy and certificate settings if the
 *    operator set them, and the `RCLONE_CONFIG_BACKUP_*` variables for this one
 *    remote. It never sees `AUTH_SECRET` or `DATABASE_URL`.
 *  - **Arguments carry no secrets.** They are a subcommand, flags we chose, and
 *    a path built from a file name we generated. A password goes in on stdin
 *    or in the environment, both invisible to `ps`.
 *  - **Nothing is written outside a scratch directory** that is created for the
 *    one call and removed after it, whether the call worked or not.
 *  - **Everything has a deadline.** A child that hangs is killed, because a
 *    worker that waits forever on someone's slow NAS is a worker that no longer
 *    backs anyone else up.
 *  - **What comes back stays here.** A failed call leaves this file as a code
 *    and at most an HTTP status (`failureOf`). rclone's own words, which quote
 *    the server it spoke to, go to the operator's log, scrubbed: the secrets it
 *    was given are removed by value, then anything shaped like one.
 */

/** Error text kept from a child. Listings are short; this is a guard, not a budget. */
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

/**
 * The most a file read back may be, streamed on its way to the browser.
 *
 * A backup is every group its owner has, as JSON, gzipped: a busy account is a
 * few hundred kilobytes and years of history a few megabytes. The worker
 * builds the whole JSON in memory before it compresses it, so a file anywhere
 * near this would have been several hundred megabytes of JSON on the way in;
 * 64 MiB is a ceiling well clear of anything that could be written, not a
 * target. It used to be 256 MiB, buffered — and then copied twice more on the
 * way out, so one restore could hold three quarters of a gigabyte in the web
 * process. The bytes now pass straight through, and the ceiling bounds how
 * long one download holds a child process and a connection to somebody's
 * cloud. Past it the download fails, because a backup quietly cut short is the
 * worst thing this feature could hand someone. A file that big is still the
 * owner's: they can download it from their cloud and open it with `age`.
 */
export const MAX_READ_BYTES = 64 * 1024 * 1024;

/** Settings the operator may have made for outbound connections. */
const PASSTHROUGH = [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "TZ",
] as const;

const COMMON_FLAGS = [
  "--log-level",
  "ERROR",
  "--stats",
  "0",
  "--contimeout",
  "30s",
  "--timeout",
  "2m",
  "--low-level-retries",
  "5",
] as const;

/** A file name we made, never one a person typed: letters, digits, dot, dash, underscore. */
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,150}$/;

function binary(): string {
  return getEnv().BACKUP_RCLONE_PATH ?? "rclone";
}

interface Result {
  readonly stdout: Buffer;
  readonly stderr: string;
}

interface RunOptions {
  readonly remote?: RcloneRemote;
  readonly stdin?: Uint8Array | string;
  readonly timeoutMs?: number;
  /** Extra values to remove from anything reported, beyond the remote's own. */
  readonly secrets?: readonly string[];
}

/**
 * The whole of the child's environment, built from nothing: a `PATH`, the
 * scratch directory as its home, the operator's proxy and certificate
 * settings, and the one remote.
 */
function childEnvironment(
  scratch: string,
  remote: RcloneRemote | undefined,
): NodeJS.ProcessEnv {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: scratch,
    TMPDIR: scratch,
    RCLONE_CONFIG: join(scratch, "rclone.conf"),
    RCLONE_CACHE_DIR: scratch,
  };
  for (const name of PASSTHROUGH) {
    const value = process.env[name];
    if (value) env[name] = value;
  }
  Object.assign(env, remote?.env);
  // Cast, not widened: `ProcessEnv` insists on a `NODE_ENV` that this
  // environment is deliberately built without.
  return env as NodeJS.ProcessEnv;
}

/**
 * The HTTP status rclone reported, or nothing.
 *
 * Read only from where rclone itself writes it, since most of what it prints is
 * quoted from the other server. The S3 SDK writes it ahead of anything the
 * server said. WebDAV writes it after, as the last thing on the line, and only
 * with the phrase that goes with the number.
 */
function httpStatus(stderr: string, type: string | undefined): string {
  if (type === "s3") {
    const found =
      /operation error S3: \w+, (?:exceeded maximum number of attempts, \d+, )?https response error StatusCode: ([1-5]\d\d), /.exec(
        stderr,
      );
    return found?.[1] ?? "";
  }
  if (type === "webdav") {
    let last = "";
    for (const [, status = "", phrase] of stderr.matchAll(
      /: ([1-5]\d\d) ([^\r\n:]{1,40})$/gm,
    )) {
      if (STATUS_CODES[status] === phrase) last = status;
    }
    return last;
  }
  return "";
}

/**
 * Why a child that exited badly failed: the one place rclone's words are turned
 * into a `BackupError`, so that no caller can pass them on.
 */
function failureOf(
  stderr: string,
  remote: RcloneRemote | undefined,
  secrets: readonly string[],
): BackupError {
  const code = classify(stderr);
  logger.info(
    { module: "backup", code, rclone: scrub(stderr, secrets, 2000, 1) },
    "rclone failed",
  );
  const status = httpStatus(
    stderr,
    remote?.env[`RCLONE_CONFIG_${REMOTE}_TYPE`],
  );
  return new BackupError(code, status && `HTTP ${status}`);
}

function timeoutFailure(): BackupError {
  return new BackupError(
    "unreachable",
    "The cloud did not answer in time and the attempt was stopped.",
  );
}

function spawnFailure(
  error: NodeJS.ErrnoException,
  secrets: readonly string[],
): BackupError {
  return error.code === "ENOENT"
    ? new BackupError("unavailable", "rclone is not installed on this server.")
    : new BackupError("unknown", scrub(error.message, secrets));
}

async function run(
  args: readonly string[],
  options: RunOptions = {},
): Promise<Result> {
  const scratch = await mkdtemp(join(tmpdir(), "balancia-rclone-"));
  const secrets = [
    ...(options.remote?.secrets ?? []),
    ...(options.secrets ?? []),
  ];
  const env = childEnvironment(scratch, options.remote);

  try {
    return await new Promise<Result>((resolve, reject) => {
      const child = spawn(binary(), [...args], {
        env,
        stdio: ["pipe", "pipe", "pipe"],
      });

      const out: Buffer[] = [];
      const err: Buffer[] = [];
      let outSize = 0;
      let errSize = 0;
      let timedOut = false;
      let tooLarge = false;
      const stdoutLimit = MAX_OUTPUT_BYTES;

      const timer = setTimeout(
        () => {
          timedOut = true;
          child.kill("SIGKILL");
        },
        options.timeoutMs ?? 10 * 60_000,
      );

      child.stdout.on("data", (chunk: Buffer) => {
        outSize += chunk.length;
        if (outSize <= stdoutLimit) {
          out.push(chunk);
        } else if (!tooLarge) {
          // Never hand back the first part of something as if it were all.
          tooLarge = true;
          child.kill("SIGKILL");
        }
      });
      child.stderr.on("data", (chunk: Buffer) => {
        errSize += chunk.length;
        if (errSize <= MAX_OUTPUT_BYTES) err.push(chunk);
      });

      child.on("error", (error: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        reject(spawnFailure(error, secrets));
      });

      child.on("close", (code) => {
        clearTimeout(timer);
        const stderr = Buffer.concat(err).toString("utf8");
        if (tooLarge) {
          reject(
            new BackupError(
              "unknown",
              "rclone said more than this server will read.",
            ),
          );
        } else if (timedOut) {
          reject(timeoutFailure());
        } else if (code !== 0) {
          reject(failureOf(stderr, options.remote, secrets));
        } else {
          resolve({ stdout: Buffer.concat(out), stderr });
        }
      });

      // A child that exits before reading its input closes the pipe on us.
      child.stdin.on("error", () => {});
      child.stdin.end(options.stdin);
    });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

function target(remote: RcloneRemote, name?: string): string {
  if (name !== undefined && !SAFE_NAME.test(name)) {
    throw new BackupError("unknown", "Refusing an unexpected file name.");
  }
  const path =
    name === undefined ? remote.directory : `${remote.directory}/${name}`;
  return `${REMOTE}:${path}`;
}

let available: boolean | undefined;

/** Whether the rclone this server was told about runs. Remembered once it does. */
export async function rcloneAvailable(): Promise<boolean> {
  if (available) return true;
  try {
    await run(["version"], { timeoutMs: 15_000 });
    available = true;
  } catch {
    return false;
  }
  return true;
}

/** Test hook. */
export function resetRcloneAvailability(): void {
  available = undefined;
}

/**
 * rclone's reversible "obscuring" of a password.
 *
 * Several of its backends will not take a password as it is. The password goes
 * in on stdin, not in an argument, so it is never in a process listing.
 */
export async function obscure(value: string): Promise<string> {
  const { stdout } = await run(["obscure", "-"], {
    stdin: value,
    timeoutMs: 15_000,
    secrets: [value],
  });
  return stdout.toString("utf8").trim();
}

/** Creates the backup folder if it is not there yet. */
export async function ensureDirectory(remote: RcloneRemote): Promise<void> {
  await run([...COMMON_FLAGS, "mkdir", target(remote)], { remote });
}

/**
 * Writes `bytes` as `name`, from stdin, without ever touching the local disk.
 *
 * `--retries 1`: rclone's own retry of a streamed upload would read an input
 * it has already consumed. A failed attempt is retried by the job instead,
 * from the start, with the bytes still in hand.
 */
export async function putObject(
  remote: RcloneRemote,
  name: string,
  bytes: Uint8Array,
  options: { timeoutMs?: number } = {},
): Promise<void> {
  await run([...COMMON_FLAGS, "--retries", "1", "rcat", target(remote, name)], {
    remote,
    stdin: bytes,
    timeoutMs: options.timeoutMs,
  });
}

/** The names of the files in the backup folder. An absent folder is an empty one. */
export async function listObjects(remote: RcloneRemote): Promise<string[]> {
  try {
    const { stdout } = await run(
      [...COMMON_FLAGS, "lsf", "--files-only", target(remote)],
      { remote },
    );
    return stdout
      .toString("utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
  } catch (error) {
    if (error instanceof BackupError && error.code === "not_found") return [];
    throw error;
  }
}

export async function deleteObject(
  remote: RcloneRemote,
  name: string,
): Promise<void> {
  await run([...COMMON_FLAGS, "deletefile", target(remote, name)], { remote });
}

/**
 * Streams one file back, for restore. The server only ever holds ciphertext,
 * and now not even all of it at once: each piece goes on as rclone writes it,
 * and rclone is paused while the reader is behind.
 *
 * Resolves once the file has begun to arrive, or rejects if rclone fails
 * before it does — which is where nearly every failure happens (a refused
 * password, a missing file, an unreachable host), so a caller can still answer
 * with a code a screen can word. A failure after that, the deadline, or a file
 * that runs past `maxBytes` errors the stream instead of ending it: a download
 * cut short must never read as a whole one. `signal` stops the child and ends
 * the read the same way, for a caller whose own reader has gone, which may be
 * before there is a stream to cancel. The child gets the same environment,
 * scratch directory and scrubbing as every other call.
 */
export async function streamObject(
  remote: RcloneRemote,
  name: string,
  options: {
    maxBytes?: number;
    timeoutMs?: number;
    signal?: AbortSignal;
  } = {},
): Promise<ReadableStream<Uint8Array>> {
  const path = target(remote, name);
  const limit = options.maxBytes ?? MAX_READ_BYTES;
  const secrets = remote.secrets;
  const scratch = await mkdtemp(join(tmpdir(), "balancia-rclone-"));
  const cleanUp = () => {
    void rm(scratch, { recursive: true, force: true }).catch(() => {});
  };
  const { signal } = options;
  const gone = () =>
    new BackupError("interrupted", "The download was abandoned.");
  if (signal?.aborted) {
    cleanUp();
    throw gone();
  }

  const child = spawn(binary(), [...COMMON_FLAGS, "cat", path], {
    env: childEnvironment(scratch, remote),
    stdio: ["ignore", "pipe", "pipe"],
  });

  return new Promise<ReadableStream<Uint8Array>>((resolve, reject) => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    let started = false;
    let settled = false;
    let cancelled = false;
    let timedOut = false;
    let tooLarge = false;
    let size = 0;
    const err: Buffer[] = [];
    let errSize = 0;

    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
      },
      pull() {
        child.stdout.resume();
      },
      cancel() {
        // The browser went away. Nobody is left to hand the rest to.
        cancelled = true;
        child.kill("SIGKILL");
      },
    });

    /** Ends the read, once: before the first byte as a refusal, after it as a broken stream. */
    const fail = (error: BackupError) => {
      if (settled) return;
      settled = true;
      if (started) controller.error(error);
      else reject(error);
    };

    const timer = setTimeout(
      () => {
        timedOut = true;
        child.kill("SIGKILL");
      },
      options.timeoutMs ?? 10 * 60_000,
    );

    const abandon = () => {
      fail(gone());
      child.kill("SIGKILL");
    };
    signal?.addEventListener("abort", abandon, { once: true });

    child.stdout.on("data", (chunk: Buffer) => {
      if (tooLarge || cancelled || settled) return;
      size += chunk.length;
      if (size > limit) {
        tooLarge = true;
        child.kill("SIGKILL");
        return;
      }
      controller.enqueue(chunk);
      if (!started) {
        started = true;
        resolve(stream);
      }
      if ((controller.desiredSize ?? 1) <= 0) child.stdout.pause();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      errSize += chunk.length;
      if (errSize <= MAX_OUTPUT_BYTES) err.push(chunk);
    });

    child.on("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      cleanUp();
      fail(spawnFailure(error, secrets));
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abandon);
      cleanUp();
      if (cancelled || settled) return;
      if (tooLarge) {
        fail(
          new BackupError(
            "unknown",
            "That file is larger than this server will read back.",
          ),
        );
      } else if (timedOut) {
        fail(timeoutFailure());
      } else if (code !== 0) {
        fail(failureOf(Buffer.concat(err).toString("utf8"), remote, secrets));
      } else {
        settled = true;
        // An empty file arrives as no data at all, and is still a file.
        if (!started) resolve(stream);
        controller.close();
      }
    });
  });
}

/** Reads one file back whole. For tests, and anything that needs it in hand. */
export async function readObject(
  remote: RcloneRemote,
  name: string,
  options: { maxBytes?: number } = {},
): Promise<Buffer> {
  const reader = (await streamObject(remote, name, options)).getReader();
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/**
 * Proves a destination works the way a backup will use it: make the folder,
 * write a file, see it listed, delete it. A key that can list a bucket but not
 * write to it, or write but not delete, is found here and not at 03:30.
 *
 * The file is named at random so two tests never meet, and it is deleted even
 * if the listing fails; one that cannot be deleted is reported rather than
 * left to accumulate.
 */
export async function checkConnection(remote: RcloneRemote): Promise<void> {
  const name = `balancia-connection-test-${randomBytes(6).toString("hex")}.txt`;
  await ensureDirectory(remote);
  await putObject(
    remote,
    name,
    new TextEncoder().encode("Balancia connection test\n"),
    {
      timeoutMs: 2 * 60_000,
    },
  );
  try {
    const names = await listObjects(remote);
    if (!names.includes(name)) {
      throw new BackupError(
        "forbidden",
        "The test file was written but could not be seen again.",
      );
    }
  } finally {
    await deleteObject(remote, name);
  }
}
