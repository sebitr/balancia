import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { setStorageDriver, LocalStorageDriver } from "@/lib/storage";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { groupSnapshots } from "@/lib/db/schema";
import { expenseInputSchema } from "@/modules/expenses/schemas";
import { createExpense } from "@/modules/expenses/service";
import { deleteGroup } from "@/modules/groups/service";
import { encodeVersion, takeGroupVersion } from "@/modules/snapshots/service";
import {
  addTestParticipant,
  createTestGroup,
  createTestUser,
  isoToday,
} from "../helpers/factories";
import {
  guestAt,
  joinGroup,
  keyFor,
  mobileCaller,
  type Asker,
} from "../helpers/mobile";

/**
 * Earlier versions and deleted groups over the mobile API. What a version
 * keeps and what a copy makes is `group-snapshots.test.ts`'s and
 * `deleted-group-recovery.test.ts`'s; here is what the routes answer.
 */

const asker = vi.hoisted(() => ({ value: null as Asker }));

vi.mock("@/lib/security/actor", () => ({
  getCurrentUser: async () =>
    asker.value?.kind === "user" ? asker.value : null,
  getCurrentActor: async () => asker.value,
  getClientIp: async () => "127.0.0.1",
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next-intl/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next-intl/server")>()),
  getLocale: async () => "en",
  getTranslations: async (namespace: string) =>
    (await import("../helpers/mobile")).englishTranslations(namespace),
}));
vi.mock("@/lib/jobs/queue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/jobs/queue")>()),
  publish: async () => "job-id",
}));

const versions = await import("@/app/api/groups/[groupId]/versions/route");
const version =
  await import("@/app/api/groups/[groupId]/versions/[versionId]/route");
const copy =
  await import("@/app/api/groups/[groupId]/versions/[versionId]/copy/route");
const deleted = await import("@/app/api/deleted-groups/route");
const deletedGroup =
  await import("@/app/api/deleted-groups/[deletedGroupId]/route");
const deletedVersion =
  await import("@/app/api/deleted-groups/[deletedGroupId]/versions/[versionId]/route");
const deletedCopy =
  await import("@/app/api/deleted-groups/[deletedGroupId]/versions/[versionId]/copy/route");
const groupRoute = await import("@/app/api/groups/[groupId]/route");

const call = mobileCaller(asker);

let storageRoot: string;
beforeAll(async () => {
  storageRoot = await mkdtemp(path.join(tmpdir(), "balancia-versions-"));
  setStorageDriver(new LocalStorageDriver(storageRoot));
});
afterAll(async () => {
  setStorageDriver(undefined);
  await rm(storageRoot, { recursive: true, force: true });
});

/** Ada owns Ski trip, Ben is a member and Dana a guest; one version is kept. */
async function skiTrip() {
  const ada = await createTestUser({ name: "Ada" });
  const ben = await createTestUser({ name: "Ben" });
  const group = await createTestGroup(ada, { name: "Ski trip" });
  const benId = (await joinGroup(group.groupId, ben)).participantId!;
  const danaId = await addTestParticipant(group.groupId, "Dana");
  await createExpense(
    group.access,
    expenseInputSchema.parse({
      description: "Chalet",
      amount: "9000",
      currency: "CHF",
      expenseDate: isoToday(),
      payers: [{ participantId: group.ownerParticipantId, amount: "9000" }],
      splitMethod: "equal",
      splitEntries: [group.ownerParticipantId, benId].map((participantId) => ({
        participantId,
      })),
    }),
  );
  await takeGroupVersion(group.groupId);
  const [kept] = await getDb()
    .select({ id: groupSnapshots.id })
    .from(groupSnapshots)
    .where(eq(groupSnapshots.groupId, group.groupId));
  const adaId = group.ownerParticipantId;
  const params = { groupId: group.groupId, versionId: kept.id };
  return { ada, ben, group, adaId, benId, danaId, params };
}

let f: Awaited<ReturnType<typeof skiTrip>>;
beforeEach(async () => {
  f = await skiTrip();
});

