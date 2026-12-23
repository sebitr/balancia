import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer as createHttpServer, type Server } from "node:http";
import { createServer, connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { resetEnvCache } from "@/lib/env";
import { logger } from "@/lib/logger";
import { BackupError } from "./errors";
import { buildRemote } from "./rclone-config";
import {
  checkConnection,
  deleteObject,
  ensureDirectory,
  listObjects,
  obscure,
  putObject,
  rcloneAvailable,
  readObject,
  streamObject,
} from "./rclone";

/**
 * The transport, against a real rclone and a real server.
 *
 * rclone can serve what it also reads — `serve webdav`, `serve s3` — so these
 * run the actual binary against actual protocols on localhost, with no
 * account and no network. They are skipped on a machine without rclone rather
 * than failing it: the unit of work is the code in this repository, and the
 * binary is the one dependency it does not own. The image carries it, and the
 * CI job that builds the image is where its absence would show.
 */

const HAVE_RCLONE = spawnSync("rclone", ["version"]).status === 0;
// `serve s3` arrived in rclone 1.65; a distribution's older package has WebDAV
// and not this, and the S3 half of the suite should skip there, not fail.
const CAN_SERVE_S3 =
  HAVE_RCLONE && spawnSync("rclone", ["serve", "s3", "--help"]).status === 0;

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        typeof address === "object" && address
          ? resolve(address.port)
          : reject(new Error("no port")),
      );
    });
  });
}

async function waitForPort(port: number): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const open = await new Promise<boolean>((resolve) => {
      const socket = connect(port, "127.0.0.1");
      socket.once("connect", () => {
        socket.destroy();
        resolve(true);
      });
      socket.once("error", () => resolve(false));
    });
    if (open) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`nothing listened on ${port}`);
}

let root: string;
const servers: ChildProcess[] = [];

beforeAll(async () => {
  process.env.AUTH_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
  process.env.DATABASE_URL = "postgres://balancia:pw@localhost:5432/balancia";
  process.env.APP_URL = "https://balancia.example.com";
  resetEnvCache();
  root = await mkdtemp(join(tmpdir(), "balancia-served-"));
});

afterAll(async () => {
  for (const server of servers) server.kill("SIGKILL");
  await rm(root, { recursive: true, force: true });
});

function serve(args: string[]): void {
  servers.push(spawn("rclone", args, { stdio: "ignore" }));
}

