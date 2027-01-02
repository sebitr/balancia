import { describe, expect, it, vi } from "vitest";
import IntlMessageFormat from "intl-messageformat";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import en from "../../messages/en.json";
import { getDb } from "@/lib/db/client";
import {
  activityEvents,
  expensePayers,
  expenseShares,
  expenses,
  guestInvitations,
  notifications,
  participants,
  placeMerges,
  recurringExpenses,
  reminders,
  settlements,
  splitMethodEnum,
} from "@/lib/db/schema";
import {
  AuthorizationError,
  authorizeGroup,
  type GroupAccess,
  type UserActor,
} from "@/lib/security/authorization";
import {
  redeemInvitation,
  resolveGuestSessions,
} from "@/lib/security/guest-session";
import { loadGroupBalances } from "@/modules/balances/service";
import {
  createExpense,
  getExpense,
  updateExpense,
} from "@/modules/expenses/service";
import type { ExpenseInput } from "@/modules/expenses/schemas";
import {
  createInvitation,
  listParticipants,
  removeParticipant,
  restoreParticipant,
  setGroupArchived,
} from "@/modules/groups/service";
import {
  acceptMerge,
  confirmMerge,
  declineMerge,
  listWaitingMerges,
  MERGE_UNDO_DAYS,
  MergeError,
  previewMerge,
  prunePlaceMerges,
  startMergeAsOwner,
  startMergeFromDevice,
  undoableUntil,
  undoDeclineMerge,
  undoMerge,
} from "@/modules/groups/merge";
import {
  createRecurringExpense,
  recurringInputSchema,
} from "@/modules/recurring/service";
import {
  createSettlement,
  listSettlements,
} from "@/modules/settlements/service";
import { serializeSettlement } from "@/app/api/mobile";
import { createMember } from "@/modules/join/service";
import {
  addTestParticipant,
  createTestGroup,
  createTestUser,
  isoToday,
} from "../helpers/factories";

/**
 * Merging two places in one group: §10 of
 * `docs/design/people-across-groups.md`, board F, against a real PostgreSQL.
 *
 * The rules this file holds the server to, whatever a screen does:
 *
 *  1. Nobody else's balance moves, in any currency, by a cent — and the guard
 *     that checks it is shown refusing a merge that broke it on purpose.
 *  2. Shares are added together, and the split as it was asked for is written
 *     again so that saving the expense untouched changes nothing, for every
 *     split method there is.
 *  3. A repayment between the two places is kept, marked, and read rightly.
 *  4. The account holder agrees, from a device holding the guest place's
 *     link, and an owner too when there is a conflict.
 *  6. Undo puts back exactly what was there, for thirty days, to the two who
 *     agreed, and not once something it rewrote has been edited.
 *  §3 rule 6: no other person's account id is in anything a reader is sent.
 */

vi.mock("next-intl/server", () => ({
  getLocale: async () => "en",
  getTranslations: async (namespace: string) => {
    const messages = (en as unknown as Record<string, Record<string, string>>)[
      namespace
    ];
    return (key: string, values?: Record<string, unknown>) =>
      new IntlMessageFormat(messages[key]!, "en").format(values) as string;
  },
}));
vi.mock("@/i18n/preferences", async () => {
  const { createDateFormatter } = await import("@/i18n/format");
  return {
    getDateFormatter: async () =>
      createDateFormatter({
        dateFormat: "auto",
        formatLocale: "en",
        timeZone: "UTC",
      }),
  };
});

const { loadTransactionPage } = await import("@/modules/expenses/transactions");
const { buildGroupExport } = await import("@/modules/exports/service");

const today = isoToday();

async function join(user: UserActor, groupId: string): Promise<string> {
  const outcome = await createMember({
    groupId,
    userId: user.userId,
    displayName: user.name,
  });
  if (outcome.status === "taken") throw new Error("unexpected");
  return outcome.participantId;
}

/** A guest place whose link this "device" holds: its session token. */
async function guestOnDevice(
  access: GroupAccess,
  participantId: string,
): Promise<string> {
  const link = await createInvitation(access, { participantId });
  return (await redeemInvitation(link.token)).token;
}

function expense(
  description: string,
  amount: number,
  payers: [string, number][],
  method: ExpenseInput["splitMethod"],
  entries: [string, string?][],
): ExpenseInput {
  return {
    description,
    amount: String(amount),
    currency: "CHF",
    expenseDate: today,
    payers: payers.map(([participantId, paid]) => ({
      participantId,
      amount: String(paid),
    })),
    splitMethod: method,
    splitEntries: entries.map(([participantId, value]) =>
      value === undefined ? { participantId } : { participantId, value },
    ),
  };
}

/**
 * Flat, with the numbers §10 was drawn with (CHF, in minor units ×100).
 *
 * Dinner, 120 split equally between Ada, Benji, Ben and Chloe, paid by Ben;
 * Benji paid Ben 50; Ben paid 60 for Benji alone; Ada paid 5 for Chloe.
 * Before: Benji owes 40, Ben is owed 100, Ada owes 25, Chloe owes 35.
 */
async function flat() {
  const ada = await createTestUser({ name: "Ada" });
  const ben = await createTestUser({ name: "Ben" });
  const group = await createTestGroup(ada, { name: "Flat" });
  const benjiId = await addTestParticipant(group.groupId, "Benji");
  const benId = await join(ben, group.groupId);
  const chloeId = await addTestParticipant(group.groupId, "Chloe");
  const adaId = group.ownerParticipantId;
  const access = group.access;

  const dinnerId = await createExpense(
    access,
    expense("Dinner", 12000, [[benId, 12000]], "equal", [
      [adaId],
      [benjiId],
      [benId],
      [chloeId],
    ]),
  );
  await createSettlement(access, {
    fromParticipantId: benjiId,
    toParticipantId: benId,
    amount: "5000",
    currency: "CHF",
    settledOn: today,
  });
  await createExpense(
    access,
    expense("Bike repair", 6000, [[benId, 6000]], "exact", [[benjiId, "6000"]]),
  );
  await createExpense(
    access,
    expense("Coffee", 500, [[adaId, 500]], "exact", [[chloeId, "500"]]),
  );

  const token = await guestOnDevice(access, benjiId);
  return {
    ada,
    ben,
    group,
    access,
    adaId,
    benId,
    benjiId,
    chloeId,
    dinnerId,
    token,
  };
}

async function balancesOf(access: GroupAccess) {
  const balances = await loadGroupBalances(access, { db: getDb() });
  return new Map(
    balances.currencies.flatMap((entry) =>
      entry.balances.map((row) => [
        `${entry.currency}:${row.participantId}`,
        row.amount,
      ]),
    ),
  );
}

