import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import { backupDestinations, backupRuns } from "@/lib/db/schema";
import { resetEnvCache } from "@/lib/env";
import type { UserActor } from "@/lib/security/authorization";
import { createRecoveryKey } from "@/modules/backup/age";
import { BackupError } from "@/modules/backup/errors";
import {
  COOKIE_NAME,
  decodePending,
  encodePending,
} from "@/modules/backup/oauth-state";
import type { BackupTransport } from "@/modules/backup/transport";
import { createTestGroup, createTestUser } from "../helpers/factories";
import { keyFor, mobileCaller, type Asker } from "../helpers/mobile";

/**
 * Cloud backup over the mobile API, against a real database and a cloud that
 * is not there.
 *
 * What a backup holds and when one runs is `src/modules/backup`'s own to test.
 * Here is what the routes answer, and the trip to a provider: a code is handed
 * from one browser to another on its way back, so what is held to is that a
 * trip ends only where it began, once, and for the person who began it.
 */

const asker = vi.hoisted(() => ({ value: null as Asker }));
const jar = vi.hoisted(() => new Map<string, string>());
const cloud = vi.hoisted(() => ({
  fail: null as Error | null,
  signedIn: true,
  logged: [] as unknown[],
}));

vi.mock("@/lib/security/actor", () => ({
  getCurrentUser: async () =>
    asker.value?.kind === "user" ? asker.value : null,
  getCurrentActor: async () => asker.value,
  getClientIp: async () => "127.0.0.1",
}));
vi.mock("@/lib/logger", () => {
  const write = (...line: unknown[]) => void cloud.logged.push(line);
  return {
    logger: { debug: write, info: write, warn: write, error: write },
  };
});
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (name: string) =>
      jar.get(name) ? { name, value: jar.get(name) } : undefined,
    set: (name: string, value: string) => void jar.set(name, value),
  }),
}));
vi.mock("next-intl/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next-intl/server")>()),
  getLocale: async () => "en",
  getTranslations: async (namespace: string) =>
    (await import("../helpers/mobile")).englishTranslations(namespace),
}));
vi.mock("@/modules/auth/cookies", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/auth/cookies")>()),
  isStillSignedIn: async () => cloud.signedIn,
}));
vi.mock("@/lib/jobs/queue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/jobs/queue")>()),
  publish: async () => "job-id",
}));
vi.mock("@/modules/backup/transport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/backup/transport")>()),
  openTransport: async (): Promise<BackupTransport> => ({
    check: async () => {
      if (cloud.fail) throw cloud.fail;
    },
    ensureDirectory: async () => {},
    put: async () => {},
    list: async () => [],
    remove: async () => {},
    read: async () =>
      new ReadableStream<Uint8Array>({ start: (c) => c.close() }),
  }),
}));

const screen = await import("@/app/api/backup/route");
const key = await import("@/app/api/backup/key/route");
const destinations = await import("@/app/api/backup/destinations/route");
const test = await import("@/app/api/backup/destinations/test/route");
const destination = await import("@/app/api/backup/destinations/[id]/route");
const setup = await import("@/app/api/backup/destinations/[id]/setup/route");
const details =
  await import("@/app/api/backup/destinations/[id]/credentials/route");
const run = await import("@/app/api/backup/destinations/[id]/run/route");
const retention =
  await import("@/app/api/backup/destinations/[id]/retention/route");
const estimate = await import("@/app/api/backup/receipts-estimate/route");
const begin = await import("@/app/api/backup/oauth/[kind]/begin/route");
const complete = await import("@/app/api/backup/oauth/[kind]/complete/route");
const start = await import("@/app/api/backup/oauth/[kind]/start/route");
const callback = await import("@/app/api/backup/oauth/[kind]/callback/route");

const call = mobileCaller(asker);

const S3 = {
  provider: "s3",
  credentials: {
    endpoint: "https://s3.example.com",
    region: "auto",
    flavour: "Other",
    bucket: "copies",
    accessKeyId: "access-key-id",
    secretAccessKey: "secret-access-key",
  },
};
const CHOICES = {
  frequency: "weekly",
  keepLast: 5,
  retention: "count",
  excludedGroupIds: [] as string[],
  includeReceipts: false,
};
const OWN = { clientId: "mine.apps.example", clientSecret: "my-secret-9" };
const OK = { status: 200, body: { ok: true } };

/** Google's three answers, for a trip that goes all the way. */
const google = vi.fn(async (input: string | URL | Request) =>
  String(input instanceof Request ? input.url : input).includes("token")
    ? Response.json({
        access_token: "access-1",
        refresh_token: "refresh-1",
        expires_in: 3600,
      })
    : Response.json({ user: { emailAddress: "ada@gmail.com" } }),
);