describe.skipIf(!HAVE_RCLONE)("rclone over WebDAV", () => {
  let port: number;
  let directory: string;

  beforeAll(async () => {
    port = await freePort();
    directory = join(root, "dav");
    await mkdir(directory);
    serve([
      "serve",
      "webdav",
      directory,
      "--addr",
      `127.0.0.1:${port}`,
      "--user",
      "ada",
      "--pass",
      "correct horse battery",
    ]);
    await waitForPort(port);
  });

  const credentials = (overrides: Record<string, unknown> = {}) => ({
    url: `http://127.0.0.1:${port}`,
    vendor: "other",
    username: "ada",
    password: "correct horse battery",
    folder: "",
    ...overrides,
  });

  const remote = (overrides: Record<string, unknown> = {}) =>
    buildRemote("webdav", credentials(overrides), { obscure });

  it("is found on this machine", async () => {
    expect(await rcloneAvailable()).toBe(true);
  });

  it("proves a destination works by writing, seeing and removing a file", async () => {
    await expect(checkConnection(await remote())).resolves.toBeUndefined();

    expect(await readdir(join(directory, "Balancia Backups"))).toEqual([]);
  });

  it("writes a file, lists it, reads it back byte for byte, and deletes it", async () => {
    const target = await remote();
    const bytes = Uint8Array.from({ length: 70_000 }, (_, i) => i % 256);
    await ensureDirectory(target);

    await putObject(
      target,
      "balancia-backup-20261009T033012Z.json.gz.age",
      bytes,
    );

    expect(await listObjects(target)).toEqual([
      "balancia-backup-20261009T033012Z.json.gz.age",
    ]);
    expect(
      Buffer.from(
        await readObject(
          target,
          "balancia-backup-20261009T033012Z.json.gz.age",
        ),
      ).equals(Buffer.from(bytes)),
    ).toBe(true);

    await deleteObject(target, "balancia-backup-20261009T033012Z.json.gz.age");
    expect(await listObjects(target)).toEqual([]);
  });

  it("reads back a file larger than the error-output cap, whole", async () => {
    const target = await remote({ folder: "big" });
    const bytes = Uint8Array.from(
      { length: 5 * 1024 * 1024 + 7 },
      (_, i) => (i * 7) % 256,
    );
    await ensureDirectory(target);
    await putObject(
      target,
      "balancia-backup-20261009T033012Z.json.gz.age",
      bytes,
    );

    const back = await readObject(
      target,
      "balancia-backup-20261009T033012Z.json.gz.age",
    );

    expect(back.length).toBe(bytes.length);
    expect(back.equals(Buffer.from(bytes))).toBe(true);
  });

  it("refuses to hand back a file it would have to cut short", async () => {
    const target = await remote({ folder: "big" });

    await expect(
      readObject(target, "balancia-backup-20261009T033012Z.json.gz.age", {
        maxBytes: 1024 * 1024,
      }),
    ).rejects.toMatchObject({
      code: "unknown",
      detail: expect.stringMatching(/larger/),
    });
  });

  it("hands a file over as it arrives, and errors the stream rather than ending it when it runs past the cap", async () => {
    const target = await remote({ folder: "big" });

    const stream = await streamObject(
      target,
      "balancia-backup-20261009T033012Z.json.gz.age",
      { maxBytes: 1024 * 1024 },
    );
    const reader = stream.getReader();
    let received = 0;
    const reading = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return "ended";
        received += value.length;
      }
    })();

    await expect(reading).rejects.toMatchObject({
      code: "unknown",
      detail: expect.stringMatching(/larger/),
    });
    // Something did arrive before the cap: it was streamed, not held.
    expect(received).toBeGreaterThan(0);
    expect(received).toBeLessThanOrEqual(1024 * 1024);
  });

  it("refuses a file that is not there before handing anything back", async () => {
    await expect(
      streamObject(
        await remote(),
        "balancia-backup-20200101T000000Z.json.gz.age",
      ),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("reads an empty file back as an empty file", async () => {
    const target = await remote({ folder: "empty" });
    await ensureDirectory(target);
    await putObject(
      target,
      "balancia-backup-20261009T033012Z.json.gz.age",
      new Uint8Array(),
    );

    expect(
      (await readObject(target, "balancia-backup-20261009T033012Z.json.gz.age"))
        .length,
    ).toBe(0);
  });

  it("keeps backups inside the folder it was given", async () => {
    const target = await remote({ folder: "family/backups" });
    await ensureDirectory(target);
    await putObject(
      target,
      "balancia-backup-20261009T033012Z.json.gz.age",
      new Uint8Array([1]),
    );

    expect(
      await readdir(join(directory, "family", "backups", "Balancia Backups")),
    ).toEqual(["balancia-backup-20261009T033012Z.json.gz.age"]);
  });

  it("reads an empty folder that was never made as empty", async () => {
    expect(await listObjects(await remote({ folder: "never-made" }))).toEqual(
      [],
    );
  });

  it("calls a wrong password a reason to reconnect, without echoing it", async () => {
    const attempt = checkConnection(
      await remote({ password: "not the password" }),
    );

    await expect(attempt).rejects.toMatchObject({ code: "reconnect" });
    await expect(attempt).rejects.not.toHaveProperty(
      "detail",
      expect.stringContaining("not the password"),
    );
  });

  it("calls a server that is not there unreachable, and tells the operator which one", async () => {
    const dead = await freePort();

    const info = vi.spyOn(logger, "info");
    const attempt = checkConnection(
      await remote({ url: `http://127.0.0.1:${dead}` }),
    );

    await expect(attempt).rejects.toMatchObject({
      code: "unreachable",
      detail: "",
    });
    // The address is what says what is wrong. It is not a secret, and is not
    // blanked from the log as if it were one.
    expect(JSON.stringify(info.mock.calls)).toContain(`127.0.0.1:${dead}`);
    info.mockRestore();
  });

  it("refuses a file name that is not one it made", async () => {
    const target = await remote();

    await expect(deleteObject(target, "../escape.txt")).rejects.toBeInstanceOf(
      BackupError,
    );
    await expect(deleteObject(target, "a b")).rejects.toBeInstanceOf(
      BackupError,
    );
  });
});

describe.skipIf(!CAN_SERVE_S3)("rclone over S3", () => {
  let port: number;

  beforeAll(async () => {
    port = await freePort();
    const buckets = join(root, "s3");
    await mkdir(join(buckets, "family-backups"), { recursive: true });
    serve([
      "serve",
      "s3",
      buckets,
      "--addr",
      `127.0.0.1:${port}`,
      "--auth-key",
      "AKIAEXAMPLE,s3cr3t-s3cr3t-s3cr3t",
    ]);
    await waitForPort(port);
  });

  const remote = (overrides: Record<string, unknown> = {}) =>
    buildRemote(
      "s3",
      {
        endpoint: `http://127.0.0.1:${port}`,
        region: "us-east-1",
        flavour: "Other",
        bucket: "family-backups",
        prefix: "",
        accessKeyId: "AKIAEXAMPLE",
        secretAccessKey: "s3cr3t-s3cr3t-s3cr3t",
        pathStyle: true,
        ...overrides,
      },
      { obscure },
    );

  it("proves a bucket works the way a backup will use it", async () => {
    await expect(checkConnection(await remote())).resolves.toBeUndefined();
  });

  it("writes under the prefix and finds it again", async () => {
    const target = await remote({ prefix: "ada" });
    await putObject(
      target,
      "balancia-backup-20261009T033012Z.json.gz.age",
      new Uint8Array([7, 8, 9]),
    );

    expect(await listObjects(target)).toEqual([
      "balancia-backup-20261009T033012Z.json.gz.age",
    ]);
    expect([
      ...(await readObject(
        target,
        "balancia-backup-20261009T033012Z.json.gz.age",
      )),
    ]).toEqual([7, 8, 9]);
  });

  it("fails, and never quietly succeeds, with the wrong secret", async () => {
    // Which words come back depends on the server: AWS says
    // SignatureDoesNotMatch (classified in errors.test.ts), while rclone's own
    // test server makes rclone report "is a file not a directory". What is
    // true of both, and what matters, is that the attempt is refused.
    await expect(
      checkConnection(
        await remote({ secretAccessKey: "wrong-wrong-wrong-wrong" }),
      ),
    ).rejects.toBeInstanceOf(BackupError);
  });

  it("calls a bucket that does not exist not found", async () => {
    await expect(
      checkConnection(await remote({ bucket: "no-such-bucket" })),
    ).rejects.toMatchObject({
      code: expect.stringMatching(/not_found|forbidden/),
    });
  });
});

describe.skipIf(!HAVE_RCLONE)("a server that redirects elsewhere", () => {
  // rclone follows a redirect, and has no option to stop it: the limit is in
  // docs/cloud-backup.md beside DNS rebinding. What must hold is that the
  // credentials stay behind — so nothing here may set `auth_redirect`.
  const opened: Server[] = [];

  afterAll(() => {
    for (const server of opened) server.close();
  });

  async function listening(server: Server): Promise<number> {
    opened.push(server);
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    if (typeof address !== "object" || !address) throw new Error("no port");
    return address.port;
  }

  it("does not take the password along to another host", async () => {
    const reached: (string | undefined)[] = [];
    const elsewhere = await listening(
      createHttpServer((request, response) => {
        reached.push(request.headers.authorization);
        response.statusCode = 404;
        response.end();
      }),
    );
    const origin = await listening(
      createHttpServer((request, response) => {
        response.statusCode = 307;
        response.setHeader(
          "location",
          `http://localhost:${elsewhere}${request.url ?? "/"}`,
        );
        response.end();
      }),
    );
    const target = await buildRemote(
      "webdav",
      {
        url: `http://127.0.0.1:${origin}`,
        vendor: "other",
        username: "ada",
        password: "correct horse battery",
        folder: "",
      },
      { obscure },
    );

    await listObjects(target).catch(() => []);

    for (const authorization of reached) expect(authorization).toBeUndefined();
  });
});

describe.skipIf(!HAVE_RCLONE)("what a server writes back", () => {
  const opened: Server[] = [];
  let answer = { status: 403, type: "text/plain", body: "" };
  let port: number;

  beforeAll(async () => {
    const server = createHttpServer((request, response) => {
      request.resume();
      // Its own answer, with the request's credentials read back at it.
      response.writeHead(answer.status, { "content-type": answer.type });
      response.end(
        `${answer.body} ${request.headers.authorization ?? ""}`.trim(),
      );
    });
    opened.push(server);
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    port = (server.address() as { port: number }).port;
  });

  afterAll(() => {
    for (const server of opened) {
      server.closeAllConnections();
      server.close();
    }
  });

  const dav = () =>
    buildRemote(
      "webdav",
      {
        url: `http://127.0.0.1:${port}`,
        vendor: "other",
        username: "ada",
        password: "correct horse battery",
        folder: "",
      },
      { obscure },
    );
  const s3 = () =>
    buildRemote(
      "s3",
      {
        endpoint: `http://127.0.0.1:${port}`,
        region: "us-east-1",
        flavour: "Other",
        bucket: "family",
        prefix: "",
        accessKeyId: "AKIAEXAMPLE",
        secretAccessKey: "s3cr3t-s3cr3t-s3cr3t",
        pathStyle: true,
      },
      { obscure },
    );

  async function failureFrom(attempt: Promise<unknown>): Promise<BackupError> {
    const error = await attempt.then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(BackupError);
    return error as BackupError;
  }

  const xml =
    "<Error><Code>WRITTENBYSERVER</Code><Message>WRITTENBYSERVER too</Message></Error>";

  it.each([
    ["WebDAV", dav, "text/plain", "WRITTENBYSERVER"],
    ["S3", s3, "application/xml", xml],
  ] as const)(
    "is not repeated over %s: only the status is",
    async (_, remote, type, body) => {
      answer = { status: 403, type, body };
      const target = await remote();

      for (const attempt of [
        () => putObject(target, "a.txt", new Uint8Array([1])),
        () => listObjects(target),
        () => readObject(target, "a.txt"),
      ]) {
        const failure = await failureFrom(attempt());
        expect(failure.code).toBe("forbidden");
        expect(failure.detail).toBe("HTTP 403");
        expect(failure.message).not.toContain("WRITTENBYSERVER");
      }
    },
  );

  it("cannot choose the status by writing one into its answer", async () => {
    answer = {
      status: 500,
      type: "text/plain",
      body: "a room number: 418 I'm a Teapot\nand more: 204 No Content\nthe end",
    };

    const failure = await failureFrom(checkConnection(await dav()));

    expect(failure.detail).toBe("HTTP 500");
  });

  it("gives no number where rclone wrote none", async () => {
    answer = { status: 200, type: "text/plain", body: "status: 418" };

    const failure = await failureFrom(checkConnection(await dav()));

    expect(failure.detail).toBe("");
  });

  it("reaches the operator's log without the credentials", async () => {
    answer = { status: 403, type: "text/plain", body: "WRITTENBYSERVER" };
    const info = vi.spyOn(logger, "info");

    await failureFrom(checkConnection(await dav()));

    const logged = JSON.stringify(info.mock.calls);
    info.mockRestore();
    expect(logged).toContain("WRITTENBYSERVER");
    expect(logged).not.toContain("correct horse battery");
    // The password as the request carried it, which is what a server can
    // hand back.
    expect(logged).not.toContain(
      Buffer.from("ada:correct horse battery").toString("base64"),
    );
  });
});

describe("without rclone", () => {
  it("says so plainly rather than crashing", async () => {
    process.env.BACKUP_RCLONE_PATH = "/nonexistent/rclone";
    resetEnvCache();
    try {
      await expect(obscure("x")).rejects.toMatchObject({ code: "unavailable" });
    } finally {
      delete process.env.BACKUP_RCLONE_PATH;
      resetEnvCache();
    }
  });
});