async function sharesOf(expenseId: string) {
  const rows = await getDb()
    .select({
      participantId: expenseShares.participantId,
      amount: expenseShares.amount,
    })
    .from(expenseShares)
    .where(eq(expenseShares.expenseId, expenseId));
  return new Map(rows.map((row) => [row.participantId, row.amount]));
}

/** Saves an expense through the real edit path, exactly as it reopens. */
async function resaveUntouched(access: GroupAccess, expenseId: string) {
  const stored = await getExpense(access.groupId, expenseId);
  if (!stored?.splitInput) throw new Error("no split input");
  await updateExpense(access, expenseId, {
    description: stored.description,
    amount: stored.amount.toString(),
    currency: stored.currency,
    expenseDate: stored.expenseDate,
    payers: stored.payers.map((payer) => ({
      participantId: payer.participantId,
      amount: payer.amount.toString(),
    })),
    splitMethod: stored.splitInput.method,
    splitEntries: stored.splitInput.entries.map((entry) => ({
      participantId: entry.participantId,
      ...(entry.value === undefined ? {} : { value: entry.value }),
    })),
  });
}

async function placeOf(id: string) {
  const [row] = await getDb()
    .select()
    .from(participants)
    .where(eq(participants.id, id));
  return row!;
}

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a refusal");
}

describe("rule 1: nobody else's balance moves", () => {
  it("lands on §10's numbers: Ben 60, Ada and Chloe unchanged", async () => {
    const f = await flat();
    const before = await balancesOf(f.access);
    expect(before.get(`CHF:${f.benjiId}`)).toBe(-4000n);
    expect(before.get(`CHF:${f.benId}`)).toBe(10000n);
    expect(before.get(`CHF:${f.adaId}`)).toBe(-2500n);
    expect(before.get(`CHF:${f.chloeId}`)).toBe(-3500n);

    // A conflict (the dinner and the repayment), so Ada confirms.
    const asked = await startMergeFromDevice(f.ben, [f.token], {
      groupId: f.group.groupId,
    });
    expect(asked.status).toBe("awaiting_owner");
    await confirmMerge(f.access, asked.mergeId);

    const after = await balancesOf(f.access);
    expect(after.get(`CHF:${f.benId}`)).toBe(6000n);
    expect(after.get(`CHF:${f.benjiId}`)).toBe(0n);
    expect(after.get(`CHF:${f.adaId}`)).toBe(-2500n);
    expect(after.get(`CHF:${f.chloeId}`)).toBe(-3500n);

    // Rule 2's dinner: Ada 30, Ben 60, Chloe 30 — never re-split at 40.
    const dinner = await sharesOf(f.dinnerId);
    expect(dinner).toEqual(
      new Map([
        [f.adaId, 3000n],
        [f.benId, 6000n],
        [f.chloeId, 3000n],
      ]),
    );
    const stored = await getExpense(f.group.groupId, f.dinnerId);
    expect(stored?.splitInput).toEqual({
      method: "shares",
      entries: [
        { participantId: f.adaId, value: "1" },
        { participantId: f.benId, value: "2" },
        { participantId: f.chloeId, value: "1" },
      ],
    });

    // Benji has left the list, and is not somebody the owner can restore.
    const listed = await listParticipants(f.group.groupId, {
      includeRemoved: true,
    });
    expect(listed.map((one) => one.id)).not.toContain(f.benjiId);
    const benji = await placeOf(f.benjiId);
    expect(benji.removedAt).not.toBeNull();
    expect(benji.mergedIntoId).toBe(f.benId);
  });

  it("refuses, and rolls everything back, when the shares were re-split instead of added", async () => {
    const f = await flat();
    const before = await balancesOf(f.access);

    // The "re-split (wrong)" column of §10: the dinner shared equally
    // between the three who are left, 40 each. Ben's own figure happens to
    // come out right; Ada's and Chloe's do not.
    const error = await refusal(
      startMergeFromDevice(
        f.ben,
        [f.token],
        { groupId: f.group.groupId },
        {
          hooks: {
            afterMove: async (tx) => {
              for (const id of [f.adaId, f.benId, f.chloeId]) {
                await tx
                  .update(expenseShares)
                  .set({ amount: 4000n })
                  .where(
                    and(
                      eq(expenseShares.expenseId, f.dinnerId),
                      eq(expenseShares.participantId, id),
                    ),
                  );
              }
            },
          },
        },
      ).then(async (outcome) => {
        // Ben is not the owner and this merge has a conflict: it waits for
        // Ada, and her confirmation is where the merge — and the guard — run.
        expect(outcome.status).toBe("awaiting_owner");
        return confirmMerge(f.access, outcome.mergeId, {
          hooks: {
            afterMove: async (tx) => {
              for (const id of [f.adaId, f.benId, f.chloeId]) {
                await tx
                  .update(expenseShares)
                  .set({ amount: 4000n })
                  .where(
                    and(
                      eq(expenseShares.expenseId, f.dinnerId),
                      eq(expenseShares.participantId, id),
                    ),
                  );
              }
            },
          },
        });
      }),
    );
    expect(error).toBeInstanceOf(MergeError);
    expect((error as MergeError).code).toBe("mergeMovesOthers");

    // Nothing moved: balances, Benji, the dinner, and the merge still waits.
    expect(await balancesOf(f.access)).toEqual(before);
    expect((await placeOf(f.benjiId)).removedAt).toBeNull();
    expect((await sharesOf(f.dinnerId)).get(f.benjiId)).toBe(3000n);
    const [merge] = await getDb().select().from(placeMerges);
    expect(merge?.status).toBe("awaiting_owner");
    expect(merge?.record).toBeNull();
  });
});