let ada: UserActor;

beforeEach(async () => {
  jar.clear();
  google.mockClear();
  vi.stubGlobal("fetch", google);
  Object.assign(cloud, { fail: null, signedIn: true, logged: [] });
  process.env.BACKUP_GOOGLE_CLIENT_ID = "server.apps.example";
  process.env.BACKUP_GOOGLE_CLIENT_SECRET = "server-secret";
  resetEnvCache();
  ada = await withKey(await createTestUser({ name: "Ada" }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.BACKUP_GOOGLE_CLIENT_ID;
  delete process.env.BACKUP_GOOGLE_CLIENT_SECRET;
  resetEnvCache();
});

async function withKey(user: UserActor): Promise<UserActor> {
  const { recipient } = await createRecoveryKey();
  const saved = await call(key.PUT, "PUT", user, { body: { recipient } });
  expect(saved).toEqual({
    status: 200,
    body: { fingerprint: expect.any(String) },
  });
  return user;
}

async function added(user = ada): Promise<string> {
  const { status, body } = await call(destinations.POST, "POST", user, {
    body: { ...S3, ...CHOICES },
  });
  expect(status).toBe(201);
  return body.id;
}

const refused = (code: string) => ({
  status: 422,
  body: { code, detail: expect.any(String) },
});

describe("cloud backup over the mobile API", () => {
  it("reads the whole screen, with dates as text and nothing secret in it", async () => {
    const group = await createTestGroup(ada, { name: "Flat" });
    const id = await added();
    const { status, body } = await call(screen.GET, "GET", ada);

    expect(status).toBe(200);
    expect(body).toMatchObject({
      available: expect.any(Boolean),
      key: {
        fingerprint: expect.any(String),
        createdAt: expect.stringMatching(/Z$/),
      },
      destinations: [
        {
          id,
          provider: "s3",
          label: expect.stringContaining("copies"),
          ...CHOICES,
          status: "active",
          nextRunAt: expect.stringMatching(/Z$/),
        },
      ],
      pendingSetup: null,
      canAddDestination: true,
      ownedGroups: [{ id: group.groupId, name: "Flat", archived: false }],
      receipts: { count: 0, bytes: 0 },
    });
    expect(
      body.providers.find((one: { id: string }) => one.id === "google_drive"),
    ).toEqual({
      id: "google_drive",
      kind: "oauth",
      experimental: false,
      availability: "available",
      instanceApp: true,
      redirectUri: expect.stringContaining("/api/backup/oauth/google/callback"),
    });
    // The first backup was started by adding it.
    expect(body.runs).toEqual({
      [id]: [
        {
          id: expect.any(String),
          trigger: "manual",
          status: "running",
          startedAt: expect.stringMatching(/Z$/),
          finishedAt: null,
          groupCount: 0,
          bytes: 0,
          objectName: null,
          receiptsWritten: 0,
          receiptsPending: 0,
          errorCode: null,
          errorDetail: null,
        },
      ],
    });
    expect(JSON.stringify(body)).not.toMatch(
      /secret-access-key|access-key-id|server-secret|age1/,
    );
  });

  it("refuses the private half of a key, and an unreadable one", async () => {
    const { identity } = await createRecoveryKey();
    for (const recipient of [identity, "nonsense"]) {
      expect(
        await call(key.PUT, "PUT", ada, { body: { recipient } }),
      ).toMatchObject(refused("invalidKey"));
    }
    expect(JSON.stringify(cloud.logged)).not.toContain(identity);
  });

  it("tests details without keeping them, and says why they do not work", async () => {
    expect(await call(test.POST, "POST", ada, { body: S3 })).toEqual(OK);
    cloud.fail = new BackupError("forbidden", "HTTP 403");
    expect(await call(test.POST, "POST", ada, { body: S3 })).toEqual({
      status: 422,
      body: { code: "forbidden", detail: "HTTP 403" },
    });
    expect(
      await call(test.POST, "POST", ada, {
        body: { provider: "s3", credentials: {} },
      }),
    ).toMatchObject(refused("invalidDetails"));
    // An account provider is connected by the trip, never by typed details.
    const { status, body } = await call(test.POST, "POST", ada, {
      body: { provider: "google_drive", credentials: {} },
    });
    expect([status, body.code]).toEqual([422, undefined]);
    expect((await call(screen.GET, "GET", ada)).body.destinations).toHaveLength(
      0,
    );
  });

  it("changes, reruns, replaces and forgets a destination", async () => {
    const id = await added();
    const params = { id };
    const shown = async () =>
      (await call(screen.GET, "GET", ada)).body.destinations;

    expect(
      await call(destination.PATCH, "PATCH", ada, {
        params,
        body: { paused: true, retention: "tiered" },
      }),
    ).toEqual(OK);
    expect(await shown()).toMatchObject([
      { status: "paused", retention: "tiered", keepLast: 5 },
    ]);
    await call(destination.PATCH, "PATCH", ada, {
      params,
      body: { paused: false },
    });

    // One is in hand already, from adding it.
    expect(await call(run.POST, "POST", ada, { params })).toEqual({
      status: 200,
      body: { started: false },
    });
    await getDb()
      .update(backupRuns)
      .set({ status: "succeeded", finishedAt: new Date() })
      .where(eq(backupRuns.destinationId, id));
    expect((await call(run.POST, "POST", ada, { params })).body).toEqual({
      started: true,
    });

    expect(
      await call(retention.GET, "GET", ada, { params, query: "?keep=5" }),
    ).toEqual({ status: 200, body: { count: 0 } });
    for (const query of ["", "?keep=0", "?keep=many"]) {
      expect(
        (await call(retention.GET, "GET", ada, { params, query })).status,
      ).toBe(422);
    }

    expect(
      await call(details.PUT, "PUT", ada, {
        params,
        body: { credentials: S3.credentials },
      }),
    ).toEqual(OK);

    const next = await call(destinations.POST, "POST", ada, {
      body: { ...S3, ...CHOICES, replaces: id },
    });
    expect(next.status).toBe(201);
    expect((await shown()).map((one: { id: string }) => one.id)).toEqual([
      next.body.id,
    ]);
    expect(
      await call(destination.DELETE, "DELETE", ada, {
        params: { id: next.body.id },
      }),
    ).toEqual(OK);
    expect(await shown()).toEqual([]);
  });

  it("keeps nothing a session that ended meanwhile asked for", async () => {
    cloud.signedIn = false;
    expect(
      await call(destinations.POST, "POST", ada, {
        body: { ...S3, ...CHOICES },
      }),
    ).toMatchObject(refused("notFound"));
    expect(
      await getDb()
        .select()
        .from(backupDestinations)
        .where(eq(backupDestinations.userId, ada.userId)),
    ).toEqual([]);
  });

  it("estimates the receipts of the groups that are ticked", async () => {
    expect(
      await call(estimate.POST, "POST", ada, {
        body: { excludedGroupIds: [] },
      }),
    ).toEqual({ status: 200, body: { count: 0, bytes: 0 } });
    expect(
      (
        await call(estimate.POST, "POST", ada, {
          body: { excludedGroupIds: ["nope"] },
        })
      ).status,
    ).toBe(422);
  });

  it("answers nobody else, no key, and no malformed id", async () => {
    const id = await added();
    const ben = await withKey(await createTestUser({ name: "Ben" }));
    const apiKey = await keyFor(ada);
    const params = { id };
    const kind = { kind: "google" };
    const one = [
      [destination.PATCH, "PATCH", { params, body: { paused: true } }],
      [destination.DELETE, "DELETE", { params }],
      [details.PUT, "PUT", { params, body: { credentials: S3.credentials } }],
      [run.POST, "POST", { params }],
      [setup.POST, "POST", { params, body: CHOICES }],
      [retention.GET, "GET", { params, query: "?keep=5" }],
    ] as const;
    const all = [
      ...one,
      [screen.GET, "GET", {}],
      [key.PUT, "PUT", { body: { recipient: "age1" } }],
      [destinations.POST, "POST", { body: { ...S3, ...CHOICES } }],
      [test.POST, "POST", { body: S3 }],
      [estimate.POST, "POST", { body: { excludedGroupIds: [] } }],
      [begin.POST, "POST", { params: kind, body: {} }],
      [
        complete.POST,
        "POST",
        { params: kind, body: { state: "app.x", code: "c" } },
      ],
    ] as const;

    for (const [handler, method, sent] of one) {
      expect(await call(handler, method, ben, sent)).toMatchObject(
        refused("notFound"),
      );
      expect(
        (await call(handler, method, ada, { ...sent, params: { id: "nope" } }))
          .status,
      ).toBe(404);
    }
    for (const [handler, method, sent] of all) {
      expect((await call(handler, method, null, sent)).status).toBe(401);
      expect(
        (await call(handler, method, ada, { ...sent, key: apiKey })).status,
      ).toBe(403);
    }
    expect(
      (await call(screen.GET, "GET", ada)).body.destinations,
    ).toMatchObject([{ id, status: "active" }]);
  });
});

describe("the iPhone app's trip to a provider", () => {
  const params = { kind: "google" };
  const pending = () => decodePending(jar.get(COOKIE_NAME));

  /** The app asks to leave, and gets the provider's address. */
  async function leave(as = ada, body: object = {}) {
    const answer = await call(begin.POST, "POST", as, { params, body });
    expect(answer.status).toBe(200);
    return new URL(answer.body.url);
  }
  /** Whoever's browser the provider sends back, and where it ends up. */
  async function comeBack(query: Record<string, string>, as: Asker = null) {
    asker.value = as;
    const response = await callback.GET(
      new Request(
        `http://localhost/api/backup/oauth/google/callback?${new URLSearchParams(query)}`,
      ),
      { params: Promise.resolve(params) } as never,
    );
    expect(response.status).toBe(303);
    return new URL(response.headers.get("location")!);
  }
  const finish = (state: string, code = "the-code", as: Asker = ada) =>
    call(complete.POST, "POST", as, { params, body: { state, code } });
  /** A trip the web began, in the browser whose cookies `jar` holds. */
  async function leaveOnTheWeb() {
    asker.value = ada;
    const response = await start.GET(
      new Request("http://localhost/api/backup/oauth/google/start"),
      { params: Promise.resolve(params) } as never,
    );
    return new URL(response.headers.get("location")!).searchParams.get(
      "state",
    )!;
  }

  it("goes out, comes back through a browser that holds nothing, and is finished once", async () => {
    const url = await leave();
    expect(url.origin).toBe("https://accounts.google.com");
    const state = url.searchParams.get("state")!;
    expect(state).toMatch(/^app\./);
    const cookie = jar.get(COOKIE_NAME)!;

    // The other browser: no session here, and no cookie to read or burn.
    jar.clear();
    const handed = await comeBack({ code: "4/the code+&=", state });
    expect(`${handed.protocol}//${handed.host}`).toBe(
      "balancia://backup-connected",
    );
    expect(Object.fromEntries(handed.searchParams)).toEqual({
      code: "4/the code+&=",
      state,
    });
    expect(jar.size).toBe(0);
    expect(google).not.toHaveBeenCalled();

    jar.set(COOKIE_NAME, cookie);
    const done = await finish(state);
    expect(done).toEqual({
      status: 200,
      body: { connected: expect.any(String) },
    });
    expect(jar.get(COOKIE_NAME)).toBe("");
    expect((await call(screen.GET, "GET", ada)).body).toMatchObject({
      destinations: [],
      pendingSetup: { id: done.body.connected, provider: "google_drive" },
      runs: {},
    });

    // Once. The same pair again finds nothing to finish.
    google.mockClear();
    expect(await finish(state)).toEqual({
      status: 422,
      body: { code: "expired", detail: "" },
    });
    expect(google).not.toHaveBeenCalled();

    expect(
      await call(setup.POST, "POST", ada, {
        params: { id: done.body.connected },
        body: CHOICES,
      }),
    ).toEqual({ status: 200, body: { id: done.body.connected } });
    const written = JSON.stringify(cloud.logged);
    for (const secret of [state, "the-code", "refresh-1", "server-secret"]) {
      expect(written).not.toContain(secret);
    }
  });

  it("hands the app a refusal in one word, and touches no cookie", async () => {
    const state = (await leave()).searchParams.get("state")!;
    const cookie = jar.get(COOKIE_NAME);
    const words = async (query: Record<string, string>) =>
      (await comeBack({ state, ...query })).search;
    expect(await words({ error: "access_denied" })).toBe("?error=denied");
    expect(await words({ error: "server_error" })).toBe("?error=failed");
    expect(await words({})).toBe("?error=failed");
    expect(await words({ code: "c".repeat(5000) })).toBe("?error=failed");
    expect(jar.get(COOKIE_NAME)).toBe(cookie);
    expect(JSON.stringify(cloud.logged)).not.toContain(state);
  });

  it("cannot be finished in the web's callback, even in the browser that holds the cookie", async () => {
    const state = (await leave()).searchParams.get("state")!;
    const cookie = jar.get(COOKIE_NAME);
    const to = await comeBack({ code: "the-code", state }, ada);
    expect(to.protocol).toBe("balancia:");
    expect(jar.get(COOKIE_NAME)).toBe(cookie);

    // Nor with the mark taken off, which is no longer the state it left with.
    const bare = await comeBack(
      { code: "the-code", state: state.slice("app.".length) },
      ada,
    );
    expect(bare.searchParams.get("connect")).toBe("expired");
    expect(google).not.toHaveBeenCalled();
  });

  it("does not finish a trip the web began, nor send one to the app", async () => {
    const state = await leaveOnTheWeb();
    expect(state).not.toContain(".");
    expect(await finish(state)).toMatchObject(refused("expired"));
    // Burned by the attempt, so the web cannot finish it afterwards either.
    expect(
      (await comeBack({ code: "the-code", state }, ada)).searchParams.get(
        "connect",
      ),
    ).toBe("expired");

    const again = await leaveOnTheWeb();
    expect(await finish(`app.${again}`)).toMatchObject(refused("expired"));
    expect(google).not.toHaveBeenCalled();

    // Left alone, it ends on the web as it always did.
    const third = await leaveOnTheWeb();
    const home = await comeBack({ code: "the-code", state: third }, ada);
    expect(home.protocol).toMatch(/^https?:$/);
    expect(home.pathname).toBe("/settings/backup/setup");
    expect(home.searchParams.get("connected")).toBeTruthy();
  });

  it("does not let a forged app return cost a web trip its cookie", async () => {
    const state = await leaveOnTheWeb();
    await comeBack({ code: "x", state: "app.made-up" }, ada);
    const home = await comeBack({ code: "the-code", state }, ada);
    expect(home.searchParams.get("connected")).toBeTruthy();
  });

  it("belongs to who began it, for the provider they chose, in its ten minutes", async () => {
    const ben = await withKey(await createTestUser());
    const expired = refused("expired");
    const state = async () => (await leave()).searchParams.get("state")!;

    expect(await finish(await state(), "c", ben)).toMatchObject(expired);
    expect(await finish("app.someone-elses")).toMatchObject(expired);
    await state();
    expect(await finish("app.someone-elses")).toMatchObject(expired);

    const other = await state();
    expect(
      await call(complete.POST, "POST", ada, {
        params: { kind: "dropbox" },
        body: { state: other, code: "c" },
      }),
    ).toMatchObject(expired);

    const late = await state();
    jar.set(
      COOKIE_NAME,
      encodePending({ ...pending()!, expiresAt: Date.now() - 1 }),
    );
    expect(await finish(late)).toMatchObject(expired);
    expect(google).not.toHaveBeenCalled();
  });

  it("burns the cookie on an answer it cannot read", async () => {
    const state = (await leave()).searchParams.get("state")!;
    expect(
      (await call(complete.POST, "POST", ada, { params, body: { state } }))
        .status,
    ).toBe(422);
    expect(await finish(state)).toMatchObject(refused("expired"));
  });

  it("carries a pasted app, and says nothing of its secret", async () => {
    const url = await leave(ada, OWN);
    expect(url.searchParams.get("client_id")).toBe(OWN.clientId);
    expect(url.toString()).not.toContain(OWN.clientSecret);
    expect(jar.get(COOKIE_NAME)).not.toContain(OWN.clientSecret);
    expect(pending()?.app).toEqual(OWN);
    expect(
      await call(begin.POST, "POST", ada, {
        params,
        body: { clientId: OWN.clientId },
      }),
    ).toMatchObject(refused("invalidDetails"));
  });

  it("reconnects a destination of the reader's own", async () => {
    const first = await finish((await leave()).searchParams.get("state")!);
    const id = first.body.connected;
    const url = await leave(ada, { reconnect: id });
    expect(await finish(url.searchParams.get("state")!)).toEqual({
      status: 200,
      body: { reconnected: true },
    });

    const ben = await withKey(await createTestUser());
    for (const reconnect of [id, randomUUID()]) {
      expect(
        await call(begin.POST, "POST", ben, { params, body: { reconnect } }),
      ).toMatchObject(refused("notFound"));
    }
  });

  it("does not set out without a key, an app, or a provider there is", async () => {
    expect(
      await call(begin.POST, "POST", await createTestUser(), {
        params,
        body: {},
      }),
    ).toMatchObject(refused("noKey"));
    expect(
      await call(begin.POST, "POST", ada, {
        params: { kind: "dropbox" },
        body: {},
      }),
    ).toMatchObject(refused("app"));
    for (const handler of [begin.POST, complete.POST]) {
      expect(
        (
          await call(handler, "POST", ada, {
            params: { kind: "icloud" },
            body: {},
          })
        ).status,
      ).toBe(404);
    }
    expect(jar.get(COOKIE_NAME) ?? "").toBe("");
  });
});
