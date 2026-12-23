import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { asc, eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import {
  activityEvents,
  attachments,
  groupJoinLinks,
  groupMembers,
  guestInvitations,
  participants,
  recurringExpenses,
  settlements,
  users,
} from "@/lib/db/schema";
import { redeemInvitation } from "@/lib/security/guest-session";
import { todayInZone } from "@/lib/timezones";
import { confirmMerge, startMergeFromDevice } from "@/modules/groups/merge";
import { findSeatsByAddress } from "@/modules/guests/found-by-address";
import { createMember } from "@/modules/join/service";
import {
  getStorage,
  LocalStorageDriver,
  setStorageDriver,
} from "@/lib/storage";
import { authorizeGroup, type UserActor } from "@/lib/security/authorization";
import { uploadAttachment } from "@/modules/attachments/service";
import { createExpense } from "@/modules/expenses/service";
import { buildGroupExport, type GroupExport } from "@/modules/exports/service";
import {
  createInvitation,
  deleteGroup,
  removeParticipant,
} from "@/modules/groups/service";
import {
  createRecurringExpense,
  generateDueOccurrences,
} from "@/modules/recurring/service";
import { createSettlement } from "@/modules/settlements/service";
import {
  previewGroupCopy,
  restoreGroupAsCopy,
} from "@/modules/snapshots/restore";
import {
  addTestParticipant,
  createTestGroup,
  createTestUser,
  isoToday,
} from "../helpers/factories";

/**
 * A group, exported, made into a new group, and exported again.
 *
 * The promise a restore makes is that the copy is the group: every amount,
 * every split, every person's balance in every currency, the same. The test
 * that holds it to that compares the two exports field by field, with the ids
 * replaced by what they name — and the only differences it allows are the
 * ones a copy has by design: new ids, its own name, its recurring expenses
 * paused.
 *
 * The other half is the receipts, because a restore is posted by a browser
 * and a browser can say anything. A file that lists another group's receipts
 * must get nothing out of this server.
 */

/*
 * The route is called directly at the end, with no request around it, so the
 * cookie session and the translation lookup are stood in for. Nothing else in
 * this file reaches either.
 */
const cookieActor = vi.hoisted(() => ({ value: null as UserActor | null }));

vi.mock("@/lib/security/actor", () => ({
  getCurrentUser: async () => cookieActor.value,
  getCurrentActor: async () => cookieActor.value,
  getClientIp: async () => "203.0.113.30",
}));

vi.mock("next-intl/server", () => ({
  getLocale: async () => "en",
  getTranslations: async () =>
    Object.assign((key: string) => key, { has: () => false }),
}));

const restoreRoute = await import("@/app/api/backup/restore/route");

// The smallest PNG file-type will recognise.
const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6360000002000100" +
    "05fe02fea7d4e2110000000049454e44ae426082",
  "hex",
);

let storageRoot: string;

beforeAll(async () => {
  storageRoot = await mkdtemp(path.join(tmpdir(), "balancia-restore-"));
  setStorageDriver(new LocalStorageDriver(storageRoot));
});

afterAll(async () => {
  setStorageDriver(undefined);
  await rm(storageRoot, { recursive: true, force: true });
});

/** Every file in the storage volume, so a test can see what was written. */
async function storedFiles(): Promise<string[]> {
  const entries = await readdir(storageRoot, { recursive: true });
  return entries.map(String).filter((name) => /[0-9a-f]{48}$/.test(name));
}