describe("rule 2: an untouched edit after a merge changes nobody's share", () => {
  /*
   * A total of 1001 hands rounding remainders out, which is exactly where
   * re-expressing four weights as three can move a cent to somebody else.
   * Ada keeps her own place and folds "Ada (phone)" into it: she owns the
   * group, so her one press is both, and every method is a conflict.
   */
  const VALUES: Record<string, [string, string, string, string]> = {
    equal: ["", "", "", ""],
    exact: ["300", "201", "250", "250"],
    percentage: ["25", "25", "25", "25"],
    shares: ["1", "2", "3", "1"],
    adjustment: ["300", "50", "-100", "0"],
  };

  for (const method of splitMethodEnum.enumValues) {
    it(`keeps every share of a ${method} split`, async () => {
      const ada = await createTestUser({ name: "Ada" });
      const group = await createTestGroup(ada, { name: `Split ${method}` });
      const adaId = group.ownerParticipantId;
      const phoneId = await addTestParticipant(group.groupId, "Ada (phone)");
      const ben = await addTestParticipant(group.groupId, "Ben");
      const chloe = await addTestParticipant(group.groupId, "Chloe");
      const values = VALUES[method]!;
      const order = [chloe, phoneId, ben, adaId];
      const expenseId = await createExpense(
        group.access,
        expense(
          "Groceries",
          1001,
          [
            [ben, 600],
            [phoneId, 401],
          ],
          method,
          order.map((id, index) =>
            method === "equal" ? [id] : [id, values[index]!],
          ),
        ),
      );
      const token = await guestOnDevice(group.access, phoneId);

      const outcome = await startMergeFromDevice(ada, [token], {
        groupId: group.groupId,
      });
      expect(outcome.status).toBe("done");

      const merged = await sharesOf(expenseId);
      expect(merged.has(phoneId)).toBe(false);
      await resaveUntouched(group.access, expenseId);
      expect(await sharesOf(expenseId)).toEqual(merged);
    });
  }

  it("writes an equal split as shares of 1, 2 and 1", async () => {
    const f = await flat();
    const outcome = await startMergeAsOwner(f.access, {
      placeId: f.benjiId,
      otherId: f.benId,
    });
    await acceptMerge(f.ben, outcome.mergeId);
    const stored = await getExpense(f.group.groupId, f.dinnerId);
    expect(stored?.splitMethod).toBe("shares");
    await resaveUntouched(f.access, f.dinnerId);
    expect((await sharesOf(f.dinnerId)).get(f.benId)).toBe(6000n);
  });

  it("adds together a recurring expense both places are on", async () => {
    const f = await flat();
    const templateId = await createRecurringExpense(
      f.access,
      recurringInputSchema.parse({
        description: "Internet",
        amount: "6000",
        currency: "CHF",
        payers: [{ participantId: f.benjiId, amount: "6000" }],
        splitMethod: "equal",
        splitEntries: [
          { participantId: f.adaId },
          { participantId: f.benjiId },
          { participantId: f.benId },
        ],
        frequency: "monthly",
        dayOfMonth: 1,
        startDate: isoToday(40),
      }),
    );
    const asked = await startMergeFromDevice(f.ben, [f.token], {
      groupId: f.group.groupId,
    });
    await confirmMerge(f.access, asked.mergeId);

    const [template] = await getDb()
      .select()
      .from(recurringExpenses)
      .where(eq(recurringExpenses.id, templateId));
    expect(template?.payers).toEqual([
      { participantId: f.benId, amount: "6000" },
    ]);
    expect(template?.splitMethod).toBe("shares");
    expect(template?.splitInput).toEqual([
      { participantId: f.adaId, value: "1" },
      { participantId: f.benId, value: "2" },
    ]);
  });
});

describe("rule 3: a repayment between the two places", () => {
  it("is kept, marked, and read as between Ben's own places", async () => {
    const f = await flat();
    const asked = await startMergeFromDevice(f.ben, [f.token], {
      groupId: f.group.groupId,
    });
    await confirmMerge(f.access, asked.mergeId);

    const [kept] = await listSettlements(f.group.groupId);
    expect(kept).toMatchObject({
      fromParticipantId: f.benId,
      toParticipantId: f.benId,
      betweenOwnPlaces: true,
      amount: 5000n,
    });

    // The list names it as what it is now, to Ben and to Ada, and puts it
    // in nobody's position.
    const asBen = await authorizeGroup(f.ben, f.group.groupId);
    const own = (await loadTransactionPage(asBen)).rows.find(
      (row) => row.id === kept!.id,
    );
    expect(own).toMatchObject({
      title: "Between your own places",
      position: null,
    });
    const asAda = (await loadTransactionPage(f.access)).rows.find(
      (row) => row.id === kept!.id,
    );
    expect(asAda).toMatchObject({
      title: "Between Ben's own places",
      position: null,
    });

    // The mobile API and the export say so too.
    expect(serializeSettlement(kept!).betweenOwnPlaces).toBe(true);
    const exported = await buildGroupExport(f.access);
    expect(
      exported.settlements.find((one) => one.id === kept!.id),
    ).toMatchObject({ betweenOwnPlaces: true });
  });

  it("still refuses a repayment from somebody to themselves outside a merge", async () => {
    const f = await flat();
    const error = await refusal(
      getDb().insert(settlements).values({
        groupId: f.group.groupId,
        fromParticipantId: f.adaId,
        toParticipantId: f.adaId,
        amount: 100n,
        currency: "CHF",
        settledOn: today,
        createdByActorType: "user",
      }),
    );
    expect(String((error as { cause?: unknown }).cause ?? error)).toMatch(
      /settlements_distinct_parties/,
    );
  });
});

