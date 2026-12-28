import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import {
  activityEvents,
  groupSnapshots,
  guestInvitations,
  notifications,
  participants,
} from "@/lib/db/schema";
import { LocalStorageDriver, setStorageDriver } from "@/lib/storage";
import {
  AuthorizationError,
  authorizeGroup,
  type UserActor,
} from "@/lib/security/authorization";
import { createExpense } from "@/modules/expenses/service";
import {
  assembleGroupExport,
  buildGroupExport,
} from "@/modules/exports/service";
import { deleteGroup } from "@/modules/groups/service";
import { createMember } from "@/modules/join/service";
import {
  acceptSeatRequest,
  declineSeatRequest,
  listSeatRequests,
} from "@/modules/join/requests";
import { createSettlement } from "@/modules/settlements/service";
import {
  copyFromVersion,
  describeCopyOrigin,
  previewCopyFromVersion,
} from "@/modules/snapshots/copy";
import {
  listEarlierVersions,
  readEarlierVersion,
  sweepGroupVersions,
  takeGroupVersion,
} from "@/modules/snapshots/service";
import { setGroupSnapshotsEnabled } from "@/modules/snapshots/settings";
import { addDays } from "@/modules/snapshots/tiers";
import {
  addTestParticipant,
  createTestGroup,
  createTestUser,
} from "../helpers/factories";

/**
 * Earlier versions of a group, end to end against PostgreSQL: the nightly
 * take, the tiers over a simulated year and more, and a copy made from one
 * of them — with the requests it sends and the line it leaves behind.
 *
 * Time is passed in, never waited for: every take is given the night it is
 * meant to be, so a year of nights runs in seconds.
 */

const published = vi.hoisted(() => ({ jobs: [] as unknown[] }));

vi.mock("@/lib/jobs/queue", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/jobs/queue")>();
  return {
    ...original,
    publish: async (queue: string, data: unknown) => {
      published.jobs.push({ queue, data });
      return "job-id";
    },
  };
});

vi.mock("next-intl/server", () => ({
  getLocale: async () => "en",
  getTranslations: async () =>
    Object.assign((key: string) => key, { has: () => false }),
}));

let storageRoot: string;