async function seed(currencyMode: "separate" | "converted") {
  const ada = await createTestUser({ name: "Ada" });
  const group = await createTestGroup(ada, {
    name: "Ski trip",
    currencyMode,
    baseCurrency: currencyMode === "converted" ? "CHF" : null,
    timezone: "Europe/Zurich",
  });
  const ada0 = group.ownerParticipantId;
  const ben = await addTestParticipant(group.groupId, "Ben");
  const chloe = await addTestParticipant(group.groupId, "Chloé");
  const dana = await addTestParticipant(group.groupId, "Dana");

  // Income: money that came in on the group's behalf.
  await createExpense(group.access, {
    direction: "in",
    description: "Deposit back",
    notes: "",
    category: "",
    amount: "30001",
    currency: "CHF",
    exchangeRate: "",
    expenseDate: isoToday(-9),
    payers: [{ participantId: ada0, amount: "30001" }],
    splitMethod: "equal",
    splitEntries: [
      { participantId: ada0 },
      { participantId: ben },
      { participantId: chloe },
    ],
  });

  // Two payers, an exact split.
  await createExpense(group.access, {
    description: "Chalet",
    notes: "Three nights",
    category: "accommodation",
    amount: "100001",
    currency: "CHF",
    exchangeRate: "",
    expenseDate: isoToday(-8),
    payers: [
      { participantId: ada0, amount: "60000" },
      { participantId: ben, amount: "40001" },
    ],
    splitMethod: "exact",
    splitEntries: [
      { participantId: ada0, value: "33334" },
      { participantId: ben, value: "33334" },
      { participantId: chloe, value: "33333" },
    ],
  });

  // A shares split, in a foreign currency, converted where the group
  // converts, with a receipt on it.
  const receipt = await uploadAttachment(group.access, {
    name: "passes.png",
    bytes: PNG,
  });
  await createExpense(group.access, {
    description: "Ski passes",
    notes: "",
    category: "",
    amount: "45007",
    currency: "EUR",
    exchangeRate: currencyMode === "converted" ? "0.9412" : "",
    expenseDate: isoToday(-7),
    payers: [{ participantId: chloe, amount: "45007" }],
    splitMethod: "shares",
    splitEntries: [
      { participantId: ada0, value: "2" },
      { participantId: ben, value: "1" },
      { participantId: chloe, value: "1" },
    ],
    attachmentIds: [receipt.id],
  });

  await createSettlement(group.access, {
    fromParticipantId: ben,
    toParticipantId: ada0,
    amount: "10000",
    currency: "CHF",
    exchangeRate: "",
    settledOn: isoToday(-3),
    notes: "Part of it",
  });

  // A series that has already run, so the copy has occurrences to carry.
  await createRecurringExpense(group.access, {
    description: "Locker",
    notes: "",
    category: "",
    subcategory: "",
    amount: "2500",
    currency: "CHF",
    exchangeRate: "",
    payers: [{ participantId: ben, amount: "2500" }],
    splitMethod: "percentage",
    splitEntries: [
      { participantId: ada0, value: "50" },
      { participantId: ben, value: "50" },
    ],
    frequency: "weekly",
    interval: 1,
    weekday: 1,
    startDate: isoToday(-20),
    endDate: "",
  });
  await generateDueOccurrences({ groupId: group.groupId });

  // Somebody who left, and stays a name the history can point at.
  await removeParticipant(group.access, dana);

  return { ada, group, receiptId: receipt.id };
}

/**
 * The export with every id replaced by what it names, and the three things a
 * copy changes by design set aside.
 */
/**
 * The export with places not in it left out of its balances.
 *
 * A place folded into another by a merge is not exported — its history is the
 * kept place's — but the balance service still reads it, at zero, because
 * every row that named it names the kept place now. A copy has no such place,
 * so it has no such row. Only a zero is ever set aside here.
 */
function withoutFoldedPlaces(data: GroupExport): GroupExport {
  const listed = new Set(data.participants.map((person) => person.id));
  return {
    ...data,
    balances: data.balances.map((entry) => ({
      ...entry,
      entries: entry.entries.filter((balance) => {
        if (listed.has(balance.participantId)) return true;
        expect(balance.amount).toBe("0");
        return false;
      }),
    })),
  };
}