describe("who agrees", () => {
  it("finishes a clean merge on the account holder's one press", async () => {
    const ada = await createTestUser({ name: "Ada" });
    const ben = await createTestUser({ name: "Ben Martin" });
    const group = await createTestGroup(ada, { name: "Birthday dinner" });
    const benMId = await addTestParticipant(group.groupId, "Ben M.");
    const benId = await join(ben, group.groupId);
    const kat = await addTestParticipant(group.groupId, "Katherine");
    const grace = await addTestParticipant(group.groupId, "Grace");
    // §10's clean case: Ben M. shares no expense with Ben Martin and no
    // repayment, so nobody else is asked.
    await createExpense(
      group.access,
      expense("Cake", 3000, [[benId, 3000]], "exact", [
        [kat, "2200"],
        [grace, "800"],
      ]),
    );
    await createExpense(
      group.access,
      expense("Candles", 1200, [[kat, 1200]], "exact", [[benMId, "1200"]]),
    );
    const token = await guestOnDevice(group.access, benMId);

    const preview = await previewMerge(
      await authorizeGroup(ben, group.groupId),
      { placeId: benMId, otherId: benId },
    );
    expect(preview.ownerAsked).toBe(false);
    expect(preview.readerIsAccount).toBe(true);

    const outcome = await startMergeFromDevice(ben, [token], {
      groupId: group.groupId,
      keptName: "Ben M.",
    });
    expect(outcome.status).toBe("done");
    const [merge] = await getDb().select().from(placeMerges);
    expect(merge).toMatchObject({ conflict: false, ownerUserId: null });
    // Ben chose which name stays.
    expect((await placeOf(benId)).displayName).toBe("Ben M.");
    // The guest link is retired with the place.
    expect(await resolveGuestSessions([token])).toEqual([]);
  });

  it("asks an owner when there is a conflict, and only an owner can confirm", async () => {
    const f = await flat();
    const chloe = await createTestUser({ name: "Chloé" });
    await join(chloe, f.group.groupId);
    const asked = await startMergeFromDevice(f.ben, [f.token], {
      groupId: f.group.groupId,
    });
    expect(asked.status).toBe("awaiting_owner");
    expect((await placeOf(f.benjiId)).removedAt).toBeNull();

    expect(await listWaitingMerges(f.ada.userId)).toEqual([
      expect.objectContaining({
        mergeId: asked.mergeId,
        askedAs: "owner",
        keptName: "Ben",
        mergedName: "Benji",
      }),
    ]);
    expect(await listWaitingMerges(chloe.userId)).toEqual([]);

    const asChloe = await authorizeGroup(chloe, f.group.groupId);
    expect(await refusal(confirmMerge(asChloe, asked.mergeId))).toBeInstanceOf(
      AuthorizationError,
    );
    expect(await refusal(declineMerge(chloe, asked.mergeId))).toBeInstanceOf(
      MergeError,
    );

    expect(await confirmMerge(f.access, asked.mergeId)).toEqual({
      status: "done",
      mergeId: asked.mergeId,
    });
    const [line] = await getDb()
      .select()
      .from(activityEvents)
      .where(eq(activityEvents.action, "participant.merged"));
    expect(line?.metadata).toMatchObject({
      mergedName: "Benji",
      ownerName: "Ada",
      ownerParticipantId: f.adaId,
    });
  });

  it("lets an owner start it, and waits for the account holder", async () => {
    const f = await flat();
    const outcome = await startMergeAsOwner(f.access, {
      placeId: f.benjiId,
      otherId: f.benId,
    });
    expect(outcome.status).toBe("awaiting_account");
    expect(await listWaitingMerges(f.ben.userId)).toEqual([
      expect.objectContaining({ askedAs: "account" }),
    ]);
    // Ada started it; only Ben answers it.
    expect(await refusal(acceptMerge(f.ada, outcome.mergeId))).toBeInstanceOf(
      MergeError,
    );
    await acceptMerge(f.ben, outcome.mergeId, { keptName: "Benji" });
    expect((await placeOf(f.benId)).displayName).toBe("Benji");
    expect((await balancesOf(f.access)).get(`CHF:${f.benId}`)).toBe(6000n);
  });

  it("counts an owner who is also the account holder as both", async () => {
    const ada = await createTestUser({ name: "Ada" });
    const group = await createTestGroup(ada, { name: "Trip" });
    const adaId = group.ownerParticipantId;
    const other = await addTestParticipant(group.groupId, "Ada L.");
    const bob = await addTestParticipant(group.groupId, "Bob");
    await createExpense(
      group.access,
      expense("Fuel", 900, [[bob, 900]], "equal", [[adaId], [other], [bob]]),
    );
    const outcome = await startMergeAsOwner(group.access, {
      placeId: other,
      otherId: adaId,
    });
    expect(outcome.status).toBe("done");
    const [merge] = await getDb().select().from(placeMerges);
    expect(merge).toMatchObject({ conflict: true, ownerUserId: ada.userId });
  });

  it("declines with Keep both, and nothing moves", async () => {
    const f = await flat();
    const before = await balancesOf(f.access);
    const asked = await startMergeFromDevice(f.ben, [f.token], {
      groupId: f.group.groupId,
    });
    await declineMerge(f.ada, asked.mergeId);
    expect(await refusal(confirmMerge(f.access, asked.mergeId))).toBeInstanceOf(
      MergeError,
    );
    expect(await balancesOf(f.access)).toEqual(before);
  });
});

describe("who is refused", () => {
  it("refuses a stranger", async () => {
    const f = await flat();
    const stranger = await createTestUser({ name: "Mallory" });
    expect(
      await refusal(
        startMergeFromDevice(stranger, [f.token], { groupId: f.group.groupId }),
      ),
    ).toBeInstanceOf(AuthorizationError);
  });

  it("refuses a member who is not an owner on the People page", async () => {
    const f = await flat();
    const asBen = await authorizeGroup(f.ben, f.group.groupId);
    const error = await refusal(
      startMergeAsOwner(asBen, { placeId: f.benjiId, otherId: f.benId }),
    );
    expect(error).toBeInstanceOf(AuthorizationError);
    expect((error as AuthorizationError).code).toBe("noPermission");
  });

  it("refuses two places that both have an account (rule 7)", async () => {
    const f = await flat();
    const chloe = await createTestUser({ name: "Chloé" });
    const chloeAccountId = await join(chloe, f.group.groupId);
    const error = await refusal(
      startMergeAsOwner(f.access, {
        placeId: f.benId,
        otherId: chloeAccountId,
      }),
    );
    expect((error as MergeError).code).toBe("mergeTwoAccounts");
    // And from a device: a guest link can never name an account's place.
    const error2 = await refusal(
      startMergeAsOwner(f.access, { placeId: f.adaId, otherId: f.benId }),
    );
    expect((error2 as MergeError).code).toBe("mergeTwoAccounts");
  });

  it("refuses two places that neither has an account", async () => {
    const f = await flat();
    const error = await refusal(
      startMergeAsOwner(f.access, { placeId: f.benjiId, otherId: f.chloeId }),
    );
    expect((error as MergeError).code).toBe("mergeNeedsAccount");
  });
});

describe("the device link is the account holder's proof", () => {
  it("refuses without the link, with another group's link, and with a revoked one", async () => {
    const f = await flat();
    const groupId = f.group.groupId;

    const none = await refusal(startMergeFromDevice(f.ben, [], { groupId }));
    expect((none as MergeError).code).toBe("mergeNotOnDevice");

    const elsewhere = await createTestGroup(f.ada, { name: "Elsewhere" });
    const guest = await addTestParticipant(elsewhere.groupId, "Benji");
    const otherToken = await guestOnDevice(elsewhere.access, guest);
    const wrong = await refusal(
      startMergeFromDevice(f.ben, [otherToken], { groupId }),
    );
    expect((wrong as MergeError).code).toBe("mergeNotOnDevice");

    await getDb()
      .update(guestInvitations)
      .set({ revokedAt: new Date() })
      .where(eq(guestInvitations.participantId, f.benjiId));
    const revoked = await refusal(
      startMergeFromDevice(f.ben, [f.token], { groupId }),
    );
    expect((revoked as MergeError).code).toBe("mergeNotOnDevice");
    expect(await getDb().select().from(placeMerges)).toEqual([]);
  });
});

