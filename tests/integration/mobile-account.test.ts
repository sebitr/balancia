import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import { agentClients, agentGrants, sessions, users } from "@/lib/db/schema";
import { getEnv, resetEnvCache } from "@/lib/env";
import type { UserActor } from "@/lib/security/authorization";
import { setStorageDriver } from "@/lib/storage";
import { LocalStorageDriver } from "@/lib/storage/local-driver";
import {
  attachReceiptToExpense,
  listAttachmentsForExpense,
} from "@/modules/attachments/service";
import { hashPassword, verifyPassword } from "@/modules/auth/passwords";
import { createSession, SESSION_COOKIE_NAME } from "@/modules/auth/sessions";
import { expenseInputSchema } from "@/modules/expenses/schemas";
import { createExpense } from "@/modules/expenses/service";
import {
  addTestParticipant,
  createTestGroup,
  createTestUser,
  isoToday,
} from "../helpers/factories";
import { guestAt, keyFor, mobileCaller, type Asker } from "../helpers/mobile";

/**
 * The password, the assistants and the receipts, over the mobile API: what
 * each route answers, and who is let in.
 */

const asker = vi.hoisted(() => ({ value: null as Asker }));
const cookies = vi.hoisted(() => new Map<string, string>());

vi.mock("@/lib/security/actor", () => ({
  getCurrentUser: async () =>
    asker.value?.kind === "user" ? asker.value : null,
  getCurrentActor: async () => asker.value,
  getClientIp: async () => "127.0.0.1",
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (name: string) => {
      const value = cookies.get(name);
      return value === undefined ? undefined : { name, value };
    },
  }),
}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: () => undefined,
}));
vi.mock("next-intl/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next-intl/server")>()),
  getTranslations: async (namespace: string) =>
    (await import("../helpers/mobile")).englishTranslations(namespace),
}));

const profile = await import("@/app/api/profile/route");
const password = await import("@/app/api/profile/password/route");
const assistants = await import("@/app/api/assistants/route");
const assistant = await import("@/app/api/assistants/[grantId]/route");
const receipt =
  await import("@/app/api/groups/[groupId]/expenses/[expenseId]/attachments/[attachmentId]/route");

const call = mobileCaller(asker);

const OLD = "quiet-lantern-drifts-42";
const NEW = "amber-kettle-wanders-17";

async function hashOf(user: UserActor): Promise<string | null> {
  const [row] = await getDb()
    .select({ hash: users.passwordHash })
    .from(users)
    .where(eq(users.id, user.userId));
  return row.hash;
}

describe("the account's password", () => {
  it("sets a first one, then changes it, and keeps only this session", async () => {
    const ada = await createTestUser();
    const read = async () =>
      (await call(profile.GET, "GET", ada)).body.profile.hasPassword;
    expect(await read()).toBe(false);

    const mine = await createSession(ada.userId);
    await createSession(ada.userId);
    cookies.set(SESSION_COOKIE_NAME, mine.token);
    expect(
      await call(password.PUT, "PUT", ada, { body: { newPassword: OLD } }),
    ).toEqual({ status: 200, body: { ok: true } });
    expect(await read()).toBe(true);
    const live = await getDb()
      .select()
      .from(sessions)
      .where(eq(sessions.userId, ada.userId));
    expect(live.filter((row) => row.revokedAt === null)).toHaveLength(1);

    expect(
      await call(password.PUT, "PUT", ada, {
        body: { currentPassword: OLD, newPassword: NEW },
      }),
    ).toMatchObject({ status: 200 });
    expect(await verifyPassword(NEW, (await hashOf(ada))!)).toBe(true);
  });

  it("refuses without calling the reader signed out", async () => {
    const ada = await createTestUser();
    const before = await hashPassword(OLD);
    await getDb()
      .update(users)
      .set({ passwordHash: before })
      .where(eq(users.id, ada.userId));

    for (const [body, answer] of [
      // Leaving the current one out is no way round it.
      [{ newPassword: NEW }, { code: "passwordAlreadySet" }],
      [
        { currentPassword: "not-it-at-all", newPassword: NEW },
        {
          code: "wrongPassword",
          error: "Your current password is not correct.",
        },
      ],
      [
        { currentPassword: OLD, newPassword: "short" },
        { error: "Use at least 10 characters" },
      ],
      [
        { currentPassword: "", newPassword: NEW },
        { error: "Enter your current password" },
      ],
    ] as const) {
      expect(await call(password.PUT, "PUT", ada, { body })).toMatchObject({
        status: 422,
        body: answer,
      });
    }
    expect(await hashOf(ada)).toBe(before);
  });

  it("is rate limited by account, right or wrong", async () => {
    const ada = await createTestUser();
    const body = { currentPassword: "not-it-at-all", newPassword: NEW };
    let last = 0;
    for (let n = 0; n < 40 && last !== 429; n += 1) {
      last = (await call(password.PUT, "PUT", ada, { body })).status;
    }
    expect(last).toBe(429);
  });

  it("is nobody else's, and no key's", async () => {
    const ada = await createTestUser();
    const body = { newPassword: NEW };
    const key = await keyFor(ada);
    expect((await call(password.PUT, "PUT", ada, { body, key })).status).toBe(
      403,
    );
    expect((await call(password.PUT, "PUT", null, { body })).status).toBe(401);
    expect(await hashOf(ada)).toBeNull();
  });
});