function comparable(exported: GroupExport) {
  const data = withoutFoldedPlaces(exported);
  const label = new Map<string, string>();
  for (const person of data.participants) {
    label.set(person.id, `person:${person.displayName}`);
  }
  for (const entry of data.expenses) {
    label.set(entry.id, `expense:${entry.description}`);
    for (const receipt of entry.attachments ?? []) {
      label.set(receipt.id, `receipt:${receipt.fileName}`);
    }
  }
  for (const entry of data.settlements) {
    label.set(entry.id, `repayment:${entry.settledOn}:${entry.amount}`);
  }
  for (const entry of data.recurringExpenses) {
    label.set(entry.id, `recurring:${entry.description}`);
  }

  const relabel = (value: unknown): unknown => {
    if (typeof value === "string") return label.get(value) ?? value;
    if (Array.isArray(value)) return value.map(relabel);
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value).map(([key, inner]) => [key, relabel(inner)]),
      );
    }
    return value;
  };

  // Set aside: the envelope (when it was written), the group's id and name,
  // and whether each series is running.
  const copy = structuredClone(data) as unknown as Record<string, unknown> & {
    group: Record<string, unknown>;
    recurringExpenses: Record<string, unknown>[];
  };
  delete copy.balancia;
  delete copy.group.id;
  delete copy.group.name;
  // Who has an account, and so who is a member: only the restorer in a copy,
  // by design. The tests that care say so on their own.
  for (const person of copy.participants as Record<string, unknown>[]) {
    delete person.role;
    delete person.hasAccount;
  }
  for (const entry of copy.recurringExpenses) delete entry.paused;
  const relabelled = relabel(copy) as Record<string, unknown> & {
    expenses: {
      payers: { participantId: string }[];
      shares: { participantId: string }[];
    }[];
  };
  // Payers and shares are read with no ORDER BY: their order is not data.
  const byPlace = (
    a: { participantId: string },
    b: { participantId: string },
  ) => a.participantId.localeCompare(b.participantId);
  for (const entry of relabelled.expenses) {
    entry.payers.sort(byPlace);
    entry.shares.sort(byPlace);
  }
  return relabelled;
}

/** Every place's balance in every currency, by name. */
function balancesOf(
  exported: GroupExport,
): Record<string, Record<string, string>> {
  return Object.fromEntries(
    withoutFoldedPlaces(exported).balances.map((entry) => [
      entry.currency,
      Object.fromEntries(
        entry.entries.map((balance) => [balance.displayName, balance.amount]),
      ),
    ]),
  );
}

async function restored(actor: UserActor, groupId: string) {
  return buildGroupExport(await authorizeGroup(actor, groupId));
}

