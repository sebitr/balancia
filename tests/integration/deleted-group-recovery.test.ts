import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, or } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import {
  attachments,
  deletedGroups,
  groups,
  groupSnapshots,
  guestInvitations,
  participants,
} from "@/lib/db/schema";
import {
  getStorage,
  LocalStorageDriver,
  setStorageDriver,
} from "@/lib/storage";
import { authorizeGroup } from "@/lib/security/authorization";
import { deleteAccount } from "@/modules/auth/service";
import { uploadAttachment } from "@/modules/attachments/service";
import { createExpense } from "@/modules/expenses/service";
import { buildGroupExport } from "@/modules/exports/service";
import { deleteGroup } from "@/modules/groups/service";
import { createMember } from "@/modules/join/service";
import { createSettlement } from "@/modules/settlements/service";
import {
  copyFromDeletedVersion,
  DELETED_GROUP_DAYS,
  listDeletedGroups,
  listDeletedGroupVersions,
  previewCopyFromDeletedVersion,
  pruneDeletedGroups,
  readDeletedGroup,
  readDeletedGroupVersion,
} from "@/modules/snapshots/deleted";
import { takeGroupVersion } from "@/modules/snapshots/service";
import { setGroupSnapshotsEnabled } from "@/modules/snapshots/settings";
import { addDays } from "@/modules/snapshots/tiers";
import {
  addTestParticipant,
  createTestGroup,
  createTestUser,
} from "../helpers/factories";

/**
 * A group its owner deleted, held for thirty days as its earlier versions
 * (`docs/design/group-snapshots.md` §4.9, T1 and T2), end to end against
 * PostgreSQL: what deleting holds and what it does not, who can see it, a new
 * group made from it, the sweep at the end of the thirty days, and the two
 * ways an account closing takes it all with it.
 */

vi.mock("@/lib/jobs/queue", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/jobs/queue")>();
  return { ...original, publish: async () => "job-id" };
});

vi.mock("next-intl/server", () => ({
  getLocale: async () => "en",
  getTranslations: async () =>
    Object.assign((key: string) => key, { has: () => false }),
}));

// The smallest PNG file-type will recognise.
const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6360000002000100" +
    "05fe02fea7d4e2110000000049454e44ae426082",
  "hex",
);

const DAY_MS = 24 * 60 * 60 * 1000;

let storageRoot: string;

beforeAll(async () => {
  storageRoot = await mkdtemp(path.join(tmpdir(), "balancia-deleted-"));
  setStorageDriver(new LocalStorageDriver(storageRoot));
});

afterAll(async () => {
  setStorageDriver(undefined);
  await rm(storageRoot, { recursive: true, force: true });
  await setGroupSnapshotsEnabled(true);
});

/** Three in the morning, UTC, the day after `day`: the take for `day`. */
function nightAfter(day: string): Date {
  return new Date(`${addDays(day, 1)}T03:00:00Z`);
}

/** Every version row of the group, live or held. */
async function allVersionsOf(groupId: string) {
  return getDb()
    .select()
    .from(groupSnapshots)
    .where(
      or(
        eq(groupSnapshots.groupId, groupId),
        eq(groupSnapshots.deletedGroupId, groupId),
      ),
    );
}

async function heldRow(groupId: string) {
  const [row] = await getDb()
    .select()
    .from(deletedGroups)
    .where(eq(deletedGroups.id, groupId));
  return row ?? null;
}

/**
 * Ada owns Ski trip; Ben holds an account and is a member; Dana is a name.
 * Two entries, one with a receipt, and a repayment.
 */