describe("the assistants connected to the account", () => {
  async function connect(user: UserActor): Promise<string> {
    const [client] = await getDb()
      .insert(agentClients)
      .values({ name: "Claude", redirectUris: ["https://claude.example/cb"] })
      .returning({ id: agentClients.id });
    const [grant] = await getDb()
      .insert(agentGrants)
      .values({
        userId: user.userId,
        clientId: client.id,
        scope: "read",
        accessTokenHash: randomUUID(),
        accessExpiresAt: new Date(Date.now() + 3_600_000),
        refreshTokenHash: randomUUID(),
        refreshExpiresAt: new Date(Date.now() + 86_400_000),
      })
      .returning({ id: agentGrants.id });
    return grant.id;
  }

  it("lists them with the address, and disconnects one", async () => {
    const ada = await createTestUser();
    const id = await connect(ada);
    expect(await call(assistants.GET, "GET", ada)).toEqual({
      status: 200,
      body: {
        enabled: true,
        address: `${getEnv().appOrigin}/mcp`,
        connections: [
          {
            id,
            clientName: "Claude",
            clientHost: null,
            scope: "read",
            groupId: null,
            groupName: null,
            createdAt: expect.any(String),
            lastUsedAt: null,
          },
        ],
      },
    });

    // Somebody else's is answered as one that is gone, and stays.
    const params = { grantId: id };
    const grace = await createTestUser();
    expect(
      (await call(assistant.DELETE, "DELETE", grace, { params })).status,
    ).toBe(200);
    const list = async () =>
      (await call(assistants.GET, "GET", ada)).body.connections;
    expect(await list()).toHaveLength(1);

    expect(await call(assistant.DELETE, "DELETE", ada, { params })).toEqual({
      status: 200,
      body: { ok: true },
    });
    expect(await list()).toEqual([]);
  });

  it("has none where the operator switched them off", async () => {
    const ada = await createTestUser();
    vi.stubEnv("AGENT_ACCESS", "false");
    resetEnvCache();
    try {
      expect((await call(assistants.GET, "GET", ada)).body).toEqual({
        enabled: false,
        address: null,
        connections: [],
      });
    } finally {
      vi.unstubAllEnvs();
      resetEnvCache();
    }
  });

  it("refuses a key, a stranger and an id that is none", async () => {
    const ada = await createTestUser();
    const key = await keyFor(ada);
    const params = { grantId: await connect(ada) };
    expect((await call(assistants.GET, "GET", ada, { key })).status).toBe(403);
    expect((await call(assistants.GET, "GET", null)).status).toBe(401);
    expect(
      (await call(assistant.DELETE, "DELETE", ada, { params, key })).status,
    ).toBe(403);
    expect(
      (await call(assistant.DELETE, "DELETE", null, { params })).status,
    ).toBe(401);
    expect(
      (
        await call(assistant.DELETE, "DELETE", ada, {
          params: { grantId: "nope" },
        })
      ).status,
    ).toBe(404);
  });
});

describe("a receipt on an entry", () => {
  let storageRoot: string;
  beforeAll(async () => {
    storageRoot = await mkdtemp(path.join(tmpdir(), "balancia-storage-"));
    setStorageDriver(new LocalStorageDriver(storageRoot));
  });
  afterAll(async () => {
    setStorageDriver(undefined);
    await rm(storageRoot, { recursive: true, force: true });
  });

  async function entryWithReceipt() {
    const ada = await createTestUser();
    const group = await createTestGroup(ada);
    const seat = await addTestParticipant(group.groupId, "Bo");
    const expenseId = await createExpense(
      group.access,
      expenseInputSchema.parse({
        description: "Hotel",
        amount: "100",
        currency: "EUR",
        expenseDate: isoToday(),
        payers: [{ participantId: group.ownerParticipantId, amount: "100" }],
        splitMethod: "equal",
        splitEntries: [{ participantId: group.ownerParticipantId }],
      }),
    );
    const attached = await attachReceiptToExpense(group.access, expenseId, {
      name: "receipt.pdf",
      bytes: Buffer.concat([
        Buffer.from("%PDF-1.7\n"),
        Buffer.alloc(64, 0x20),
        Buffer.from("\n%%EOF\n"),
      ]),
    });
    const { id } = attached;
    const params = { groupId: group.groupId, expenseId, attachmentId: id };
    return { ada, group, seat, params };
  }

  it("goes for good", async () => {
    const { ada, params } = await entryWithReceipt();
    expect(await call(receipt.DELETE, "DELETE", ada, { params })).toEqual({
      status: 200,
      body: { ok: true },
    });
    expect(
      await listAttachmentsForExpense(params.groupId, params.expenseId),
    ).toEqual([]);
    expect((await call(receipt.DELETE, "DELETE", ada, { params })).status).toBe(
      404,
    );
  });

  it("stays for a key, an outsider and an id that is none", async () => {
    const { ada, params } = await entryWithReceipt();
    const key = await keyFor(ada);
    expect(
      (await call(receipt.DELETE, "DELETE", ada, { params, key })).status,
    ).toBe(403);
    expect(
      (await call(receipt.DELETE, "DELETE", await createTestUser(), { params }))
        .status,
    ).toBe(404);
    for (const id of ["groupId", "expenseId", "attachmentId"]) {
      expect(
        (
          await call(receipt.DELETE, "DELETE", ada, {
            params: { ...params, [id]: "nope" },
          })
        ).status,
      ).toBe(404);
    }
    expect(
      await listAttachmentsForExpense(params.groupId, params.expenseId),
    ).toHaveLength(1);
  });

  it("is a guest's to remove, who may edit the entry it is on", async () => {
    const { group, seat, params } = await entryWithReceipt();
    const guest = await guestAt(group.access, seat);
    expect(
      (await call(receipt.DELETE, "DELETE", guest, { params })).status,
    ).toBe(200);
  });
});