beforeAll(async () => {
  storageRoot = await mkdtemp(path.join(tmpdir(), "balancia-versions-"));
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

async function versionsOf(groupId: string) {
  return getDb()
    .select()
    .from(groupSnapshots)
    .where(eq(groupSnapshots.groupId, groupId));
}

/** Who the list says last changed something, one per version. */
function lastChangedByOf(
  listed: Awaited<ReturnType<typeof listEarlierVersions>>,
) {
  return [...listed.recent, ...listed.monthly].flatMap((row) =>
    row.kind === "version" ? [row.lastChangedBy] : [],
  );
}

/**
 * Ada owns Ski trip; Ben and Cleo hold accounts and are members; Dana is a
 * name only. Entries in two currencies and a repayment.
 */
async function seed() {
  const ada = await createTestUser({ name: "Ada" });
  const ben = await createTestUser({ name: "Ben" });
  const cleo = await createTestUser({ name: "Cleo" });
  const group = await createTestGroup(ada, { name: "Ski trip" });
  const adaId = group.ownerParticipantId;
  const benJoin = await createMember({
    groupId: group.groupId,
    userId: ben.userId,
    displayName: "Ben",
  });
  const cleoJoin = await createMember({
    groupId: group.groupId,
    userId: cleo.userId,
    displayName: "Cleo",
  });
  if (benJoin.status === "taken" || cleoJoin.status === "taken") {
    throw new Error("unexpected");
  }
  const benId = benJoin.participantId;
  const cleoId = cleoJoin.participantId;
  const danaId = await addTestParticipant(group.groupId, "Dana");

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
      { participantId: cleoId },
      { participantId: danaId },
    ],
  });
  await createExpense(group.access, {
    description: "Fondue",
    notes: "",
    category: "",
    amount: "8550",
    currency: "EUR",
    exchangeRate: "",
    expenseDate: "2026-03-02",
    payers: [{ participantId: benId, amount: "8550" }],
    splitMethod: "equal",
    splitEntries: [{ participantId: adaId }, { participantId: benId }],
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

  return { ada, ben, cleo, group, adaId, benId, cleoId, danaId };
}

describe("taking a version", () => {
  it("writes one for a group that changed, and nothing when it has not", async () => {
    const { group } = await seed();
    const first = await takeGroupVersion(group.groupId, {
      now: nightAfter("2026-03-03"),
    });
    expect(first.status).toBe("written");
    expect(await versionsOf(group.groupId)).toHaveLength(1);

    // The next night, and a week on (when it looks again whatever the
    // activity says): the same content, so no second row.
    const quiet = await takeGroupVersion(group.groupId, {
      now: nightAfter("2026-03-04"),
    });
    expect(["unchanged", "skipped"]).toContain(quiet.status);
    const weekOn = await takeGroupVersion(group.groupId, {
      now: nightAfter("2026-03-12"),
    });
    expect(weekOn.status).toBe("unchanged");
    expect(await versionsOf(group.groupId)).toHaveLength(1);

    await createExpense(group.access, {
      description: "Lift passes",
      notes: "",
      category: "",
      amount: "30000",
      currency: "CHF",
      exchangeRate: "",
      expenseDate: "2026-03-13",
      payers: [{ participantId: group.ownerParticipantId, amount: "30000" }],
      splitMethod: "equal",
      splitEntries: [{ participantId: group.ownerParticipantId }],
    });
    const changed = await takeGroupVersion(group.groupId, {
      now: new Date(Date.now() + 60_000),
    });
    expect(changed.status).toBe("written");
    expect(await versionsOf(group.groupId)).toHaveLength(2);
  });

  it("keeps no e-mail address, and the export it keeps is the group's", async () => {
    const { group } = await seed();
    await takeGroupVersion(group.groupId, { now: nightAfter("2026-03-03") });
    const [row] = await versionsOf(group.groupId);
    const json = gunzipSync(row.data).toString("utf8");
    expect(json).not.toMatch(/@example\.test/);
    const kept = JSON.parse(json) as {
      participants: { email: string | null }[];
      expenses: unknown[];
    };
    expect(kept.participants.every((p) => p.email === null)).toBe(true);
    expect(kept.expenses).toHaveLength(2);
    expect(row.entryCount).toBe(3);
    expect(row.coversDay).toBe("2026-03-03");
    expect(row.byteSize).toBe(row.data.length);
  });

  it("keeps nothing new with the switch off, and leaves what it had", async () => {
    const { group } = await seed();
    await takeGroupVersion(group.groupId, { now: nightAfter("2026-03-03") });
    await setGroupSnapshotsEnabled(false);
    try {
      await createExpense(group.access, {
        description: "Taxi",
        notes: "",
        category: "",
        amount: "4000",
        currency: "CHF",
        exchangeRate: "",
        expenseDate: "2026-03-04",
        payers: [{ participantId: group.ownerParticipantId, amount: "4000" }],
        splitMethod: "equal",
        splitEntries: [{ participantId: group.ownerParticipantId }],
      });
      const off = await takeGroupVersion(group.groupId, {
        now: new Date(Date.now() + 60_000),
      });
      expect(off.status).not.toBe("written");
      expect(await versionsOf(group.groupId)).toHaveLength(1);
      const listed = await listEarlierVersions(group.access);
      expect(listed.keeping).toBe(false);
      expect(listed.count).toBe(1);
    } finally {
      await setGroupSnapshotsEnabled(true);
    }
  });

  it("queues the groups whose clock reads three in the morning", async () => {
    const ada = await createTestUser({ name: "Ada" });
    const zurich = await createTestGroup(ada, { timezone: "Europe/Zurich" });
    const tokyo = await createTestGroup(ada, { timezone: "Asia/Tokyo" });
    published.jobs.length = 0;
    // 02:15 UTC in winter is 03:15 in Zurich and 11:15 in Tokyo.
    await sweepGroupVersions({ now: new Date("2026-01-15T02:15:00Z") });
    const queued = published.jobs.map(
      (job) => (job as { data: { groupId: string } }).data.groupId,
    );
    expect(queued).toContain(zurich.groupId);
    expect(queued).not.toContain(tokyo.groupId);
  });
});

describe("the tiers, over 400 nights", () => {
  it("settles at a version a day for 30 days and one a month for 12", async () => {
    const { group } = await seed();
    const db = getDb();
    // A version a day for 400 days, as if the group changed every day: the
    // rows are written directly, and the take's own prune is what is tested.
    const start = "2025-02-01";
    await takeGroupVersion(group.groupId, { now: nightAfter("2026-03-03") });
    const [template] = await versionsOf(group.groupId);
    await db
      .delete(groupSnapshots)
      .where(eq(groupSnapshots.groupId, group.groupId));
    for (let night = 0; night < 400; night += 1) {
      const day = addDays(start, night);
      await db.insert(groupSnapshots).values({
        groupId: group.groupId,
        takenAt: nightAfter(day),
        coversDay: day,
        contentHash: `hash-${day}`,
        byteSize: template.byteSize,
        formatVersion: template.formatVersion,
        entryCount: template.entryCount,
        data: template.data,
      });
    }
    const lastDay = addDays(start, 399);
    // The last night's take finds the same content and prunes.
    await takeGroupVersion(group.groupId, { now: nightAfter(lastDay) });
    const kept = (await versionsOf(group.groupId))
      .map((row) => row.coversDay)
      .sort();
    const today = addDays(lastDay, 1);
    const windowStart = addDays(today, -29);
    const daily = kept.filter((day) => day >= windowStart);
    const monthly = kept.filter((day) => day < windowStart);
    expect(daily).toHaveLength(29);
    expect(monthly.length).toBeLessThanOrEqual(12);
    for (const day of monthly) expect(addDays(day, 1).slice(8)).toBe("01");
  });
});

describe("who may see and copy a version", () => {
  it("lets a member look but not copy, and a stranger do neither", async () => {
    const { ben, group } = await seed();
    await takeGroupVersion(group.groupId, { now: nightAfter("2026-03-03") });
    const [row] = await versionsOf(group.groupId);

    const benAccess = await authorizeGroup(ben, group.groupId);
    const listed = await listEarlierVersions(benAccess);
    expect(listed.count).toBe(1);
    expect(await readEarlierVersion(benAccess, row.id)).not.toBeNull();
    await expect(
      copyFromVersion(benAccess, row.id, { you: "", name: "Mine" }),
    ).rejects.toBeInstanceOf(AuthorizationError);
    await expect(
      previewCopyFromVersion(benAccess, row.id),
    ).rejects.toBeInstanceOf(AuthorizationError);

    const stranger: UserActor = await createTestUser({ name: "Eve" });
    await expect(authorizeGroup(stranger, group.groupId)).rejects.toThrow();
  });

  it("names who last changed this group, never somebody from another", async () => {
    const { ada, group } = await seed();
    // Later than everything in Ada's group, and nothing to do with it.
    const max = await createTestUser({ name: "Max" });
    const theirs = await createTestGroup(max, { name: "Somebody else's" });
    await createExpense(theirs.access, {
      description: "Theirs",
      notes: "",
      category: "",
      amount: "1000",
      currency: "CHF",
      exchangeRate: "",
      expenseDate: "2026-03-04",
      payers: [{ participantId: theirs.ownerParticipantId, amount: "1000" }],
      splitMethod: "equal",
      splitEntries: [{ participantId: theirs.ownerParticipantId }],
    });

    await takeGroupVersion(group.groupId, {
      now: new Date(Date.now() + 60_000),
    });
    const listed = await listEarlierVersions(
      await authorizeGroup(ada, group.groupId),
    );
    expect(lastChangedByOf(listed)).toEqual([{ name: "Ada", isReader: true }]);
  });

  it("calls them by their name in the group, not the one on their account", async () => {
    const ada = await createTestUser({ name: "Ada" });
    const benjamin = await createTestUser({ name: "Benjamin Carter" });
    const group = await createTestGroup(ada, { name: "Flat" });
    const joined = await createMember({
      groupId: group.groupId,
      userId: benjamin.userId,
      displayName: "Ben",
    });
    if (joined.status === "taken") throw new Error("unexpected");
    await createExpense(await authorizeGroup(benjamin, group.groupId), {
      description: "Lamp",
      notes: "",
      category: "",
      amount: "1000",
      currency: "CHF",
      exchangeRate: "",
      expenseDate: "2026-03-04",
      payers: [{ participantId: group.ownerParticipantId, amount: "1000" }],
      splitMethod: "equal",
      splitEntries: [{ participantId: group.ownerParticipantId }],
    });

    await takeGroupVersion(group.groupId, {
      now: new Date(Date.now() + 60_000),
    });
    const listed = await listEarlierVersions(group.access);
    expect(lastChangedByOf(listed)).toEqual([{ name: "Ben", isReader: false }]);
  });

  it("answers a version of another group as one that is not there", async () => {
    const { group } = await seed();
    const other = await seed();
    await takeGroupVersion(other.group.groupId, {
      now: nightAfter("2026-03-03"),
    });
    const [theirs] = await versionsOf(other.group.groupId);
    expect(await readEarlierVersion(group.access, theirs.id)).toBeNull();
    expect(
      await copyFromVersion(group.access, theirs.id, { you: "", name: "X" }),
    ).toEqual({ ok: false, code: "gone" });
  });

  it("leaves no version under the group once it is deleted", async () => {
    // Held for the owner who deleted it instead, for thirty days:
    // `deleted-group-recovery.test.ts` covers what is held and for whom.
    const { group } = await seed();
    await takeGroupVersion(group.groupId, { now: nightAfter("2026-03-03") });
    expect(await versionsOf(group.groupId)).toHaveLength(1);
    await deleteGroup(group.access);
    expect(await versionsOf(group.groupId)).toHaveLength(0);
  });
});

describe("a copy made from a version", () => {
  it("has the version's balances, asks the members still in it, and leaves one line", async () => {
    const { ada, ben, cleo, group, benId, cleoId } = await seed();
    await takeGroupVersion(group.groupId, { now: nightAfter("2026-03-03") });
    const [row] = await versionsOf(group.groupId);

    // Cleo leaves before the copy is made: her place is not asked.
    await getDb()
      .update(participants)
      .set({ removedAt: new Date() })
      .where(eq(participants.id, cleoId));
    const access = await authorizeGroup(ada, group.groupId);
    const originalBefore = await buildGroupExport(access);

    const preview = await previewCopyFromVersion(access, row.id);
    if (!preview.ok) throw new Error(`preview refused: ${preview.code}`);
    expect(preview.you?.displayName).toBe("Ada");
    expect(preview.asked.map((place) => place.id)).toEqual([benId]);

    const made = await copyFromVersion(access, row.id, {
      you: "",
      name: "Ski trip (3 Mar)",
    });
    if (!made.ok) throw new Error(`copy refused: ${made.code}`);
    expect(made.asked).toBe(1);

    // The copy's balances are the version's, to the minor unit.
    const kept = JSON.parse(gunzipSync(row.data).toString("utf8")) as {
      balances: {
        currency: string;
        entries: { displayName: string; amount: string }[];
      }[];
    };
    const copyAccess = await authorizeGroup(ada, made.groupId);
    const copy = await buildGroupExport(copyAccess);
    const byName = (
      balances: readonly {
        currency: string;
        entries: readonly { displayName: string; amount: string }[];
      }[],
    ) =>
      balances
        .flatMap((group) =>
          group.entries.map(
            (entry) => `${group.currency} ${entry.displayName} ${entry.amount}`,
          ),
        )
        .sort();
    expect(byName(copy.balances)).toEqual(byName(kept.balances));

    // The original: the same, apart from one line in its activity.
    const originalAfter = await assembleGroupExport(access, {});
    expect({ ...originalAfter, balancia: null }).toEqual({
      ...originalBefore,
      balancia: null,
    });
    const lines = await getDb()
      .select()
      .from(activityEvents)
      .where(
        and(
          eq(activityEvents.groupId, group.groupId),
          eq(activityEvents.action, "group.copied"),
        ),
      );
    expect(lines).toHaveLength(1);
    expect(lines[0].entityId).toBe(made.groupId);
    expect(lines[0].metadata).toEqual({ asOf: "2026-03-03" });

    // Ben, and only Ben, is asked — by a request that names the copy.
    const benRequests = await listSeatRequests(ben.userId);
    const request = benRequests.find((r) => r.groupName === "Ski trip (3 Mar)");
    expect(request?.copyOf).toEqual({ name: "Ski trip", asOf: "2026-03-03" });
    expect(
      (await listSeatRequests(cleo.userId)).some(
        (r) => r.groupName === "Ski trip (3 Mar)",
      ),
    ).toBe(false);
    const invitations = await getDb()
      .select()
      .from(guestInvitations)
      .where(eq(guestInvitations.groupId, made.groupId));
    expect(invitations.map((i) => i.invitedUserId)).toEqual([ben.userId]);

    // The banner over the copy says so.
    expect(await describeCopyOrigin(made.groupId)).toEqual({
      name: "Ski trip",
      asOf: "2026-03-03",
      asked: 1,
    });

    // Accept links Ben to his place in the copy.
    await acceptSeatRequest({
      invitationId: request!.id,
      userId: ben.userId,
    });
    const [benInCopy] = await getDb()
      .select({ userId: participants.userId, name: participants.displayName })
      .from(participants)
      .where(
        and(
          eq(participants.groupId, made.groupId),
          eq(participants.userId, ben.userId),
        ),
      );
    expect(benInCopy?.name).toBe("Ben");
    expect((await describeCopyOrigin(made.groupId))?.asked).toBe(0);
  });

  it("leaves the name for Not me, and tells the one who made the copy", async () => {
    const { ada, ben, group } = await seed();
    await takeGroupVersion(group.groupId, { now: nightAfter("2026-03-03") });
    const [row] = await versionsOf(group.groupId);
    const made = await copyFromVersion(group.access, row.id, {
      you: "",
      name: "Copy",
    });
    if (!made.ok) throw new Error("copy refused");
    const [request] = (await listSeatRequests(ben.userId)).filter(
      (r) => r.groupName === "Copy",
    );
    await declineSeatRequest({
      invitationId: request.id,
      userId: ben.userId,
    });
    const places = await getDb()
      .select({ name: participants.displayName, userId: participants.userId })
      .from(participants)
      .where(eq(participants.groupId, made.groupId));
    expect(places.find((p) => p.name === "Ben")?.userId).toBeNull();
    const told = await getDb()
      .select({ type: notifications.type })
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, ada.userId),
          eq(notifications.groupId, made.groupId),
        ),
      );
    expect(told.map((n) => n.type)).toContain("invitation.declined");
  });
});