describe.each(["separate", "converted"] as const)(
  "restoring a %s group as a copy",
  (currencyMode) => {
    it("makes a group whose export is the original's, ids and name aside", async () => {
      const { ada, group } = await seed(currencyMode);
      const before = await buildGroupExport(group.access);

      // What the browser posts is JSON: through a string and back, as there.
      const result = await restoreGroupAsCopy(
        ada,
        JSON.parse(JSON.stringify(before)),
        {
          restorerParticipantId: group.ownerParticipantId,
          name: "Ski trip (copy)",
        },
      );
      expect(result).toMatchObject({
        ok: true,
        receipts: { copied: 1, skipped: 0 },
        recurringPaused: 1,
        recurringSkipped: 0,
      });
      if (!result.ok) return;

      const after = await restored(ada, result.groupId);

      expect(after.group.id).not.toBe(before.group.id);
      expect(after.group.name).toBe("Ski trip (copy)");
      expect(comparable(after)).toEqual(comparable(before));

      // Said again on its own, because it is the one that matters.
      expect(balancesOf(after)).toEqual(balancesOf(before));
      expect(after.balances.length).toBeGreaterThan(0);

      // The series is there, and paused, so the rent is not charged twice.
      expect(before.recurringExpenses[0]?.paused).toBe(false);
      expect(after.recurringExpenses[0]?.paused).toBe(true);
      expect(after.recurringExpenses[0]?.generatedCount).toBe(
        before.recurringExpenses[0]?.generatedCount,
      );
      expect(after.recurringExpenses[0]?.generatedCount).toBeGreaterThan(0);

      // No id of the original survives anywhere in the copy.
      const originalIds = [
        before.group.id,
        ...before.participants.map((person) => person.id),
        ...before.expenses.map((entry) => entry.id),
        ...before.settlements.map((entry) => entry.id),
        ...before.recurringExpenses.map((entry) => entry.id),
      ];
      const copyText = JSON.stringify(after);
      for (const id of originalIds) expect(copyText).not.toContain(id);
    });

    it("links only the restorer, and brings back no link and no history", async () => {
      const { ada, group } = await seed(currencyMode);
      const before = await buildGroupExport(group.access);
      const result = await restoreGroupAsCopy(ada, before, {
        restorerParticipantId: group.ownerParticipantId,
      });
      if (!result.ok) throw new Error(result.code);

      const db = getDb();
      const people = await db
        .select({
          displayName: participants.displayName,
          userId: participants.userId,
          removedAt: participants.removedAt,
        })
        .from(participants)
        .where(eq(participants.groupId, result.groupId))
        .orderBy(asc(participants.createdAt));
      expect(people.map((person) => person.displayName)).toEqual([
        "Ada",
        "Ben",
        "Chloé",
        "Dana",
      ]);
      expect(people.filter((person) => person.userId !== null)).toEqual([
        { displayName: "Ada", userId: ada.userId, removedAt: null },
      ]);
      expect(
        people.find((person) => person.displayName === "Dana")?.removedAt,
      ).not.toBeNull();

      const members = await db
        .select({ userId: groupMembers.userId, role: groupMembers.role })
        .from(groupMembers)
        .where(eq(groupMembers.groupId, result.groupId));
      expect(members).toEqual([{ userId: ada.userId, role: "owner" }]);

      expect(
        await db
          .select()
          .from(groupJoinLinks)
          .where(eq(groupJoinLinks.groupId, result.groupId)),
      ).toEqual([]);
      expect(
        await db
          .select()
          .from(guestInvitations)
          .where(eq(guestInvitations.groupId, result.groupId)),
      ).toEqual([]);

      const events = await db
        .select({
          action: activityEvents.action,
          metadata: activityEvents.metadata,
        })
        .from(activityEvents)
        .where(eq(activityEvents.groupId, result.groupId));
      expect(events).toEqual([
        {
          action: "group.created",
          metadata: expect.objectContaining({
            name: "Ski trip",
            restoredFrom: {
              name: "Ski trip",
              // The group's own day, not UTC's: for the last hour or two of
              // a UTC day it is already tomorrow in Zurich.
              asOf: todayInZone(
                "Europe/Zurich",
                new Date(before.balancia.exportedAt),
              ),
            },
          }),
        },
      ]);

      const [series] = await db
        .select({ pausedAt: recurringExpenses.pausedAt })
        .from(recurringExpenses)
        .where(eq(recurringExpenses.groupId, result.groupId));
      expect(series?.pausedAt).not.toBeNull();
    });
  },
);