async function seed() {
  const ada = await createTestUser({ name: "Ada" });
  const ben = await createTestUser({ name: "Ben" });
  const group = await createTestGroup(ada, { name: "Ski trip" });
  const adaId = group.ownerParticipantId;
  const benJoin = await createMember({
    groupId: group.groupId,
    userId: ben.userId,
    displayName: "Ben",
  });
  if (benJoin.status === "taken") throw new Error("unexpected");
  const benId = benJoin.participantId;
  const danaId = await addTestParticipant(group.groupId, "Dana");

  const receipt = await uploadAttachment(group.access, {
    name: "chalet.png",
    bytes: PNG,
  });
  await createExpense(group.access, {
    description: "Chalet",
    notes: "",
    category: "",
    amount: "120001",
    currency: "CHF",
    exchangeRate: "",
    expenseDate: "2026-03-01",
    payers: [{ participantId: adaId, amount: "120001" }],
    splitMethod: "equal",
    splitEntries: [
      { participantId: adaId },
      { participantId: benId },
      { participantId: danaId },
    ],
    attachmentIds: [receipt.id],
  });
  await createSettlement(group.access, {
    fromParticipantId: danaId,
    toParticipantId: adaId,
    amount: "10000",
    currency: "CHF",
    exchangeRate: "",
    settledOn: "2026-03-03",
    notes: "",
  });

  return { ada, ben, group, adaId, benId, danaId, receipt };
}

/** One more entry, so the group differs from its newest version. */
async function addFondue(
  access: Awaited<ReturnType<typeof seed>>["group"]["access"],
  payer: string,
) {
  await createExpense(access, {
    description: "Fondue",
    notes: "",
    category: "",
    amount: "8550",
    currency: "EUR",
    exchangeRate: "",
    expenseDate: "2026-03-04",
    payers: [{ participantId: payer, amount: "8550" }],
    splitMethod: "equal",
    splitEntries: [{ participantId: payer }],
  });
}

type Balances = readonly {
  currency: string;
  entries: readonly { displayName: string; amount: string }[];
}[];

function byName(balances: Balances): string[] {
  return balances
    .flatMap((group) =>
      group.entries.map(
        (entry) => `${group.currency} ${entry.displayName} ${entry.amount}`,
      ),
    )
    .sort();
}

describe("an owner deleting a group", () => {
  it("holds its versions for thirty days, with a final one, and deletes its receipts now", async () => {
    const { ada, group, adaId, receipt } = await seed();
    await takeGroupVersion(group.groupId, { now: nightAfter("2026-03-03") });
    // Changed since the night: the final version is what brings this back.
    await addFondue(group.access, adaId);

    const [stored] = await getDb()
      .select({ key: attachments.storageKey })
      .from(attachments)
      .where(eq(attachments.id, receipt.id));
    expect(await getStorage().exists(stored.key)).toBe(true);

    const now = new Date();
    const result = await deleteGroup(group.access, { now });
    expect(result.held).toBe(2);

    // The group is gone, for everybody.
    expect(
      await getDb().select().from(groups).where(eq(groups.id, group.groupId)),
    ).toHaveLength(0);
    // Its receipt file went at once (question 7).
    expect(await getStorage().exists(stored.key)).toBe(false);

    const held = await heldRow(group.groupId);
    expect(held?.deletedByUserId).toBe(ada.userId);
    expect(held?.deleterPlaceId).toBe(adaId);
    expect(held?.name).toBe("Ski trip");
    expect(held?.expiresAt.getTime()).toBe(
      now.getTime() + DELETED_GROUP_DAYS * DAY_MS,
    );

    const versions = await allVersionsOf(group.groupId);
    expect(versions).toHaveLength(2);
    for (const version of versions) {
      expect(version.groupId).toBeNull();
      expect(version.deletedGroupId).toBe(group.groupId);
    }
    // The final one is the group as it was deleted: three entries, today.
    const final = versions.find((version) => version.entryCount === 3);
    expect(final).toBeDefined();
    const kept = JSON.parse(gunzipSync(final!.data).toString("utf8")) as {
      participants: { email: string | null }[];
      expenses: { description: string }[];
    };
    expect(kept.expenses.map((entry) => entry.description).sort()).toEqual([
      "Chalet",
      "Fondue",
    ]);
    expect(kept.participants.every((person) => person.email === null)).toBe(
      true,
    );
  });

  it("takes no final version when nothing changed since the newest", async () => {
    const { group } = await seed();
    await takeGroupVersion(group.groupId, { now: nightAfter("2026-03-03") });
    const result = await deleteGroup(group.access);
    expect(result.held).toBe(1);
    expect(await allVersionsOf(group.groupId)).toHaveLength(1);
  });

  it("holds nothing for a group with no version yet", async () => {
    const { group } = await seed();
    const result = await deleteGroup(group.access);
    expect(result.held).toBe(0);
    expect(await heldRow(group.groupId)).toBeNull();
    expect(await allVersionsOf(group.groupId)).toHaveLength(0);
  });

  it("holds nothing with the administrator's switch off, and the versions go", async () => {
    const { group } = await seed();
    await takeGroupVersion(group.groupId, { now: nightAfter("2026-03-03") });
    await setGroupSnapshotsEnabled(false);
    try {
      const result = await deleteGroup(group.access);
      expect(result.held).toBe(0);
      expect(await heldRow(group.groupId)).toBeNull();
      expect(await allVersionsOf(group.groupId)).toHaveLength(0);
    } finally {
      await setGroupSnapshotsEnabled(true);
    }
  });
});