/** Every row a merge can touch in a group, as plain JSON, for comparing. */
async function snapshot(groupId: string) {
  const db = getDb();
  const ids = (
    await db
      .select({ id: expenses.id })
      .from(expenses)
      .where(eq(expenses.groupId, groupId))
  ).map((row) => row.id);
  const rows = {
    places: await db
      .select({
        id: participants.id,
        displayName: participants.displayName,
        removedAt: participants.removedAt,
        mergedIntoId: participants.mergedIntoId,
      })
      .from(participants)
      .where(eq(participants.groupId, groupId))
      .orderBy(asc(participants.id)),
    expenses: await db
      .select({
        id: expenses.id,
        splitMethod: expenses.splitMethod,
        splitInput: expenses.splitInput,
        createdBy: expenses.createdByParticipantId,
      })
      .from(expenses)
      .where(eq(expenses.groupId, groupId))
      .orderBy(asc(expenses.id)),
    payers: await db
      .select({
        id: expensePayers.id,
        expenseId: expensePayers.expenseId,
        participantId: expensePayers.participantId,
        amount: expensePayers.amount,
      })
      .from(expensePayers)
      .where(inArray(expensePayers.expenseId, ids))
      .orderBy(asc(expensePayers.id)),
    shares: await db
      .select({
        id: expenseShares.id,
        expenseId: expenseShares.expenseId,
        participantId: expenseShares.participantId,
        amount: expenseShares.amount,
      })
      .from(expenseShares)
      .where(inArray(expenseShares.expenseId, ids))
      .orderBy(asc(expenseShares.id)),
    settlements: await db
      .select({
        id: settlements.id,
        from: settlements.fromParticipantId,
        to: settlements.toParticipantId,
        marked: settlements.betweenOwnPlaces,
        createdBy: settlements.createdByParticipantId,
      })
      .from(settlements)
      .where(eq(settlements.groupId, groupId))
      .orderBy(asc(settlements.id)),
    recurring: await db
      .select({
        id: recurringExpenses.id,
        payers: recurringExpenses.payers,
        splitMethod: recurringExpenses.splitMethod,
        splitInput: recurringExpenses.splitInput,
      })
      .from(recurringExpenses)
      .where(eq(recurringExpenses.groupId, groupId))
      .orderBy(asc(recurringExpenses.id)),
    reminders: await db
      .select({
        id: reminders.id,
        from: reminders.fromParticipantId,
        to: reminders.toParticipantId,
      })
      .from(reminders)
      .where(eq(reminders.groupId, groupId))
      .orderBy(asc(reminders.id)),
  };
  return JSON.parse(
    JSON.stringify(rows, (_key, value) =>
      typeof value === "bigint" ? value.toString() : value,
    ),
  );
}