describe("receipts in a copy", () => {
  it("are copied to new files, not shared with the original", async () => {
    const { ada, group, receiptId } = await seed("separate");
    const before = await buildGroupExport(group.access);
    const result = await restoreGroupAsCopy(ada, before, {
      restorerParticipantId: group.ownerParticipantId,
    });
    if (!result.ok) throw new Error(result.code);

    const db = getDb();
    const [original] = await db
      .select({ storageKey: attachments.storageKey })
      .from(attachments)
      .where(eq(attachments.id, receiptId));
    const copies = await db
      .select({
        id: attachments.id,
        storageKey: attachments.storageKey,
        fileName: attachments.fileName,
        expenseId: attachments.expenseId,
      })
      .from(attachments)
      .where(eq(attachments.groupId, result.groupId));

    expect(copies).toHaveLength(1);
    const [copy] = copies;
    expect(copy?.id).not.toBe(receiptId);
    expect(copy?.fileName).toBe("passes.png");
    expect(copy?.storageKey).not.toBe(original?.storageKey);
    expect(copy?.storageKey.startsWith(`receipts/${result.groupId}/`)).toBe(
      true,
    );
    expect(await getStorage().get(copy?.storageKey as string)).toEqual(PNG);

    // Deleting the original takes its file, and leaves the copy's alone.
    await deleteGroup(group.access);
    expect(await getStorage().exists(original?.storageKey as string)).toBe(
      false,
    );
    expect(await getStorage().get(copy?.storageKey as string)).toEqual(PNG);
  });

  it("says how many would come back before anything is written", async () => {
    const { ada, group } = await seed("separate");
    const before = await buildGroupExport(group.access);
    const groupsBefore = await getDb().select().from(groupMembers);

    const preview = await previewGroupCopy(ada, before, {
      restorerParticipantId: group.ownerParticipantId,
    });

    expect(preview).toEqual({
      ok: true,
      receipts: { total: 1, available: 1 },
      recurring: 1,
      recurringSkipped: 0,
    });
    expect(await getDb().select().from(groupMembers)).toHaveLength(
      groupsBefore.length,
    );
  });

  it("copies nothing from a group the restorer is not in", async () => {
    // Victor's group holds a receipt. Mallory has never been in it.
    const { group: victims, receiptId } = await seed("separate");
    const victimExport = await buildGroupExport(victims.access);
    const mallory = await createTestUser({ name: "Mallory" });
    const files = await storedFiles();

    // Mallory's file is Victor's group, as if she had it: every id right,
    // the receipt listed on the very entry it is on. She names herself as
    // one of the places.
    const crafted = JSON.parse(JSON.stringify(victimExport)) as GroupExport;
    const result = await restoreGroupAsCopy(mallory, crafted, {
      restorerParticipantId: crafted.participants[1]?.id as string,
    });
    if (!result.ok) throw new Error(result.code);

    expect(result.receipts).toEqual({ copied: 0, skipped: 1 });
    expect(
      await getDb()
        .select()
        .from(attachments)
        .where(eq(attachments.groupId, result.groupId)),
    ).toEqual([]);
    expect(await storedFiles()).toEqual(files);

    // Nor does the look before it give the receipt away.
    expect(
      await previewGroupCopy(mallory, crafted, {
        restorerParticipantId: crafted.participants[1]?.id as string,
      }),
    ).toMatchObject({ ok: true, receipts: { total: 1, available: 0 } });

    // And Victor's receipt is where it was.
    const [kept] = await getDb()
      .select({ groupId: attachments.groupId })
      .from(attachments)
      .where(eq(attachments.id, receiptId));
    expect(kept?.groupId).toBe(victims.groupId);
  });

  it("copies nothing listed under a group it does not belong to", async () => {
    // Mallory is in a group of her own, and lists Victor's receipt in it.
    const { receiptId } = await seed("separate");
    const mallory = await createTestUser({ name: "Mallory" });
    const own = await createTestGroup(mallory, { name: "Mallory's" });
    await createExpense(own.access, {
      description: "Lunch",
      notes: "",
      category: "",
      amount: "1000",
      currency: "CHF",
      exchangeRate: "",
      expenseDate: isoToday(),
      payers: [{ participantId: own.ownerParticipantId, amount: "1000" }],
      splitMethod: "equal",
      splitEntries: [{ participantId: own.ownerParticipantId }],
    });
    const mine = JSON.parse(
      JSON.stringify(await buildGroupExport(own.access)),
    ) as {
      expenses: { attachments: unknown[] }[];
    } & GroupExport;
    mine.expenses[0]!.attachments = [
      {
        id: receiptId,
        fileName: "passes.png",
        contentType: "image/png",
        byteSize: String(PNG.length),
      },
    ];
    const files = await storedFiles();

    const result = await restoreGroupAsCopy(mallory, mine, {
      restorerParticipantId: own.ownerParticipantId,
    });
    if (!result.ok) throw new Error(result.code);

    expect(result.receipts).toEqual({ copied: 0, skipped: 1 });
    expect(await storedFiles()).toEqual(files);
  });
});

describe("refusals", () => {
  it("writes nothing for a file that does not add up", async () => {
    const { ada, group } = await seed("separate");
    const broken = JSON.parse(
      JSON.stringify(await buildGroupExport(group.access)),
    ) as { expenses: { amount: string }[] };
    broken.expenses[0]!.amount = "1";
    const groupsBefore = await getDb().select().from(groupMembers);

    const result = await restoreGroupAsCopy(ada, broken, {
      restorerParticipantId: group.ownerParticipantId,
    });

    expect(result).toMatchObject({ ok: false, code: "invalid" });
    expect(await getDb().select().from(groupMembers)).toHaveLength(
      groupsBefore.length,
    );
  });

  it("refuses a place that is not in the file, or that was removed", async () => {
    const { ada, group } = await seed("separate");
    const data = await buildGroupExport(group.access);
    const removed = data.participants.find((person) => person.removedAt);

    expect(
      await restoreGroupAsCopy(ada, data, {
        restorerParticipantId: "00000000-0000-4000-8000-000000000000",
      }),
    ).toEqual({ ok: false, code: "unknown-place" });
    expect(
      await restoreGroupAsCopy(ada, data, {
        restorerParticipantId: removed?.id as string,
      }),
    ).toEqual({ ok: false, code: "unknown-place" });
  });
});