/** The day as both a live group and a deleted one answer it. */
function theDay(canCopy: boolean) {
  return {
    status: 200,
    body: {
      version: {
        id: f.params.versionId,
        coversDay: expect.stringMatching(/^\d{4}-\d\d-\d\d$/),
        takenAt: expect.stringMatching(/Z$/),
        entryCount: 1,
        canCopy,
        refusal: null,
        day: {
          groupName: "Ski trip",
          peopleCount: 3,
          balances: [
            {
              currency: "CHF",
              entries: expect.arrayContaining([
                { participantId: f.adaId, displayName: "Ada", amount: "4500" },
                { participantId: f.benId, displayName: "Ben", amount: "-4500" },
              ]),
            },
          ],
          entries: [
            {
              kind: "expense",
              id: expect.any(String),
              date: isoToday(),
              description: "Chalet",
              amount: "9000",
              currency: "CHF",
              from: ["Ada"],
              to: null,
            },
          ],
          hidden: 0,
        },
      },
    },
  };
}

describe("a group's earlier versions", () => {
  it("lists them, and opens one for a member to read", async () => {
    const { params } = f;
    expect(await call(versions.GET, "GET", f.ben, { params })).toEqual({
      status: 200,
      body: {
        keeping: true,
        today: expect.any(String),
        count: 1,
        recent: expect.arrayContaining([
          {
            kind: "version",
            id: params.versionId,
            coversDay: expect.any(String),
            entryCount: 1,
            lastChangedBy: { name: "Ada", isReader: false },
          },
        ]),
        monthly: [],
      },
    });
    expect(await call(version.GET, "GET", f.ada, { params })).toEqual(
      theDay(true),
    );
    expect(await call(version.GET, "GET", f.ben, { params })).toEqual(
      theDay(false),
    );
  });

  it("says what a copy brings back, makes it, and the copy says so", async () => {
    const { params } = f;
    expect(await call(copy.GET, "GET", f.ada, { params })).toEqual({
      status: 200,
      body: {
        preview: {
          groupName: "Ski trip",
          coversDay: expect.any(String),
          entryCount: 1,
          peopleCount: 3,
          receipts: { total: 0, available: 0 },
          recurring: 0,
          recurringSkipped: 0,
          you: { id: f.adaId, displayName: "Ada" },
          places: expect.arrayContaining([
            { id: f.danaId, displayName: "Dana" },
          ]),
          asked: [{ id: f.benId, displayName: "Ben" }],
        },
      },
    });
    const made = await call(copy.POST, "POST", f.ada, {
      params,
      body: { you: f.adaId, name: "Ski trip, again" },
    });
    expect(made).toEqual({
      status: 201,
      body: { groupId: expect.any(String), asked: 1 },
    });

    const read = async (as: Asker, groupId: string, key?: string) =>
      (await call(groupRoute.GET, "GET", as, { params: { groupId }, key }))
        .body;
    const copied = await read(f.ada, made.body.groupId);
    expect(copied).toMatchObject({
      copyOf: { name: "Ski trip", asOf: expect.any(String), asked: 1 },
      earlierVersions: { count: 0, newest: null, keeping: true },
      permissions: { viewEarlierVersions: true, copyEarlierVersion: true },
    });
    const original = await read(f.ben, f.group.groupId);
    expect(original).toMatchObject({
      copyOf: null,
      earlierVersions: { count: 1, newest: expect.any(String), keeping: true },
      permissions: { viewEarlierVersions: true, copyEarlierVersion: false },
    });
    const guest = await guestAt(f.group.access, f.danaId);
    expect((await read(guest, f.group.groupId)).earlierVersions).toBeNull();
    expect(
      (await read(f.ada, f.group.groupId, await keyFor(f.ada))).earlierVersions,
    ).toBeNull();
  });

  it("answers a refused copy by its code", async () => {
    const gone = { ...f.params, versionId: randomUUID() };
    const body = { you: f.adaId, name: "" };
    for (const [handler, method, sent] of [
      [copy.GET, "GET", undefined],
      [copy.POST, "POST", body],
    ] as const) {
      expect(
        await call(handler, method, f.ada, { params: gone, body: sent }),
      ).toEqual({ status: 404, body: { code: "gone" } });
    }
    expect(
      (await call(version.GET, "GET", f.ada, { params: gone })).status,
    ).toBe(404);
    expect(
      await call(copy.POST, "POST", f.ada, {
        params: f.params,
        body: { you: f.adaId, name: "x".repeat(500) },
      }),
    ).toEqual({ status: 422, body: { code: "invalid-name" } });

    await getDb()
      .update(groupSnapshots)
      .set({ data: encodeVersion({ nothing: true } as never)! })
      .where(eq(groupSnapshots.id, f.params.versionId));
    expect(
      (await call(version.GET, "GET", f.ada, { params: f.params })).body
        .version,
    ).toMatchObject({ day: null, refusal: "not-an-export", canCopy: false });
  });

  it("is no guest's, no key's and nobody else's", async () => {
    const guest = await guestAt(f.group.access, f.danaId);
    const key = await keyFor(f.ada);
    const outsider = await createTestUser();
    for (const [handler, method] of [
      [versions.GET, "GET"],
      [version.GET, "GET"],
      [copy.GET, "GET"],
      [copy.POST, "POST"],
    ] as const) {
      const body = method === "POST" ? { you: "", name: "" } : undefined;
      const ask = (as: Asker, extra = {}) =>
        call(handler, method, as, { params: f.params, body, ...extra });
      expect(await ask(guest)).toMatchObject({
        status: 403,
        body: { code: "noPermission" },
      });
      expect((await ask(f.ada, { key })).status).toBe(403);
      expect((await ask(outsider)).status).toBe(404);
      expect((await ask(null)).status).toBe(401);
      expect(
        (await ask(f.ada, { params: { ...f.params, groupId: "nope" } })).status,
      ).toBe(404);
      if (handler !== versions.GET) {
        expect(
          (await ask(f.ada, { params: { ...f.params, versionId: "nope" } }))
            .status,
        ).toBe(404);
      }
    }
    // A member reads them; making a group of one is the owner's.
    expect(
      (await call(copy.GET, "GET", f.ben, { params: f.params })).status,
    ).toBe(403);
  });
});