describe("who sees a deleted group", () => {
  it("is the account that deleted it, and nobody else, members included", async () => {
    const { ada, ben, group } = await seed();
    await takeGroupVersion(group.groupId, { now: nightAfter("2026-03-03") });
    await deleteGroup(group.access);
    const [version] = await allVersionsOf(group.groupId);

    const mine = await listDeletedGroups(ada.userId);
    expect(mine.map((row) => row.id)).toEqual([group.groupId]);
    expect(mine[0]).toMatchObject({
      name: "Ski trip",
      versions: 1,
      daysLeft: DELETED_GROUP_DAYS,
    });
    expect(
      (await listDeletedGroupVersions(ada.userId, group.groupId))?.count,
    ).toBe(1);

    // Ben was in the group, and sees nothing of it now.
    expect(await listDeletedGroups(ben.userId)).toEqual([]);
    expect(await readDeletedGroup(ben.userId, group.groupId)).toBeNull();
    expect(
      await listDeletedGroupVersions(ben.userId, group.groupId),
    ).toBeNull();
    expect(
      await readDeletedGroupVersion(ben.userId, group.groupId, version.id),
    ).toBeNull();
    expect(
      await previewCopyFromDeletedVersion(ben, group.groupId, version.id),
    ).toEqual({ ok: false, code: "gone" });
    expect(
      await copyFromDeletedVersion(ben, group.groupId, version.id, {
        you: "",
        name: "Mine",
      }),
    ).toEqual({ ok: false, code: "gone" });

    // A stranger neither.
    const eve = await createTestUser({ name: "Eve" });
    expect(await listDeletedGroups(eve.userId)).toEqual([]);
  });

  it("answers a live group's version as not there", async () => {
    const { ada, group } = await seed();
    const other = await seed();
    await takeGroupVersion(group.groupId, { now: nightAfter("2026-03-03") });
    await takeGroupVersion(other.group.groupId, {
      now: nightAfter("2026-03-03"),
    });
    await deleteGroup(group.access);
    const [live] = await allVersionsOf(other.group.groupId);
    expect(
      await readDeletedGroupVersion(ada.userId, group.groupId, live.id),
    ).toBeNull();
  });
});