describe("POST /api/backup/restore", () => {
  const post = (body: string, headers: Record<string, string> = {}) =>
    restoreRoute.POST(
      new Request("http://localhost:3000/api/backup/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body,
      }),
    );

  it("answers nobody without a session", async () => {
    cookieActor.value = null;
    const response = await post("{}");
    expect(response.status).toBe(401);
  });

  it("looks, then restores, and says where the copy is", async () => {
    const { ada, group } = await seed("separate");
    const data = await buildGroupExport(group.access);
    cookieActor.value = ada;

    const looked = await post(
      JSON.stringify({
        preview: true,
        you: group.ownerParticipantId,
        group: data,
      }),
    );
    expect(looked.status).toBe(200);
    expect(await looked.json()).toEqual({
      ok: true,
      receipts: { total: 1, available: 1 },
      recurring: 1,
      recurringSkipped: 0,
    });

    const made = await post(
      JSON.stringify({
        you: group.ownerParticipantId,
        name: "Ski trip, again",
        group: data,
      }),
    );
    expect(made.status).toBe(201);
    expect(made.headers.get("Cache-Control")).toBe("no-store");
    const answer = (await made.json()) as { ok: boolean; groupId: string };
    expect(answer.ok).toBe(true);
    expect((await restored(ada, answer.groupId)).group.name).toBe(
      "Ski trip, again",
    );
  });

  it("answers a refusal with its code and nothing of the file", async () => {
    const { ada, group } = await seed("separate");
    const data = JSON.parse(
      JSON.stringify(await buildGroupExport(group.access)),
    ) as { expenses: { amount: string; description: string }[] };
    data.expenses[0]!.amount = "1";
    cookieActor.value = ada;

    const response = await post(
      JSON.stringify({ you: group.ownerParticipantId, group: data }),
    );

    expect(response.status).toBe(422);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ ok: false, code: "invalid" });
    expect(text).not.toContain(data.expenses[0]!.description);
  });

  it("refuses what is not JSON, and a body past the cap without reading it all", async () => {
    const ada = await createTestUser();
    cookieActor.value = ada;

    const garbled = await post("{ not json");
    expect(garbled.status).toBe(400);
    expect(await garbled.json()).toEqual({ ok: false, code: "not-an-export" });

    const huge = await post("{}", {
      "Content-Length": String(200 * 1024 * 1024),
    });
    expect(huge.status).toBe(413);
    expect(await huge.json()).toEqual({ ok: false, code: "too-large" });
  });
});

describe("a group in which two places were merged", () => {
  it("comes back with the repayment between them kept and marked", async () => {
    // Ben paid for himself under two names, then merged them (§10 rule 3).
    const ada = await createTestUser({ name: "Ada" });
    const ben = await createTestUser({ name: "Ben" });
    const group = await createTestGroup(ada, { name: "Flat" });
    const adaId = group.ownerParticipantId;
    const benjiId = await addTestParticipant(group.groupId, "Benji");
    const joined = await createMember({
      groupId: group.groupId,
      userId: ben.userId,
      displayName: "Ben",
    });
    if (joined.status === "taken") throw new Error("unexpected");
    const benId = joined.participantId;
    await createExpense(group.access, {
      description: "Dinner",
      notes: "",
      category: "",
      amount: "12001",
      currency: "CHF",
      exchangeRate: "",
      expenseDate: isoToday(-2),
      payers: [{ participantId: benId, amount: "12001" }],
      splitMethod: "equal",
      splitEntries: [
        { participantId: adaId },
        { participantId: benjiId },
        { participantId: benId },
      ],
    });
    await createSettlement(group.access, {
      fromParticipantId: benjiId,
      toParticipantId: benId,
      amount: "5000",
      currency: "CHF",
      exchangeRate: "",
      settledOn: isoToday(-1),
      notes: "",
    });
    const link = await createInvitation(group.access, {
      participantId: benjiId,
    });
    const { token } = await redeemInvitation(link.token);
    const asked = await startMergeFromDevice(ben, [token], {
      groupId: group.groupId,
    });
    await confirmMerge(group.access, asked.mergeId);

    const before = await buildGroupExport(group.access);
    // The folded place is not in the export: its history is Ben's now.
    expect(before.participants.map((person) => person.displayName)).toEqual([
      "Ada",
      "Ben",
    ]);
    expect(before.settlements[0]).toMatchObject({
      fromParticipantId: benId,
      toParticipantId: benId,
      betweenOwnPlaces: true,
    });

    const result = await restoreGroupAsCopy(ada, before, {
      restorerParticipantId: adaId,
    });
    if (!result.ok) throw new Error(result.code);
    const after = await restored(ada, result.groupId);

    expect(comparable(after)).toEqual(comparable(before));
    expect(balancesOf(after)).toEqual(balancesOf(before));
    const [kept] = await getDb()
      .select({
        from: settlements.fromParticipantId,
        to: settlements.toParticipantId,
        marked: settlements.betweenOwnPlaces,
      })
      .from(settlements)
      .where(eq(settlements.groupId, result.groupId));
    expect(kept?.marked).toBe(true);
    expect(kept?.from).toBe(kept?.to);
  });
});