describe("a group its owner deleted", () => {
  let params: { deletedGroupId: string; versionId: string };
  beforeEach(async () => {
    await deleteGroup(f.group.access);
    const { body } = await call(deleted.GET, "GET", f.ada);
    const deletedGroupId = body.groups[0].id as string;
    const held = await call(deletedGroup.GET, "GET", f.ada, {
      params: { deletedGroupId },
    });
    params = {
      deletedGroupId,
      versionId: held.body.recent.find(
        (row: { kind: string }) => row.kind === "version",
      ).id,
    };
    f = { ...f, params: { ...f.params, versionId: params.versionId } };
  });

  it("is listed with its days, and restored as a new group", async () => {
    const group = {
      id: params.deletedGroupId,
      name: "Ski trip",
      timezone: "UTC",
      deletedAt: expect.stringMatching(/Z$/),
      expiresAt: expect.stringMatching(/Z$/),
      daysLeft: 30,
      versions: expect.any(Number),
    };
    expect(await call(deleted.GET, "GET", f.ada)).toEqual({
      status: 200,
      body: { groups: [group] },
    });
    // Whole, so nothing the server knows beside it can start to be sent.
    expect(await call(deletedGroup.GET, "GET", f.ada, { params })).toEqual({
      status: 200,
      body: {
        group,
        count: expect.any(Number),
        recent: expect.any(Array),
        monthly: [],
      },
    });
    expect(await call(deletedVersion.GET, "GET", f.ada, { params })).toEqual(
      theDay(true),
    );
    expect(
      (await call(deletedCopy.GET, "GET", f.ada, { params })).body.preview,
    ).toMatchObject({ you: { displayName: "Ada" }, asked: [] });
    expect(
      await call(deletedCopy.POST, "POST", f.ada, {
        params,
        body: { you: f.adaId, name: "Back" },
      }),
    ).toEqual({
      status: 201,
      body: { groupId: expect.any(String), asked: 0 },
    });
  });

  it("is that account's alone", async () => {
    expect((await call(deleted.GET, "GET", f.ben)).body).toEqual({
      groups: [],
    });
    const key = await keyFor(f.ada);
    for (const [handler, method] of [
      [deletedGroup.GET, "GET"],
      [deletedVersion.GET, "GET"],
      [deletedCopy.GET, "GET"],
      [deletedCopy.POST, "POST"],
    ] as const) {
      const body = method === "POST" ? { you: "", name: "" } : undefined;
      const ask = (as: Asker, extra = {}) =>
        call(handler, method, as, { params, body, ...extra });
      expect((await ask(f.ben)).status).toBe(404);
      expect((await ask(null)).status).toBe(401);
      expect((await ask(f.ada, { key })).status).toBe(403);
      expect(
        (await ask(f.ada, { params: { ...params, deletedGroupId: "nope" } }))
          .status,
      ).toBe(404);
    }
    expect((await call(deleted.GET, "GET", f.ada, { key })).status).toBe(403);
  });
});