describe("restoring a deleted group as a new group", () => {
  it("gives the version's balances, skips the receipts, asks nobody, and can be done twice", async () => {
    const { ada, ben, group, adaId } = await seed();
    await takeGroupVersion(group.groupId, { now: nightAfter("2026-03-03") });
    await addFondue(group.access, adaId);
    const before = await buildGroupExport(group.access);
    await deleteGroup(group.access);

    const versions = await listDeletedGroupVersions(ada.userId, group.groupId);
    const finalRow = versions?.recent.find(
      (row) => row.kind === "version" && row.entryCount === 3,
    );
    if (finalRow?.kind !== "version") throw new Error("no final version");

    const preview = await previewCopyFromDeletedVersion(
      ada,
      group.groupId,
      finalRow.id,
    );
    if (!preview.ok) throw new Error(`preview refused: ${preview.code}`);
    expect(preview.you?.displayName).toBe("Ada");
    expect(preview.asked).toEqual([]);
    expect(preview.receipts).toEqual({ total: 1, available: 0 });

    const made = await copyFromDeletedVersion(ada, group.groupId, finalRow.id, {
      you: "",
      name: "Ski trip, again",
    });
    if (!made.ok) throw new Error(`copy refused: ${made.code}`);

    // The copy is the group as it was deleted, to the minor unit.
    const copyAccess = await authorizeGroup(ada, made.groupId);
    const copy = await buildGroupExport(copyAccess);
    expect(byName(copy.balances)).toEqual(byName(before.balances));
    expect(copy.expenses).toHaveLength(before.expenses.length);
    expect(copy.settlements).toHaveLength(before.settlements.length);

    // No receipt came back: its file went with the group.
    expect(
      await getDb()
        .select()
        .from(attachments)
        .where(eq(attachments.groupId, made.groupId)),
    ).toHaveLength(0);
    // Nobody was asked; Ben is a name in the copy, with no account.
    expect(
      await getDb()
        .select()
        .from(guestInvitations)
        .where(eq(guestInvitations.groupId, made.groupId)),
    ).toHaveLength(0);
    const places = await getDb()
      .select({ name: participants.displayName, userId: participants.userId })
      .from(participants)
      .where(eq(participants.groupId, made.groupId));
    expect(places.find((place) => place.name === "Ada")?.userId).toBe(
      ada.userId,
    );
    expect(places.find((place) => place.name === "Ben")?.userId).toBeNull();
    await expect(authorizeGroup(ben, made.groupId)).rejects.toThrow();

    // The holding stays, so a second copy can be made.
    expect(await heldRow(group.groupId)).not.toBeNull();
    const again = await copyFromDeletedVersion(
      ada,
      group.groupId,
      finalRow.id,
      { you: "", name: "Ski trip, once more" },
    );
    expect(again.ok).toBe(true);
  });
});

describe("after thirty days", () => {
  it("is not shown once its day is past, and the sweep removes it and its versions", async () => {
    const { ada, group } = await seed();
    await takeGroupVersion(group.groupId, { now: nightAfter("2026-03-03") });
    const now = new Date();
    await deleteGroup(group.access, { now });
    const [version] = await allVersionsOf(group.groupId);

    const dayBefore = new Date(
      now.getTime() + (DELETED_GROUP_DAYS - 1) * DAY_MS,
    );
    expect(await pruneDeletedGroups(dayBefore)).toBe(0);
    expect(
      (await listDeletedGroups(ada.userId, { now: dayBefore }))[0]?.daysLeft,
    ).toBe(1);

    const past = new Date(now.getTime() + (DELETED_GROUP_DAYS + 1) * DAY_MS);
    // Not offered even before the sweep has run.
    expect(await listDeletedGroups(ada.userId, { now: past })).toEqual([]);
    expect(
      await copyFromDeletedVersion(
        ada,
        group.groupId,
        version.id,
        { you: "", name: "Late" },
        { now: past },
      ),
    ).toEqual({ ok: false, code: "gone" });

    expect(await pruneDeletedGroups(past)).toBeGreaterThanOrEqual(1);
    expect(await heldRow(group.groupId)).toBeNull();
    expect(await allVersionsOf(group.groupId)).toHaveLength(0);
    // Idempotent: nothing of this group is left for a second run.
    await pruneDeletedGroups(past);
    expect(await allVersionsOf(group.groupId)).toHaveLength(0);
  });
});

describe("an account closing", () => {
  it("takes a group that goes with it, versions and all, without holding it", async () => {
    const ada = await createTestUser({ name: "Ada" });
    const group = await createTestGroup(ada, { name: "Solo" });
    await addTestParticipant(group.groupId, "Dana");
    await takeGroupVersion(group.groupId, { now: nightAfter("2026-03-03") });
    expect(await allVersionsOf(group.groupId)).toHaveLength(1);

    await deleteAccount(ada.userId);
    expect(
      await getDb().select().from(groups).where(eq(groups.id, group.groupId)),
    ).toHaveLength(0);
    expect(await heldRow(group.groupId)).toBeNull();
    expect(await allVersionsOf(group.groupId)).toHaveLength(0);
  });

  it("takes the deleted groups it holds, and their versions", async () => {
    const { ada, group } = await seed();
    await takeGroupVersion(group.groupId, { now: nightAfter("2026-03-03") });
    await deleteGroup(group.access);
    expect(await heldRow(group.groupId)).not.toBeNull();

    await deleteAccount(ada.userId);
    expect(await heldRow(group.groupId)).toBeNull();
    expect(await allVersionsOf(group.groupId)).toHaveLength(0);
  });
});