describe("a copy and the places found by a verified address (#549)", () => {
  async function verified(name: string, email: string) {
    const user = await createTestUser({ name, email });
    await getDb()
      .update(users)
      .set({ emailVerifiedAt: new Date() })
      .where(eq(users.id, user.userId));
    return user;
  }

  it("offers a place that carried the address, and no place that did not", async () => {
    const suffix = crypto.randomUUID();
    const cleoAddress = `cleo-${suffix}@example.test`;
    const ada = await createTestUser({ name: "Ada" });
    const group = await createTestGroup(ada, { name: "Lisbon" });
    // Cléo was added by name with her address; Ben joined with his account,
    // which writes no address on his place; Dana carried one and left.
    const cleoPlace = await addTestParticipant(group.groupId, "Cléo");
    await getDb()
      .update(participants)
      .set({ email: cleoAddress })
      .where(eq(participants.id, cleoPlace));
    const ben = await verified("Ben", `ben-${suffix}@example.test`);
    const joined = await createMember({
      groupId: group.groupId,
      userId: ben.userId,
      displayName: "Ben",
    });
    if (joined.status === "taken") throw new Error("unexpected");
    const danaAddress = `dana-${suffix}@example.test`;
    const danaPlace = await addTestParticipant(group.groupId, "Dana");
    await getDb()
      .update(participants)
      .set({ email: danaAddress })
      .where(eq(participants.id, danaPlace));
    await removeParticipant(group.access, danaPlace);

    const result = await restoreGroupAsCopy(
      ada,
      await buildGroupExport(group.access),
      { restorerParticipantId: group.ownerParticipantId },
    );
    if (!result.ok) throw new Error(result.code);

    // Cléo, once her address is verified, is offered her place in the copy
    // (and, as before, the one in the original). The checklist that shows it
    // starts an address row unticked (`bring-groups.tsx`).
    const cleo = await verified("Cléo", cleoAddress);
    const found = await findSeatsByAddress(cleo.userId);
    expect(found.map((seat) => seat.groupId).sort()).toEqual(
      [group.groupId, result.groupId].sort(),
    );
    expect(
      found.find((seat) => seat.groupId === result.groupId)?.displayName,
    ).toBe("Cléo");

    // Ben's place in the original held no address, so his place in the copy
    // holds none, and nothing finds it: he is invited from People.
    expect(await findSeatsByAddress(ben.userId)).toEqual([]);
    // Who had left stays left, and is not offered.
    const dana = await verified("Dana", danaAddress);
    expect(
      (await findSeatsByAddress(dana.userId)).map((seat) => seat.groupId),
    ).not.toContain(result.groupId);
    // The restorer has her own place in the copy, so none is offered to her.
    expect(
      (await findSeatsByAddress(ada.userId)).map((seat) => seat.groupId),
    ).not.toContain(result.groupId);
  });
});