describe("Undo", () => {
  async function merged() {
    const f = await flat();
    await createRecurringExpense(
      f.access,
      recurringInputSchema.parse({
        description: "Internet",
        amount: "6000",
        currency: "CHF",
        payers: [{ participantId: f.benjiId, amount: "6000" }],
        splitMethod: "equal",
        splitEntries: [
          { participantId: f.adaId },
          { participantId: f.benjiId },
        ],
        frequency: "monthly",
        dayOfMonth: 1,
        startDate: isoToday(40),
      }),
    );
    await getDb().insert(reminders).values({
      groupId: f.group.groupId,
      fromParticipantId: f.benId,
      toParticipantId: f.benjiId,
      channel: "share",
      amount: 4000n,
      currency: "CHF",
    });
    const before = await snapshot(f.group.groupId);
    const balances = await balancesOf(f.access);
    const asked = await startMergeFromDevice(f.ben, [f.token], {
      groupId: f.group.groupId,
    });
    await confirmMerge(f.access, asked.mergeId);
    return { ...f, before, balances, mergeId: asked.mergeId };
  }

  it("puts back exactly what was there", async () => {
    const m = await merged();
    expect(await snapshot(m.group.groupId)).not.toEqual(m.before);

    await undoMerge(m.ben, m.mergeId);

    expect(await snapshot(m.group.groupId)).toEqual(m.before);
    expect(await balancesOf(m.access)).toEqual(m.balances);
    const [merge] = await getDb().select().from(placeMerges);
    expect(merge?.status).toBe("undone");
  });

  it("is offered to the two who agreed, and to nobody else", async () => {
    const m = await merged();
    const chloe = await createTestUser({ name: "Chloé" });
    await join(chloe, m.group.groupId);

    expect(await undoableUntil(m.ben.userId, m.mergeId)).toBeInstanceOf(Date);
    expect(await undoableUntil(m.ada.userId, m.mergeId)).toBeInstanceOf(Date);
    expect(await undoableUntil(chloe.userId, m.mergeId)).toBeNull();
    const error = await refusal(undoMerge(chloe, m.mergeId));
    expect((error as MergeError).code).toBe("mergeUndoNotYours");

    // Ada confirmed it, so Ada may take it back.
    await undoMerge(m.ada, m.mergeId);
  });

  it("is refused, naming the expense, once a merged expense was edited", async () => {
    const m = await merged();
    const stored = await getExpense(m.group.groupId, m.dinnerId);
    await updateExpense(m.access, m.dinnerId, {
      description: "Dinner at Lina's",
      amount: stored!.amount.toString(),
      currency: "CHF",
      expenseDate: stored!.expenseDate,
      payers: stored!.payers.map((payer) => ({
        participantId: payer.participantId,
        amount: payer.amount.toString(),
      })),
      splitMethod: stored!.splitInput!.method,
      splitEntries: stored!.splitInput!.entries.map((entry) => ({
        participantId: entry.participantId,
        ...(entry.value === undefined ? {} : { value: entry.value }),
      })),
    });
    const after = await snapshot(m.group.groupId);

    const error = await refusal(undoMerge(m.ben, m.mergeId));
    expect(error).toBeInstanceOf(MergeError);
    expect((error as MergeError).code).toBe("mergeUndoEdited");
    expect((error as MergeError).params).toMatchObject({
      expense: "Dinner at Lina's",
    });
    expect((error as MergeError).params?.date).toBeGreaterThan(0);
    expect(await snapshot(m.group.groupId)).toEqual(after);
  });

  it("is refused after 30 days, and the sweep then deletes the record", async () => {
    const m = await merged();
    const later = new Date(
      Date.now() + (MERGE_UNDO_DAYS + 1) * 24 * 60 * 60 * 1000,
    );
    const error = await refusal(undoMerge(m.ben, m.mergeId, { now: later }));
    expect((error as MergeError).code).toBe("mergeUndoExpired");
    expect(await undoableUntil(m.ben.userId, m.mergeId, { now: later })).toBe(
      null,
    );

    expect(await prunePlaceMerges(new Date())).toBe(0);
    expect(await prunePlaceMerges(later)).toBe(1);
    expect(await getDb().select().from(placeMerges)).toEqual([]);
    // The merge stands.
    expect((await placeOf(m.benjiId)).mergedIntoId).toBe(m.benId);
  });

  /** Ada and Chloe pay Ben what they owe him, so that he can leave. */
  async function squareUp(m: Awaited<ReturnType<typeof merged>>) {
    for (const [from, amount] of [
      [m.adaId, "2500"],
      [m.chloeId, "3500"],
    ] as const) {
      await createSettlement(m.access, {
        fromParticipantId: from,
        toParticipantId: m.benId,
        amount,
        currency: "CHF",
        settledOn: today,
      });
    }
  }

  /** Everything an undo could write, for a before and an after. */
  async function everything(groupId: string) {
    return {
      rows: await snapshot(groupId),
      merges: await getDb().select().from(placeMerges),
      lines: await getDb()
        .select({ id: activityEvents.id })
        .from(activityEvents)
        .where(eq(activityEvents.groupId, groupId))
        .orderBy(asc(activityEvents.id)),
    };
  }

  it("is refused to somebody who agreed and has left the group since, and nothing changes", async () => {
    const m = await merged();
    await squareUp(m);
    await removeParticipant(m.access, m.benId);
    const after = await everything(m.group.groupId);
    const balances = await balancesOf(m.access);

    const error = await refusal(undoMerge(m.ben, m.mergeId));
    expect(await everything(m.group.groupId)).toEqual(after);
    expect(await balancesOf(m.access)).toEqual(balances);
    // The words of a merge that is not there, as an outsider gets them.
    expect(error).toEqual(
      await refusal(undoMerge(m.ben, "00000000-0000-4000-8000-000000000000")),
    );
    expect((error as MergeError).code).toBe("mergeGone");
    expect(await undoableUntil(m.ben.userId, m.mergeId)).toBeNull();

    // Put back, he is one of the two who agreed again, and it is his to undo.
    await restoreParticipant(m.access, m.benId);
    expect(await undoableUntil(m.ben.userId, m.mergeId)).toBeInstanceOf(Date);
    await undoMerge(m.ben, m.mergeId);
    expect((await placeOf(m.benjiId)).mergedIntoId).toBeNull();
  });

  it("answers somebody outside the group as if there were no such merge", async () => {
    const m = await merged();
    const stranger = await createTestUser({ name: "Mallory" });
    expect(await refusal(undoMerge(stranger, m.mergeId))).toEqual(
      await refusal(
        undoMerge(stranger, "00000000-0000-4000-8000-000000000000"),
      ),
    );
  });

  it("waits for a removal already under way, and is then refused", async () => {
    const m = await merged();
    await squareUp(m);
    let removed!: () => void;
    let commit!: () => void;
    const isRemoved = new Promise<void>((resolve) => (removed = resolve));
    const mayCommit = new Promise<void>((resolve) => (commit = resolve));
    const removal = getDb().transaction(async (tx) => {
      await removeParticipant(m.access, m.benId, { db: tx });
      removed();
      await mayCommit;
    });
    await isRemoved;

    // Not committed yet, so Ben still reads as a member when this begins.
    const undo = refusal(undoMerge(m.ben, m.mergeId));
    await vi.waitFor(async () => {
      const waiting = await getDb().execute(
        sql`SELECT 1 FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      );
      expect(waiting.rows).toHaveLength(1);
    });
    commit();
    await removal;

    expect(((await undo) as MergeError).code).toBe("mergeGone");
    expect((await placeOf(m.benjiId)).mergedIntoId).toBe(m.benId);
  });

  it("does not bring back the other place of somebody who has left", async () => {
    const m = await merged();
    await squareUp(m);
    await removeParticipant(m.access, m.benId);
    const after = await everything(m.group.groupId);

    // Ada agreed and is still here, but the two places were both Ben's.
    expect(await undoableUntil(m.ada.userId, m.mergeId)).toBeNull();
    const error = await refusal(undoMerge(m.ada, m.mergeId));
    expect((error as MergeError).code).toBe("mergeGone");
    expect(await everything(m.group.groupId)).toEqual(after);

    await restoreParticipant(m.access, m.benId);
    await undoMerge(m.ada, m.mergeId);
    expect((await placeOf(m.benjiId)).removedAt).toBeNull();
  });

  it("is refused in an archived group, as every other change is", async () => {
    const m = await merged();
    await setGroupArchived(m.access, true);
    const after = await everything(m.group.groupId);

    expect(await undoableUntil(m.ben.userId, m.mergeId)).toBeNull();
    const error = await refusal(undoMerge(m.ben, m.mergeId));
    expect(error).toBeInstanceOf(AuthorizationError);
    expect((error as AuthorizationError).code).toBe("groupArchived");
    expect(await everything(m.group.groupId)).toEqual(after);

    await setGroupArchived(m.access, false);
    await undoMerge(m.ben, m.mergeId);
    expect(await snapshot(m.group.groupId)).toEqual(m.before);
  });

  it("is refused to a key pinned to another group, and allowed to one pinned here", async () => {
    const m = await merged();
    const elsewhere = await createTestGroup(m.ben, { name: "Elsewhere" });
    const after = await everything(m.group.groupId);

    const pinned = (groupId: string): UserActor => ({
      ...m.ben,
      viaApiToken: true,
      tokenGroupId: groupId,
    });
    const error = await refusal(
      undoMerge(pinned(elsewhere.groupId), m.mergeId),
    );
    expect((error as MergeError).code).toBe("mergeGone");
    expect(await everything(m.group.groupId)).toEqual(after);

    await undoMerge(pinned(m.group.groupId), m.mergeId);
    expect(await snapshot(m.group.groupId)).toEqual(m.before);
  });
});

describe("§3 rule 6: no other account id reaches a reader", () => {
  it("sends neither Ada's account to Ben nor Ben's to Ada", async () => {
    const f = await flat();
    const chloe = await createTestUser({ name: "Chloé" });
    await join(chloe, f.group.groupId);
    const asBen = await authorizeGroup(f.ben, f.group.groupId);

    const payloads: Record<string, unknown[]> = {
      [f.ben.userId]: [],
      [f.ada.userId]: [],
    };
    payloads[f.ben.userId]!.push(
      await previewMerge(asBen, { placeId: f.benjiId, otherId: f.benId }),
    );
    const asked = await startMergeFromDevice(f.ben, [f.token], {
      groupId: f.group.groupId,
    });
    payloads[f.ben.userId]!.push(asked);
    payloads[f.ada.userId]!.push(
      await listWaitingMerges(f.ada.userId),
      await previewMerge(f.access, { placeId: f.benjiId, otherId: f.benId }),
    );
    payloads[f.ada.userId]!.push(await confirmMerge(f.access, asked.mergeId));
    payloads[f.ben.userId]!.push(
      await undoableUntil(f.ben.userId, asked.mergeId),
      await listWaitingMerges(f.ben.userId),
    );

    const everyone = [f.ada.userId, f.ben.userId, chloe.userId];
    for (const [reader, sent] of Object.entries(payloads)) {
      const text = JSON.stringify(sent, (_key, value) =>
        typeof value === "bigint" ? value.toString() : value,
      );
      for (const other of everyone.filter((id) => id !== reader)) {
        expect(text).not.toContain(other);
      }
    }
  });
});

/*
 * The owner's ruling of 2026-12-15: a merge waiting for somebody reaches them
 * as a request of its own kind, never as a seat request — the seat request
 * refuses, on purpose, a request into a group the reader already has a place
 * in, and those refusals stay as they are.
 */
describe("the two request kinds", () => {
  async function inbox(userId: string) {
    return getDb()
      .select()
      .from(notifications)
      .where(eq(notifications.userId, userId));
  }
  const MERGE_KINDS = ["merge.requested", "merge.confirm_requested"];
  const mergeRows = async (userId: string) =>
    (await inbox(userId)).filter((row) => MERGE_KINDS.includes(row.type));

  it("delivers an owner's merge to the account holder as merge.requested, and retires it on Accept", async () => {
    const f = await flat();
    const outcome = await startMergeAsOwner(f.access, {
      placeId: f.benjiId,
      otherId: f.benId,
    });

    const rows = await mergeRows(f.ben.userId);
    expect(rows).toEqual([
      expect.objectContaining({
        type: "merge.requested",
        category: "invitations",
        entityType: "place_merge",
        entityId: outcome.mergeId,
        actorLabel: "Ada",
        payload: {
          kind: "merge",
          groupName: "Flat",
          keptName: "Ben",
          mergedName: "Benji",
        },
      }),
    ]);
    // Its own kind: no seat request, and no invitation made for Ben.
    expect(
      (await inbox(f.ben.userId)).some(
        (row) => row.type === "invitation.received",
      ),
    ).toBe(false);
    expect(
      await getDb()
        .select()
        .from(guestInvitations)
        .where(eq(guestInvitations.participantId, f.benId)),
    ).toEqual([]);
    expect(await mergeRows(f.ada.userId)).toEqual([]);
    expect(await listWaitingMerges(f.ben.userId)).toEqual([
      expect.objectContaining({
        askedAs: "account",
        askerName: "Ada",
        keptId: f.benId,
        mergedId: f.benjiId,
      }),
    ]);

    await acceptMerge(f.ben, outcome.mergeId);
    expect(await mergeRows(f.ben.userId)).toEqual([]);
  });

  it("delivers a merge with a conflict to the owner as merge.confirm_requested, and retires it on Merge them", async () => {
    const f = await flat();
    const asked = await startMergeFromDevice(f.ben, [f.token], {
      groupId: f.group.groupId,
    });

    expect(await mergeRows(f.ada.userId)).toEqual([
      expect.objectContaining({
        type: "merge.confirm_requested",
        entityId: asked.mergeId,
        actorLabel: "Ben",
        payload: {
          kind: "merge",
          groupName: "Flat",
          keptName: "Ben",
          mergedName: "Benji",
        },
      }),
    ]);
    // Ben asked; Ben is not told about his own asking.
    expect(await mergeRows(f.ben.userId)).toEqual([]);
    expect(await listWaitingMerges(f.ada.userId)).toEqual([
      expect.objectContaining({ askedAs: "owner", askerName: "Ben" }),
    ]);

    await confirmMerge(f.access, asked.mergeId);
    expect(await mergeRows(f.ada.userId)).toEqual([]);
  });

  it("writes nothing for a merge that finishes on one press", async () => {
    const ada = await createTestUser({ name: "Ada" });
    const ben = await createTestUser({ name: "Ben" });
    const group = await createTestGroup(ada, { name: "Clean" });
    const benjiId = await addTestParticipant(group.groupId, "Benji");
    await join(ben, group.groupId);
    const token = await guestOnDevice(group.access, benjiId);
    const outcome = await startMergeFromDevice(ben, [token], {
      groupId: group.groupId,
    });
    expect(outcome.status).toBe("done");
    expect(await mergeRows(ada.userId)).toEqual([]);
    expect(await mergeRows(ben.userId)).toEqual([]);
  });

  it("lets only the account named, or an owner, answer", async () => {
    const f = await flat();
    const chloe = await createTestUser({ name: "Chloé" });
    await join(chloe, f.group.groupId);

    // An owner's merge waits for Ben, and for nobody else.
    const byOwner = await startMergeAsOwner(f.access, {
      placeId: f.benjiId,
      otherId: f.benId,
    });
    for (const someone of [f.ada, chloe]) {
      expect(
        await refusal(acceptMerge(someone, byOwner.mergeId)),
      ).toBeInstanceOf(MergeError);
      expect(
        await refusal(declineMerge(someone, byOwner.mergeId)),
      ).toBeInstanceOf(MergeError);
    }
    expect(await listWaitingMerges(chloe.userId)).toEqual([]);
    await declineMerge(f.ben, byOwner.mergeId);

    // Ben's merge with a conflict waits for an owner, and for nobody else.
    const byBen = await startMergeFromDevice(f.ben, [f.token], {
      groupId: f.group.groupId,
    });
    const asBen = await authorizeGroup(f.ben, f.group.groupId);
    const asChloe = await authorizeGroup(chloe, f.group.groupId);
    for (const access of [asBen, asChloe]) {
      expect(await refusal(confirmMerge(access, byBen.mergeId))).toBeInstanceOf(
        AuthorizationError,
      );
    }
    for (const someone of [f.ben, chloe]) {
      expect(
        await refusal(declineMerge(someone, byBen.mergeId)),
      ).toBeInstanceOf(MergeError);
      expect(
        await refusal(undoDeclineMerge(someone, byBen.mergeId)),
      ).toBeInstanceOf(MergeError);
    }
    expect(await listWaitingMerges(chloe.userId)).toEqual([]);
    expect(await confirmMerge(f.access, byBen.mergeId)).toMatchObject({
      status: "done",
    });
  });

  it("leaves nothing moved on Keep both, and its Undo asks again", async () => {
    const f = await flat();
    const before = await balancesOf(f.access);
    const dinner = await sharesOf(f.dinnerId);
    const repayments = await listSettlements(f.group.groupId);

    const outcome = await startMergeAsOwner(f.access, {
      placeId: f.benjiId,
      otherId: f.benId,
    });
    await declineMerge(f.ben, outcome.mergeId);

    expect(await balancesOf(f.access)).toEqual(before);
    expect(await sharesOf(f.dinnerId)).toEqual(dinner);
    expect(await listSettlements(f.group.groupId)).toEqual(repayments);
    expect((await placeOf(f.benjiId)).removedAt).toBeNull();
    expect((await placeOf(f.benId)).displayName).toBe("Ben");
    expect(await resolveGuestSessions([f.token])).toHaveLength(1);
    expect(await listWaitingMerges(f.ben.userId)).toEqual([]);
    expect(await mergeRows(f.ben.userId)).toEqual([]);

    // Somebody else's Undo is refused; Ben's asks the same question again.
    expect(
      await refusal(undoDeclineMerge(f.ada, outcome.mergeId)),
    ).toBeInstanceOf(MergeError);
    await undoDeclineMerge(f.ben, outcome.mergeId);
    expect(await listWaitingMerges(f.ben.userId)).toEqual([
      expect.objectContaining({ mergeId: outcome.mergeId, askedAs: "account" }),
    ]);
    expect(await mergeRows(f.ben.userId)).toEqual([
      expect.objectContaining({ type: "merge.requested" }),
    ]);
    expect(await balancesOf(f.access)).toEqual(before);
  });

  it("stops asking somebody who has left the group, and takes no answer from them", async () => {
    const ada = await createTestUser({ name: "Ada" });
    const ben = await createTestUser({ name: "Ben" });
    const group = await createTestGroup(ada, { name: "Flat" });
    const benjiId = await addTestParticipant(group.groupId, "Benji");
    const benId = await join(ben, group.groupId);
    const { mergeId } = await startMergeAsOwner(group.access, {
      placeId: benjiId,
      otherId: benId,
    });
    expect(await mergeRows(ben.userId)).toHaveLength(1);

    await removeParticipant(group.access, benId);

    // The card and what the badge counts go together.
    expect(await listWaitingMerges(ben.userId)).toEqual([]);
    expect(await mergeRows(ben.userId)).toEqual([]);
    for (const answer of [
      () => acceptMerge(ben, mergeId),
      () => declineMerge(ben, mergeId),
    ]) {
      expect(((await refusal(answer())) as MergeError).code).toBe("mergeGone");
    }
    const [waiting] = await getDb().select().from(placeMerges);
    expect(waiting?.status).toBe("awaiting_account");

    // Back in the group, the question is there to answer again.
    await restoreParticipant(group.access, benId);
    expect(await listWaitingMerges(ben.userId)).toHaveLength(1);
    await declineMerge(ben, mergeId);
    await removeParticipant(group.access, benId);
    expect(
      ((await refusal(undoDeclineMerge(ben, mergeId))) as MergeError).code,
    ).toBe("mergeGone");
  });

  it("answers an outsider, and a key pinned to another group, as if nothing were waiting", async () => {
    const f = await flat();
    const stranger = await createTestUser({ name: "Mallory" });
    const elsewhere = await createTestGroup(f.ben, { name: "Elsewhere" });
    const pinned: UserActor = {
      ...f.ben,
      viaApiToken: true,
      tokenGroupId: elsewhere.groupId,
    };
    const codeOf = async (promise: Promise<unknown>) =>
      ((await refusal(promise)) as MergeError).code;

    const byOwner = await startMergeAsOwner(f.access, {
      placeId: f.benjiId,
      otherId: f.benId,
    });
    expect(await codeOf(acceptMerge(pinned, byOwner.mergeId))).toBe(
      "mergeGone",
    );
    expect(await codeOf(declineMerge(pinned, byOwner.mergeId))).toBe(
      "mergeGone",
    );
    await declineMerge(f.ben, byOwner.mergeId);
    expect(await codeOf(undoDeclineMerge(pinned, byOwner.mergeId))).toBe(
      "mergeGone",
    );

    const byBen = await startMergeFromDevice(f.ben, [f.token], {
      groupId: f.group.groupId,
    });
    expect(await codeOf(declineMerge(stranger, byBen.mergeId))).toBe(
      "mergeGone",
    );
    await declineMerge(f.ada, byBen.mergeId);
    expect(await codeOf(undoDeclineMerge(stranger, byBen.mergeId))).toBe(
      "mergeGone",
    );
  });

  it("puts no other account's id in any payload either reader is sent", async () => {
    const f = await flat();
    const chloe = await createTestUser({ name: "Chloé" });
    await join(chloe, f.group.groupId);
    const asBen = await authorizeGroup(f.ben, f.group.groupId);

    const sent: Record<string, unknown[]> = {
      [f.ben.userId]: [],
      [f.ada.userId]: [],
    };
    const byOwner = await startMergeAsOwner(f.access, {
      placeId: f.benjiId,
      otherId: f.benId,
    });
    sent[f.ada.userId]!.push(byOwner);
    sent[f.ben.userId]!.push(
      await inbox(f.ben.userId),
      await listWaitingMerges(f.ben.userId),
      await previewMerge(asBen, { placeId: f.benId, otherId: f.benjiId }),
    );
    await declineMerge(f.ben, byOwner.mergeId);

    const byBen = await startMergeFromDevice(f.ben, [f.token], {
      groupId: f.group.groupId,
    });
    sent[f.ben.userId]!.push(byBen);
    sent[f.ada.userId]!.push(
      await inbox(f.ada.userId),
      await listWaitingMerges(f.ada.userId),
      await previewMerge(f.access, { placeId: f.benId, otherId: f.benjiId }),
    );

    const everyone = [f.ada.userId, f.ben.userId, chloe.userId];
    for (const [reader, payloads] of Object.entries(sent)) {
      const text = JSON.stringify(payloads, (_key, value) =>
        typeof value === "bigint" ? value.toString() : value,
      );
      for (const other of everyone.filter((id) => id !== reader)) {
        expect(text).not.toContain(other);
      }
    }
  });
});
