import { randomUUID } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { isUniqueViolation } from "@/lib/db/errors";
import { decodeCursor, encodeCursor, type ListCursor } from "@/lib/db/keyset";
import {
  activityEvents,
  attachments,
  expenseShares,
  expenses,
  settlements,
} from "@/lib/db/schema";
import { AuthorizationError } from "@/lib/security/authorization";
import {
  createExpense,
  deleteExpense,
  listExpenses,
  restoreExpense,
  getExpense,
  updateExpense,
} from "@/modules/expenses/service";
import { EditConflictError } from "@/modules/expenses/edit-conflict";
import { EntryReplacedError } from "@/modules/expenses/entry-replaced";
import {
  convertExpenseToSettlement,
  convertSettlementToExpense,
} from "@/modules/expenses/convert";
import {
  createSettlement,
  deleteSettlement,
  getSettlement,
  listSettlements,
  mostUsedPaymentMethod,
  restoreSettlement,
  updateSettlement,
} from "@/modules/settlements/service";
import { loadGroupBalances } from "@/modules/balances/service";
import { balancesSumToZero } from "@/modules/balances/engine";
import {
  findRestorableDeletions,
  listGroupActivity,
} from "@/modules/activity/service";
import {
  addTestParticipant,
  createTestGroup,
  createTestUser,
  isoToday,
} from "../helpers/factories";

/**
 * Expense and settlement integration tests against real PostgreSQL.
 *
 * These verify the things a unit test cannot: that a write and its activity
 * event land in the same transaction, that constraints hold, and that a
 * failure leaves nothing behind.
 */

describe("expense creation", () => {
  it("writes the expense, its payers, its shares and an activity event together", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor);
    const other = await addTestParticipant(group.groupId, "Blaise");

    const expenseId = await createExpense(group.access, {
      description: "Dinner",
      notes: "",
      category: "Food",
      amount: "3000",
      currency: "EUR",
      exchangeRate: "",
      expenseDate: isoToday(),
      payers: [{ participantId: group.ownerParticipantId, amount: "3000" }],
      splitMethod: "equal",
      splitEntries: [
        { participantId: group.ownerParticipantId },
        { participantId: other },
      ],
    });

    const db = getDb();
    const [row] = await db
      .select()
      .from(expenses)
      .where(eq(expenses.id, expenseId));
    expect(row.amount).toBe(3000n);
    expect(row.currency).toBe("EUR");
    expect(row.splitMethod).toBe("equal");

    const shares = await db
      .select()
      .from(expenseShares)
      .where(eq(expenseShares.expenseId, expenseId));
    expect(shares).toHaveLength(2);
    expect(shares.reduce((sum, share) => sum + share.amount, 0n)).toBe(3000n);

    const events = await db
      .select()
      .from(activityEvents)
      .where(
        and(
          eq(activityEvents.groupId, group.groupId),
          eq(activityEvents.action, "expense.created"),
        ),
      );
    expect(events).toHaveLength(1);
    expect(events[0].entityId).toBe(expenseId);
    expect(events[0].actorType).toBe("user");
  });

  it("rolls the whole thing back when the split is invalid", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor);
    const other = await addTestParticipant(group.groupId, "Blaise");

    await expect(
      createExpense(group.access, {
        description: "Broken",
        notes: "",
        category: "",
        amount: "3000",
        currency: "EUR",
        exchangeRate: "",
        expenseDate: isoToday(),
        payers: [{ participantId: group.ownerParticipantId, amount: "3000" }],
        splitMethod: "exact",
        splitEntries: [
          { participantId: group.ownerParticipantId, value: "1000" },
          { participantId: other, value: "1000" },
        ],
      }),
    ).rejects.toThrow(/sum to the expense total/);

    const db = getDb();
    const rows = await db
      .select()
      .from(expenses)
      .where(eq(expenses.groupId, group.groupId));
    expect(rows).toHaveLength(0);

    // No orphan activity event either.
    const events = await db
      .select()
      .from(activityEvents)
      .where(eq(activityEvents.groupId, group.groupId));
    expect(events).toHaveLength(0);
  });

  it("refuses to attach a participant from another group", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor, { name: "Mine" });
    const otherGroup = await createTestGroup(actor, { name: "Theirs" });
    const stranger = await addTestParticipant(otherGroup.groupId, "Stranger");

    await expect(
      createExpense(group.access, {
        description: "Sneaky",
        notes: "",
        category: "",
        amount: "1000",
        currency: "EUR",
        exchangeRate: "",
        expenseDate: isoToday(),
        payers: [{ participantId: group.ownerParticipantId, amount: "1000" }],
        splitMethod: "equal",
        splitEntries: [
          { participantId: group.ownerParticipantId },
          { participantId: stranger },
        ],
      }),
    ).rejects.toThrow(AuthorizationError);
  });
});

describe("multi-payer expenses", () => {
  it("records several payers and balances them correctly", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor);
    const blaise = await addTestParticipant(group.groupId, "Blaise");
    const grace = await addTestParticipant(group.groupId, "Grace");

    await createExpense(group.access, {
      description: "Boat",
      notes: "",
      category: "",
      amount: "9000",
      currency: "EUR",
      exchangeRate: "",
      expenseDate: isoToday(),
      payers: [
        { participantId: group.ownerParticipantId, amount: "6000" },
        { participantId: grace, amount: "3000" },
      ],
      splitMethod: "equal",
      splitEntries: [
        { participantId: group.ownerParticipantId },
        { participantId: blaise },
        { participantId: grace },
      ],
    });

    const balances = await loadGroupBalances(group.access);
    const eur = balances.currencies.find((entry) => entry.currency === "EUR")!;
    const byId = Object.fromEntries(
      eur.balances.map((balance) => [balance.participantId, balance.amount]),
    );

    // Owner paid 6000, owes 3000 → +3000. Grace paid 3000, owes 3000 → 0.
    // Blaise paid nothing, owes 3000 → -3000.
    expect(byId[group.ownerParticipantId]).toBe(3000n);
    expect(byId[grace]).toBe(0n);
    expect(byId[blaise]).toBe(-3000n);
    expect(balancesSumToZero(eur.balances)).toBe(true);
  });
});

describe("converted-currency groups", () => {
  it("freezes the exchange rate and balances in the base currency", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor, {
      currencyMode: "converted",
      baseCurrency: "EUR",
    });
    const blaise = await addTestParticipant(group.groupId, "Blaise");

    const expenseId = await createExpense(group.access, {
      description: "Duty free",
      notes: "",
      category: "",
      amount: "11000",
      currency: "USD",
      exchangeRate: "0.92",
      expenseDate: isoToday(),
      payers: [{ participantId: group.ownerParticipantId, amount: "11000" }],
      splitMethod: "equal",
      splitEntries: [
        { participantId: group.ownerParticipantId },
        { participantId: blaise },
      ],
    });

    const db = getDb();
    const [row] = await db
      .select()
      .from(expenses)
      .where(eq(expenses.id, expenseId));

    expect(row.amount).toBe(11000n);
    expect(row.currency).toBe("USD");
    expect(row.convertedAmount).toBe(10120n);
    expect(row.convertedCurrency).toBe("EUR");
    expect(Number(row.exchangeRate)).toBeCloseTo(0.92, 10);
    expect(row.exchangeRateSource).toBe("manual");
    expect(row.exchangeRateAt).not.toBeNull();

    const balances = await loadGroupBalances(group.access);
    expect(balances.currencies).toHaveLength(1);
    expect(balances.currencies[0].currency).toBe("EUR");
    const byId = Object.fromEntries(
      balances.currencies[0].balances.map((balance) => [
        balance.participantId,
        balance.amount,
      ]),
    );
    expect(byId[group.ownerParticipantId]).toBe(5060n);
    expect(byId[blaise]).toBe(-5060n);
  });

  it("requires an exchange rate for a foreign currency", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor, {
      currencyMode: "converted",
      baseCurrency: "EUR",
    });

    await expect(
      createExpense(group.access, {
        description: "No rate",
        notes: "",
        category: "",
        amount: "1000",
        currency: "USD",
        exchangeRate: "",
        expenseDate: isoToday(),
        payers: [{ participantId: group.ownerParticipantId, amount: "1000" }],
        splitMethod: "equal",
        splitEntries: [{ participantId: group.ownerParticipantId }],
      }),
    ).rejects.toThrow(/exchange rate is required/);
  });
});

describe("separate-currency groups", () => {
  it("keeps a balance per currency", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor, { currencyMode: "separate" });
    const blaise = await addTestParticipant(group.groupId, "Blaise");

    for (const [currency, amount] of [
      ["EUR", "1000"],
      ["JPY", "2000"],
    ] as const) {
      await createExpense(group.access, {
        description: `Spend in ${currency}`,
        notes: "",
        category: "",
        amount,
        currency,
        exchangeRate: "",
        expenseDate: isoToday(),
        payers: [{ participantId: group.ownerParticipantId, amount }],
        splitMethod: "equal",
        splitEntries: [
          { participantId: group.ownerParticipantId },
          { participantId: blaise },
        ],
      });
    }

    const balances = await loadGroupBalances(group.access);
    expect(balances.currencies.map((entry) => entry.currency)).toEqual([
      "EUR",
      "JPY",
    ]);
    for (const entry of balances.currencies) {
      expect(balancesSumToZero(entry.balances)).toBe(true);
    }
  });
});

describe("settlements", () => {
  it("moves balances without counting as spending", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor);
    const blaise = await addTestParticipant(group.groupId, "Blaise");

    await createExpense(group.access, {
      description: "Lunch",
      notes: "",
      category: "",
      amount: "2000",
      currency: "EUR",
      exchangeRate: "",
      expenseDate: isoToday(),
      payers: [{ participantId: group.ownerParticipantId, amount: "2000" }],
      splitMethod: "equal",
      splitEntries: [
        { participantId: group.ownerParticipantId },
        { participantId: blaise },
      ],
    });

    const before = await loadGroupBalances(group.access);
    expect(before.totalSpend.get("EUR")).toBe(2000n);

    await createSettlement(group.access, {
      fromParticipantId: blaise,
      toParticipantId: group.ownerParticipantId,
      amount: "1000",
      currency: "EUR",
      exchangeRate: "",
      settledOn: isoToday(),
      notes: "Paid back",
    });

    const after = await loadGroupBalances(group.access);
    const eur = after.currencies.find((entry) => entry.currency === "EUR")!;
    expect(eur.balances.every((balance) => balance.amount === 0n)).toBe(true);
    // The settlement did not inflate spending.
    expect(after.totalSpend.get("EUR")).toBe(2000n);
  });

  /**
   * The hint over the settle screen's method tiles. It is a count over a
   * free-text column, which is exactly the kind of thing a unit test cannot
   * answer: what the group has actually done.
   */
  describe("the method a group usually pays by", () => {
    const repay = async (
      group: Awaited<ReturnType<typeof createTestGroup>>,
      from: string,
      paymentMethod: string,
    ) =>
      createSettlement(group.access, {
        fromParticipantId: from,
        toParticipantId: group.ownerParticipantId,
        amount: "100",
        currency: "EUR",
        exchangeRate: "",
        settledOn: isoToday(),
        notes: "",
        paymentMethod,
      });

    it("says nothing until the group has paid each other back", async () => {
      const actor = await createTestUser();
      const group = await createTestGroup(actor);

      expect(await mostUsedPaymentMethod(group.groupId)).toBeNull();
    });

    it("names the one used most, not the one used last", async () => {
      const actor = await createTestUser();
      const group = await createTestGroup(actor);
      const blaise = await addTestParticipant(group.groupId, "Blaise");

      await repay(group, blaise, "TWINT");
      await repay(group, blaise, "TWINT");
      await repay(group, blaise, "Cash");

      expect(await mostUsedPaymentMethod(group.groupId)).toBe("TWINT");
    });

    it("ignores repayments recorded with no method at all", async () => {
      const actor = await createTestUser();
      const group = await createTestGroup(actor);
      const blaise = await addTestParticipant(group.groupId, "Blaise");

      await repay(group, blaise, "");
      await repay(group, blaise, "");
      await repay(group, blaise, "Revolut");

      // Otherwise the commonest answer in most groups is "nothing", and the
      // hint would be a blank chip.
      expect(await mostUsedPaymentMethod(group.groupId)).toBe("Revolut");
    });

    it("forgets a repayment that has been deleted", async () => {
      const actor = await createTestUser();
      const group = await createTestGroup(actor);
      const blaise = await addTestParticipant(group.groupId, "Blaise");

      const wrong = await repay(group, blaise, "Poker chips");
      await repay(group, blaise, "Cash");
      await deleteSettlement(group.access, wrong);

      expect(await mostUsedPaymentMethod(group.groupId)).toBe("Cash");
    });

    it("keeps one group's habit out of another's", async () => {
      const actor = await createTestUser();
      const flat = await createTestGroup(actor);
      const trip = await createTestGroup(actor);
      const blaise = await addTestParticipant(flat.groupId, "Blaise");
      const chloe = await addTestParticipant(trip.groupId, "Chloé");

      await repay(flat, blaise, "TWINT");
      await repay(trip, chloe, "Cash");

      expect(await mostUsedPaymentMethod(flat.groupId)).toBe("TWINT");
      expect(await mostUsedPaymentMethod(trip.groupId)).toBe("Cash");
    });
  });
});

describe("soft deletion", () => {
  it("excludes a deleted expense from balances and listings", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor);
    const blaise = await addTestParticipant(group.groupId, "Blaise");

    const expenseId = await createExpense(group.access, {
      description: "Mistake",
      notes: "",
      category: "",
      amount: "5000",
      currency: "EUR",
      exchangeRate: "",
      expenseDate: isoToday(),
      payers: [{ participantId: group.ownerParticipantId, amount: "5000" }],
      splitMethod: "equal",
      splitEntries: [
        { participantId: group.ownerParticipantId },
        { participantId: blaise },
      ],
    });

    await deleteExpense(group.access, expenseId);

    expect(await listExpenses(group.groupId)).toHaveLength(0);

    const balances = await loadGroupBalances(group.access);
    for (const entry of balances.currencies) {
      expect(entry.balances.every((balance) => balance.amount === 0n)).toBe(
        true,
      );
    }

    // The row is still there — deletion is soft, so history survives.
    const db = getDb();
    const [row] = await db
      .select()
      .from(expenses)
      .where(eq(expenses.id, expenseId));
    expect(row.deletedAt).not.toBeNull();
  });
});

/**
 * Undo, from the server's side.
 *
 * The toast's Undo is only honest if a restore really does put the group back
 * where it was, so what is checked here is the group and not the row: the
 * expense in its listing, the balances to the cent, and the trail saying both
 * things happened.
 */
describe("restoring what was deleted", () => {
  async function groupWithExpense() {
    const actor = await createTestUser();
    const group = await createTestGroup(actor);
    const blaise = await addTestParticipant(group.groupId, "Blaise");

    const expenseId = await createExpense(group.access, {
      description: "Dinner",
      notes: "",
      category: "",
      amount: "5000",
      currency: "EUR",
      exchangeRate: "",
      expenseDate: isoToday(),
      payers: [{ participantId: group.ownerParticipantId, amount: "5000" }],
      splitMethod: "equal",
      splitEntries: [
        { participantId: group.ownerParticipantId },
        { participantId: blaise },
      ],
    });

    return { group, blaise, expenseId };
  }

  it("puts an expense back in the listing and the balances", async () => {
    const { group, expenseId } = await groupWithExpense();
    const before = await loadGroupBalances(group.access);

    await deleteExpense(group.access, expenseId);
    await restoreExpense(group.access, expenseId);

    expect(await listExpenses(group.groupId)).toHaveLength(1);

    // The shares were never touched, so the balances come back identical
    // rather than merely close.
    const after = await loadGroupBalances(group.access);
    expect(after.totalSpend.get("EUR")).toBe(before.totalSpend.get("EUR"));
    for (const entry of after.currencies) {
      const was = before.currencies.find(
        (candidate) => candidate.currency === entry.currency,
      )!;
      expect(entry.balances).toEqual(was.balances);
    }
  });

  it("records the deletion and the restore, in that order", async () => {
    const { group, expenseId } = await groupWithExpense();

    await deleteExpense(group.access, expenseId);
    await restoreExpense(group.access, expenseId);

    const db = getDb();
    const events = await db
      .select({ action: activityEvents.action })
      .from(activityEvents)
      .where(
        and(
          eq(activityEvents.groupId, group.groupId),
          eq(activityEvents.entityId, expenseId),
        ),
      )
      .orderBy(activityEvents.createdAt);

    expect(events.map((event) => event.action)).toEqual([
      "expense.created",
      "expense.deleted",
      "expense.restored",
    ]);
  });

  /**
   * The guard that makes Undo safe to press twice. A restore only ever clears
   * a deletion, so a second one — a double tap, a request the network sent
   * again — finds nothing to clear and refuses rather than writing a second
   * event about an expense that never left.
   */
  it("refuses to restore an expense that is not deleted", async () => {
    const { group, expenseId } = await groupWithExpense();

    await expect(restoreExpense(group.access, expenseId)).rejects.toThrow(
      AuthorizationError,
    );

    await deleteExpense(group.access, expenseId);
    await restoreExpense(group.access, expenseId);
    await expect(restoreExpense(group.access, expenseId)).rejects.toThrow(
      AuthorizationError,
    );
  });

  it("will not restore an expense belonging to another group", async () => {
    const { group, expenseId } = await groupWithExpense();
    await deleteExpense(group.access, expenseId);

    const stranger = await createTestUser();
    const theirGroup = await createTestGroup(stranger);

    await expect(restoreExpense(theirGroup.access, expenseId)).rejects.toThrow(
      AuthorizationError,
    );

    // And it is still deleted, not quietly resurrected into the wrong group.
    expect(await listExpenses(group.groupId)).toHaveLength(0);
  });

  it("puts a repayment back on both sides of it", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor);
    const blaise = await addTestParticipant(group.groupId, "Blaise");

    await createExpense(group.access, {
      description: "Dinner",
      notes: "",
      category: "",
      amount: "2000",
      currency: "EUR",
      exchangeRate: "",
      expenseDate: isoToday(),
      payers: [{ participantId: group.ownerParticipantId, amount: "2000" }],
      splitMethod: "equal",
      splitEntries: [
        { participantId: group.ownerParticipantId },
        { participantId: blaise },
      ],
    });
    const settlementId = await createSettlement(group.access, {
      fromParticipantId: blaise,
      toParticipantId: group.ownerParticipantId,
      amount: "1000",
      currency: "EUR",
      exchangeRate: "",
      settledOn: isoToday(),
      notes: "Paid back",
    });

    await deleteSettlement(group.access, settlementId);
    // Deleted, the repayment stops squaring them.
    const owing = await loadGroupBalances(group.access);
    expect(
      owing.currencies
        .find((entry) => entry.currency === "EUR")!
        .balances.every((balance) => balance.amount === 0n),
    ).toBe(false);

    await restoreSettlement(group.access, settlementId);

    expect(await listSettlements(group.groupId)).toHaveLength(1);
    const square = await loadGroupBalances(group.access);
    expect(
      square.currencies
        .find((entry) => entry.currency === "EUR")!
        .balances.every((balance) => balance.amount === 0n),
    ).toBe(true);
    // A repayment is not spending, restored any more than created.
    expect(square.totalSpend.get("EUR")).toBe(2000n);
  });

  it("refuses to restore a repayment that is not deleted", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor);
    const blaise = await addTestParticipant(group.groupId, "Blaise");

    const settlementId = await createSettlement(group.access, {
      fromParticipantId: blaise,
      toParticipantId: group.ownerParticipantId,
      amount: "1000",
      currency: "EUR",
      exchangeRate: "",
      settledOn: isoToday(),
      notes: "",
    });

    await expect(restoreSettlement(group.access, settlementId)).rejects.toThrow(
      AuthorizationError,
    );
  });
});

describe("paging a long list", () => {
  /**
   * Rows written in one statement, which is what an import does.
   *
   * They therefore share a `created_at` to the microsecond — Postgres' `now()`
   * is the transaction's clock, not the statement's — and several share a
   * date. That is the arrangement keyset paging has to survive, and the one
   * `LIMIT`/`OFFSET` cannot: with nothing left to break the tie, the database
   * is free to return them in a different order per query, and a page boundary
   * then lands somewhere different each time.
   */
  async function fillGroup(groupId: string, count: number): Promise<void> {
    const db = getDb();
    await db.insert(expenses).values(
      Array.from({ length: count }, (_, index) => ({
        groupId,
        description: `Row ${index}`,
        amount: 1000n,
        currency: "EUR",
        splitMethod: "equal" as const,
        // Two dates only, so most of the list ties on both date and clock and
        // is separated by nothing but the id.
        expenseDate: index < count / 2 ? "2019-07-02" : "2022-03-04",
        createdByActorType: "user" as const,
      })),
    );
  }

  /** Walks the whole list a page at a time, as the screen does. */
  async function pageThrough(groupId: string, size: number): Promise<string[]> {
    const seen: string[] = [];
    let cursor: ListCursor | null = null;

    for (;;) {
      const page = await listExpenses(groupId, { limit: size, before: cursor });
      seen.push(...page.map((expense) => expense.id));
      if (page.length < size) return seen;

      const last = page[page.length - 1];
      // Through the wire format, not around it: an encoding that cannot carry
      // the key exactly is the failure this is looking for.
      cursor = decodeCursor(
        encodeCursor({
          date: last.expenseDate,
          time: last.cursorKey,
          id: last.id,
        }),
      );
      expect(cursor).not.toBeNull();
    }
  }

  it("hands out every row exactly once, in the order one query would", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor);
    await fillGroup(group.groupId, 25);

    const whole = await listExpenses(group.groupId, { limit: 1000 });
    const paged = await pageThrough(group.groupId, 7);

    expect(paged).toHaveLength(25);
    expect(new Set(paged).size).toBe(25);
    expect(paged).toEqual(whole.map((expense) => expense.id));
  });

  it("ends on the boundary rather than one page past it", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor);
    await fillGroup(group.groupId, 20);

    // A page size that divides the list exactly is where an off-by-one shows
    // up: the last full page must still be followed by an empty one.
    expect(await pageThrough(group.groupId, 10)).toHaveLength(20);
  });

  it("carries a microsecond clock through the cursor without rounding it", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor);
    const db = getDb();

    // Same date, same millisecond, different microseconds — a cursor that went
    // through a JavaScript Date would round down and skip the second row.
    await db.insert(expenses).values(
      [".123456", ".123999"].map((fraction, index) => ({
        groupId: group.groupId,
        description: `Row ${index}`,
        amount: 1000n,
        currency: "EUR",
        splitMethod: "equal" as const,
        expenseDate: "2019-07-02",
        createdByActorType: "user" as const,
        createdAt: new Date(`2019-07-02T10:00:00${fraction}Z`),
      })),
    );

    // Written as text so the microseconds survive the driver as well.
    await db.execute(sql`
      UPDATE ${expenses}
      SET created_at = '2019-07-02 10:00:00.123456+00'
      WHERE ${expenses.description} = 'Row 0'
    `);
    await db.execute(sql`
      UPDATE ${expenses}
      SET created_at = '2019-07-02 10:00:00.123999+00'
      WHERE ${expenses.description} = 'Row 1'
    `);

    expect(await pageThrough(group.groupId, 1)).toHaveLength(2);
  });
});

describe("receipts in a list", () => {
  it("counts each expense's own live receipts", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor);
    const db = getDb();
    const [kept, dropped, bare] = await db
      .insert(expenses)
      .values(
        ["Kept", "Dropped", "Bare"].map((description) => ({
          groupId: group.groupId,
          description,
          amount: 1000n,
          currency: "EUR",
          splitMethod: "equal" as const,
          expenseDate: "2026-08-13",
          createdByActorType: "user" as const,
        })),
      )
      .returning({ id: expenses.id });

    const receipt = (expenseId: string, deletedAt: Date | null) => ({
      groupId: group.groupId,
      expenseId,
      storageKey: randomUUID(),
      fileName: "receipt.jpg",
      contentType: "image/jpeg",
      byteSize: 1024n,
      checksum: "x",
      deletedAt,
    });
    await db
      .insert(attachments)
      .values([
        receipt(kept.id, null),
        receipt(kept.id, null),
        receipt(dropped.id, new Date()),
      ]);

    // Counted by a subquery in the select list, this was 0 for every row:
    // the subquery's `id` was the attachment's, not the expense's.
    const counts = Object.fromEntries(
      (await listExpenses(group.groupId)).map((expense) => [
        expense.id,
        expense.attachmentCount,
      ]),
    );
    expect(counts).toEqual({ [kept.id]: 2, [dropped.id]: 0, [bare.id]: 0 });
  });
});

describe("the category and subcategory pair", () => {
  /**
   * The column is plain nullable text, so the guarantee that a pair is
   * coherent is the service layer's, not the database's. These check it holds
   * where it actually matters: on the way in, and on the way back out.
   */
  const base = (group: Awaited<ReturnType<typeof createTestGroup>>) => ({
    description: "Electricity August",
    notes: "",
    amount: "8700",
    currency: "EUR",
    exchangeRate: "",
    expenseDate: isoToday(),
    payers: [{ participantId: group.ownerParticipantId, amount: "8700" }],
    splitMethod: "equal" as const,
    splitEntries: [{ participantId: group.ownerParticipantId }],
  });

  it("stores both halves, and hands them back", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor);

    const expenseId = await createExpense(group.access, {
      ...base(group),
      category: "home",
      subcategory: "electricity",
    });

    const [row] = await getDb()
      .select({
        category: expenses.category,
        subcategory: expenses.subcategory,
      })
      .from(expenses)
      .where(eq(expenses.id, expenseId));

    // Stable IDs, never the translated labels a French reader would see.
    expect(row).toEqual({ category: "home", subcategory: "electricity" });
  });

  it("accepts a category with no subcategory at all", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor);

    const expenseId = await createExpense(group.access, {
      ...base(group),
      category: "home",
    });

    const [row] = await getDb()
      .select({ subcategory: expenses.subcategory })
      .from(expenses)
      .where(eq(expenses.id, expenseId));

    // Complete, not half-entered.
    expect(row.subcategory).toBeNull();
  });

  /*
   * A mismatched pair is refused by `expenseInputSchema`, which is where the
   * rule lives and where `schemas.test.ts` pins it down — every caller that
   * reaches this service (the actions, the API route, the recurring
   * generator) parses through it first. The test that used to sit here asked
   * the service to refuse one directly, which it never did and does not need
   * to; it only ever passed as long as nothing ran it.
   */

  it("clears the subcategory when an edit changes the category", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor);

    const expenseId = await createExpense(group.access, {
      ...base(group),
      category: "transport",
      subcategory: "fuel",
    });

    // The picker clears the child before it ever reaches here; this is the
    // same entry saved again under a different parent.
    await updateExpense(group.access, expenseId, {
      ...base(group),
      category: "restaurants",
    });

    const [row] = await getDb()
      .select({
        category: expenses.category,
        subcategory: expenses.subcategory,
      })
      .from(expenses)
      .where(eq(expenses.id, expenseId));

    expect(row).toEqual({ category: "restaurants", subcategory: null });
  });
});

/**
 * Replaying an entry that was queued offline.
 *
 * The queue's whole risk is here. A device that lost its connection mid-write
 * cannot tell a request that never arrived from one that arrived and whose
 * answer was lost, so it sends again — and if the second send writes a second
 * expense, the group's balances are wrong by the price of a dinner and nobody
 * can see why. These run against real PostgreSQL because the guarantee is a
 * unique index, and a unique index is not something a mock can be wrong about.
 */
describe("offline replay", () => {
  const dinner = (group: Awaited<ReturnType<typeof createTestGroup>>) => ({
    description: "Dinner",
    notes: "",
    category: "Food",
    amount: "3000",
    currency: "EUR",
    exchangeRate: "",
    expenseDate: isoToday(),
    payers: [{ participantId: group.ownerParticipantId, amount: "3000" }],
    splitMethod: "equal" as const,
    splitEntries: [{ participantId: group.ownerParticipantId }],
  });

  it("writes one expense however many times the same key arrives", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor);
    const clientKey = randomUUID();

    const first = await createExpense(group.access, dinner(group), {
      clientKey,
    });
    const second = await createExpense(group.access, dinner(group), {
      clientKey,
    });
    const third = await createExpense(group.access, dinner(group), {
      clientKey,
    });

    expect(second).toBe(first);
    expect(third).toBe(first);

    const rows = await getDb()
      .select()
      .from(expenses)
      .where(eq(expenses.groupId, group.groupId));
    expect(rows).toHaveLength(1);
  });

  it("leaves the balances alone on a replay", async () => {
    // The reason the count above matters. A second copy would show up here as
    // €30 that nobody spent, split between people who never agreed to it.
    const actor = await createTestUser();
    const group = await createTestGroup(actor);
    const other = await addTestParticipant(group.groupId, "Blaise");
    const clientKey = randomUUID();

    const input = {
      ...dinner(group),
      splitEntries: [
        { participantId: group.ownerParticipantId },
        { participantId: other },
      ],
    };

    await createExpense(group.access, input, { clientKey });
    const after = await loadGroupBalances(group.access);
    await createExpense(group.access, input, { clientKey });
    const afterReplay = await loadGroupBalances(group.access);

    expect(afterReplay.currencies).toEqual(after.currencies);
  });

  it("writes both when two identical expenses carry different keys", async () => {
    // The case a content hash would get wrong, and the reason the key is
    // minted by the client rather than derived from the row. Two identical
    // €3 coffees on one afternoon are two expenses.
    const actor = await createTestUser();
    const group = await createTestGroup(actor);

    const first = await createExpense(group.access, dinner(group), {
      clientKey: randomUUID(),
    });
    const second = await createExpense(group.access, dinner(group), {
      clientKey: randomUUID(),
    });

    expect(second).not.toBe(first);
    const rows = await getDb()
      .select()
      .from(expenses)
      .where(eq(expenses.groupId, group.groupId));
    expect(rows).toHaveLength(2);
  });

  it("writes one expense when two replays race each other", async () => {
    // Two tabs waking on the same reconnect. Neither sees the other's key
    // before writing, so both get past the lookup and the unique index is the
    // only thing between them and a duplicate.
    const actor = await createTestUser();
    const group = await createTestGroup(actor);
    const clientKey = randomUUID();

    const [first, second] = await Promise.all([
      createExpense(group.access, dinner(group), { clientKey }),
      createExpense(group.access, dinner(group), { clientKey }),
    ]);

    expect(second).toBe(first);
    const rows = await getDb()
      .select()
      .from(expenses)
      .where(eq(expenses.groupId, group.groupId));
    expect(rows).toHaveLength(1);
  });

  it("does not resurrect an entry that was deleted after it was written", async () => {
    // A replay arriving after somebody removed the entry. The key is spent, so
    // it answers with the id it already made and adds nothing — the deletion
    // was a decision by a person who could see what they were removing, and a
    // retry from a phone is not a reason to overturn it.
    const actor = await createTestUser();
    const group = await createTestGroup(actor);
    const clientKey = randomUUID();

    const expenseId = await createExpense(group.access, dinner(group), {
      clientKey,
    });
    await deleteExpense(group.access, expenseId);

    const replayed = await createExpense(group.access, dinner(group), {
      clientKey,
    });

    expect(replayed).toBe(expenseId);
    const rows = await getDb()
      .select()
      .from(expenses)
      .where(eq(expenses.groupId, group.groupId));
    expect(rows).toHaveLength(1);
    expect(rows[0].deletedAt).not.toBeNull();
  });

  it("keeps one group's keys out of another's", async () => {
    // The index is on (group, key), not on the key alone: two devices are
    // free to mint the same value, and a group must never be able to swallow
    // another group's expense by colliding with it.
    const actor = await createTestUser();
    const first = await createTestGroup(actor);
    const second = await createTestGroup(actor);
    const clientKey = randomUUID();

    const a = await createExpense(first.access, dinner(first), { clientKey });
    const b = await createExpense(second.access, dinner(second), { clientKey });

    expect(b).not.toBe(a);
  });

  it("writes an ordinary expense when no key is offered at all", async () => {
    // Every caller that is not the queue — the form online, an import, the
    // recurring generator — passes nothing, and must go on behaving exactly as
    // it did before any of this existed.
    const actor = await createTestUser();
    const group = await createTestGroup(actor);

    const first = await createExpense(group.access, dinner(group));
    const second = await createExpense(group.access, dinner(group));

    expect(second).not.toBe(first);
  });
});

/**
 * The fixtures the repayment tests below share: a lunch Seb paid for and split
 * with Blaise, which leaves Blaise owing exactly the repayment that follows.
 */
async function lunchOwedByBlaise() {
  const actor = await createTestUser({ name: "Seb" });
  const group = await createTestGroup(actor);
  const blaise = await addTestParticipant(group.groupId, "Blaise");

  const lunch = {
    description: "Lunch",
    notes: "",
    category: "",
    amount: "5000",
    currency: "EUR",
    exchangeRate: "",
    expenseDate: isoToday(),
    payers: [{ participantId: group.ownerParticipantId, amount: "5000" }],
    splitMethod: "equal" as const,
    splitEntries: [
      { participantId: group.ownerParticipantId },
      { participantId: blaise },
    ],
  };
  const repayment = {
    fromParticipantId: blaise,
    toParticipantId: group.ownerParticipantId,
    amount: "2500",
    currency: "EUR",
    exchangeRate: "",
    settledOn: isoToday(),
    notes: "",
    paymentMethod: "TWINT",
  };

  return { group, blaise, lunch, repayment };
}

function liveSettlements(groupId: string) {
  return getDb()
    .select()
    .from(settlements)
    .where(
      and(eq(settlements.groupId, groupId), isNull(settlements.deletedAt)),
    );
}

function liveExpenses(groupId: string) {
  return getDb()
    .select()
    .from(expenses)
    .where(and(eq(expenses.groupId, groupId), isNull(expenses.deletedAt)));
}

/**
 * A repayment sent twice.
 *
 * The expense's guarantee above, by the same mechanism, for the entry where a
 * duplicate costs most. A second copy of a repayment does not overstate a
 * total: it pays the debt again and leaves the debtor in credit. And the
 * button is pressed at exactly the moment money has changed hands — often
 * twice, often on a phone whose answer does not make it back.
 */
describe("a repayment sent twice", () => {
  it("writes one repayment however many times the same key arrives", async () => {
    const { group, repayment } = await lunchOwedByBlaise();
    const clientKey = randomUUID();

    const first = await createSettlement(group.access, repayment, {
      clientKey,
    });
    const second = await createSettlement(group.access, repayment, {
      clientKey,
    });

    expect(second).toBe(first);
    expect(await liveSettlements(group.groupId)).toHaveLength(1);
  });

  it("writes one repayment when two presses race each other", async () => {
    // A double tap, or a retry fired while the first request was still in
    // flight. Neither sees the other's key before writing, so both get past
    // the lookup and the unique index is all that stands between them.
    const { group, repayment } = await lunchOwedByBlaise();
    const clientKey = randomUUID();

    const [first, second] = await Promise.all([
      createSettlement(group.access, repayment, { clientKey }),
      createSettlement(group.access, repayment, { clientKey }),
    ]);

    expect(second).toBe(first);
    expect(await liveSettlements(group.groupId)).toHaveLength(1);
  });

  it("leaves the debt paid once, not twice", async () => {
    // What the count above is protecting. A second copy would show up here as
    // Blaise being owed €25 he never lent anybody.
    const { group, lunch, repayment } = await lunchOwedByBlaise();
    await createExpense(group.access, lunch);
    const clientKey = randomUUID();

    await createSettlement(group.access, repayment, { clientKey });
    await createSettlement(group.access, repayment, { clientKey });

    const balances = await loadGroupBalances(group.access);
    const eur = balances.currencies.find((entry) => entry.currency === "EUR")!;
    expect(eur.balances.every((balance) => balance.amount === 0n)).toBe(true);
  });

  it("writes both when two identical repayments carry different keys", async () => {
    // Paying somebody back in two instalments of the same amount is two
    // repayments, which is why the key is minted rather than derived.
    const { group, repayment } = await lunchOwedByBlaise();

    const first = await createSettlement(group.access, repayment, {
      clientKey: randomUUID(),
    });
    const second = await createSettlement(group.access, repayment, {
      clientKey: randomUUID(),
    });

    expect(second).not.toBe(first);
    expect(await liveSettlements(group.groupId)).toHaveLength(2);
  });

  it("does not resurrect a repayment that was deleted after it was written", async () => {
    const { group, repayment } = await lunchOwedByBlaise();
    const clientKey = randomUUID();

    const settlementId = await createSettlement(group.access, repayment, {
      clientKey,
    });
    await deleteSettlement(group.access, settlementId);

    const replayed = await createSettlement(group.access, repayment, {
      clientKey,
    });

    expect(replayed).toBe(settlementId);
    expect(await liveSettlements(group.groupId)).toHaveLength(0);
  });

  it("treats a key an expense has spent the way the expense path treats one a repayment has", async () => {
    // One index over both kinds, on the group and the key alone, so a key is
    // spent on whatever it wrote first. A write of the other kind under it
    // writes nothing and is refused — in either direction, identically — and
    // never answers with the other kind's id, which would point a client at a
    // row that is not there.
    const { group, lunch, repayment } = await lunchOwedByBlaise();

    const spentOnExpense = randomUUID();
    await createExpense(group.access, lunch, { clientKey: spentOnExpense });
    await expect(
      createSettlement(group.access, repayment, { clientKey: spentOnExpense }),
    ).rejects.toSatisfy(isUniqueViolation);
    expect(await liveSettlements(group.groupId)).toHaveLength(0);

    const spentOnRepayment = randomUUID();
    await createSettlement(group.access, repayment, {
      clientKey: spentOnRepayment,
    });
    await expect(
      createExpense(group.access, lunch, { clientKey: spentOnRepayment }),
    ).rejects.toSatisfy(isUniqueViolation);
    expect(await liveExpenses(group.groupId)).toHaveLength(1);
  });
});

/**
 * A repayment taken back from its toast, then recorded again.
 *
 * The toast's Undo is the repayment's ordinary deletion, so this is the order
 * those calls arrive in when somebody records the wrong person, presses Undo,
 * and records the right one: each recording under a key of its own, because
 * the first key is spent for good — deletion included — and sending it again
 * would hand back the repayment just taken back and write nothing.
 */
describe("a repayment taken back from its toast", () => {
  it("puts the debt back as it was", async () => {
    const { group, lunch, repayment } = await lunchOwedByBlaise();
    await createExpense(group.access, lunch);
    const before = await loadGroupBalances(group.access);

    const settlementId = await createSettlement(group.access, repayment, {
      clientKey: randomUUID(),
    });
    await deleteSettlement(group.access, settlementId);

    const after = await loadGroupBalances(group.access);
    expect(after.currencies).toEqual(before.currencies);
    expect(await liveSettlements(group.groupId)).toHaveLength(0);
  });

  it("records the next one, and leaves the debt paid once", async () => {
    const { group, lunch, repayment } = await lunchOwedByBlaise();
    await createExpense(group.access, lunch);

    const first = await createSettlement(group.access, repayment, {
      clientKey: randomUUID(),
    });
    await deleteSettlement(group.access, first);
    const second = await createSettlement(group.access, repayment, {
      clientKey: randomUUID(),
    });

    expect(second).not.toBe(first);
    const live = await liveSettlements(group.groupId);
    expect(live.map((row) => row.id)).toEqual([second]);
    const balances = await loadGroupBalances(group.access);
    const eur = balances.currencies.find((entry) => entry.currency === "EUR")!;
    expect(eur.balances.every((balance) => balance.amount === 0n)).toBe(true);
  });

  it("says in Activity that it was recorded and deleted, and offers it back", async () => {
    const { group, repayment } = await lunchOwedByBlaise();
    const settlementId = await createSettlement(group.access, repayment, {
      clientKey: randomUUID(),
    });
    await deleteSettlement(group.access, settlementId);

    const entries = await listGroupActivity(group.groupId, { limit: 100 });
    const actions = entries
      .filter((entry) => entry.entityId === settlementId)
      .map((entry) => entry.action);
    expect(actions.sort()).toEqual([
      "settlement.created",
      "settlement.deleted",
    ]);
    expect((await findRestorableDeletions(group.access, entries)).size).toBe(1);
  });
});

/**
 * Changing an entry's kind, sent twice.
 *
 * The move writes one row and removes another, and it used to do them in two
 * commits. A double submit then left two repayments behind and an error: the
 * second call's create had committed before its delete found the expense
 * already gone. It is one transaction now, under the form's key.
 */
describe("changing an entry's kind", () => {
  it("leaves one repayment and no expense when the same move arrives twice", async () => {
    const { group, lunch, repayment } = await lunchOwedByBlaise();
    const expenseId = await createExpense(group.access, lunch);
    const clientKey = randomUUID();

    const first = await convertExpenseToSettlement(
      group.access,
      expenseId,
      repayment,
      { clientKey },
    );
    const second = await convertExpenseToSettlement(
      group.access,
      expenseId,
      repayment,
      { clientKey },
    );

    expect(second).toBe(first);
    expect(await liveSettlements(group.groupId)).toHaveLength(1);
    expect(await liveExpenses(group.groupId)).toHaveLength(0);
  });

  it("leaves one repayment when the two moves race each other", async () => {
    const { group, lunch, repayment } = await lunchOwedByBlaise();
    const expenseId = await createExpense(group.access, lunch);
    const clientKey = randomUUID();

    const [first, second] = await Promise.all([
      convertExpenseToSettlement(group.access, expenseId, repayment, {
        clientKey,
      }),
      convertExpenseToSettlement(group.access, expenseId, repayment, {
        clientKey,
      }),
    ]);

    expect(second).toBe(first);
    expect(await liveSettlements(group.groupId)).toHaveLength(1);
    expect(await liveExpenses(group.groupId)).toHaveLength(0);
  });

  it("leaves one expense and no repayment when the reverse move arrives twice", async () => {
    const { group, lunch, repayment } = await lunchOwedByBlaise();
    const settlementId = await createSettlement(group.access, repayment);
    const clientKey = randomUUID();

    const first = await convertSettlementToExpense(
      group.access,
      settlementId,
      lunch,
      { clientKey },
    );
    const second = await convertSettlementToExpense(
      group.access,
      settlementId,
      lunch,
      { clientKey },
    );

    expect(second).toBe(first);
    expect(await liveExpenses(group.groupId)).toHaveLength(1);
    expect(await liveSettlements(group.groupId)).toHaveLength(0);
  });

  it("leaves one expense when the two reverse moves race each other", async () => {
    const { group, lunch, repayment } = await lunchOwedByBlaise();
    const settlementId = await createSettlement(group.access, repayment);
    const clientKey = randomUUID();

    const [first, second] = await Promise.all([
      convertSettlementToExpense(group.access, settlementId, lunch, {
        clientKey,
      }),
      convertSettlementToExpense(group.access, settlementId, lunch, {
        clientKey,
      }),
    ]);

    expect(second).toBe(first);
    expect(await liveExpenses(group.groupId)).toHaveLength(1);
    expect(await liveSettlements(group.groupId)).toHaveLength(0);
  });

  it("writes nothing when the entry it would replace cannot be removed", async () => {
    // The half that used to be left behind. A create that committed before its
    // delete failed was a repayment nobody asked for; in one transaction the
    // failed removal takes the new row down with it.
    const { group, repayment } = await lunchOwedByBlaise();

    await expect(
      convertExpenseToSettlement(group.access, randomUUID(), repayment, {
        clientKey: randomUUID(),
      }),
    ).rejects.toBeInstanceOf(AuthorizationError);

    expect(await liveSettlements(group.groupId)).toHaveLength(0);
  });

  /*
   * Somebody corrects an expense while somebody else is turning the copy they
   * opened into a repayment. The move used to go through, at the old amount,
   * and the correction left with the row it had been made on.
   */
  it("refuses to replace an expense somebody has changed since", async () => {
    const { group, lunch, repayment } = await lunchOwedByBlaise();
    const expenseId = await createExpense(group.access, lunch);
    const opened = (await getExpense(group.groupId, expenseId))!.version;
    await updateExpense(group.access, expenseId, {
      ...lunch,
      description: "Lunch, corrected",
    });

    await expect(
      convertExpenseToSettlement(group.access, expenseId, repayment, {
        clientKey: randomUUID(),
        expectedVersion: opened,
      }),
    ).rejects.toBeInstanceOf(EditConflictError);

    expect(await liveSettlements(group.groupId)).toHaveLength(0);
    const kept = (await getExpense(group.groupId, expenseId))!;
    expect(kept.description).toBe("Lunch, corrected");

    // From the copy as it now stands, the same move is an ordinary one.
    await convertExpenseToSettlement(group.access, expenseId, repayment, {
      expectedVersion: kept.version,
    });
    expect(await liveExpenses(group.groupId)).toHaveLength(0);
    expect(await liveSettlements(group.groupId)).toHaveLength(1);
  });

  it("refuses to replace a repayment somebody has changed since", async () => {
    const { group, lunch, repayment } = await lunchOwedByBlaise();
    const settlementId = await createSettlement(group.access, repayment);
    const opened = (await getSettlement(group.groupId, settlementId))!.version;
    await updateSettlement(group.access, settlementId, {
      ...repayment,
      notes: "Corrected",
    });

    await expect(
      convertSettlementToExpense(group.access, settlementId, lunch, {
        clientKey: randomUUID(),
        expectedVersion: opened,
      }),
    ).rejects.toBeInstanceOf(EditConflictError);

    expect(await liveExpenses(group.groupId)).toHaveLength(0);
    expect(await liveSettlements(group.groupId)).toHaveLength(1);
  });

  /*
   * The old row's deletion is on the Activity screen like any other, and that
   * screen offers deletions back. This one it must not: putting the expense
   * back beside the repayment that replaced it would count the money twice.
   * The deletion names its replacement, which is how the screen tells.
   */
  it("does not offer the expense it replaced back from Activity", async () => {
    const { group, lunch, repayment } = await lunchOwedByBlaise();
    const expenseId = await createExpense(group.access, lunch);

    const settlementId = await convertExpenseToSettlement(
      group.access,
      expenseId,
      repayment,
      { clientKey: randomUUID() },
    );

    // The rows as written: the deletion is its own row, and says what
    // replaced it. The screen reads them folded, which leaves no deletion
    // to offer at all, so both are held to the same answer.
    const entries = await listGroupActivity(group.groupId, {
      limit: 100,
      raw: true,
    });
    const deletion = entries.find(
      (entry) =>
        entry.action === "expense.deleted" && entry.entityId === expenseId,
    );
    expect(deletion?.metadata).toMatchObject({ replacedBy: settlementId });
    expect(await findRestorableDeletions(group.access, entries)).toEqual(
      new Set(),
    );
    const folded = await listGroupActivity(group.groupId, { limit: 100 });
    expect(await findRestorableDeletions(group.access, folded)).toEqual(
      new Set(),
    );
  });

  it("does not offer the repayment it replaced back from Activity", async () => {
    const { group, lunch, repayment } = await lunchOwedByBlaise();
    const settlementId = await createSettlement(group.access, repayment);

    const expenseId = await convertSettlementToExpense(
      group.access,
      settlementId,
      lunch,
      { clientKey: randomUUID() },
    );

    const entries = await listGroupActivity(group.groupId, {
      limit: 100,
      raw: true,
    });
    const deletion = entries.find(
      (entry) =>
        entry.action === "settlement.deleted" &&
        entry.entityId === settlementId,
    );
    expect(deletion?.metadata).toMatchObject({ replacedBy: expenseId });
    expect(await findRestorableDeletions(group.access, entries)).toEqual(
      new Set(),
    );
    const folded = await listGroupActivity(group.groupId, { limit: 100 });
    expect(await findRestorableDeletions(group.access, folded)).toEqual(
      new Set(),
    );
  });

  /*
   * A screen that offers no button is not a rule: the restore is also an API
   * route and an assistant's tool, and a phone holding yesterday's list calls
   * it without having seen this one.
   */
  it("refuses to put back an expense beside the repayment that replaced it", async () => {
    const { group, lunch, repayment } = await lunchOwedByBlaise();
    const expenseId = await createExpense(group.access, lunch);
    await convertExpenseToSettlement(group.access, expenseId, repayment);

    await expect(
      restoreExpense(group.access, expenseId),
    ).rejects.toBeInstanceOf(EntryReplacedError);

    expect(await liveExpenses(group.groupId)).toHaveLength(0);
    expect(await liveSettlements(group.groupId)).toHaveLength(1);
  });

  it("refuses to put back a repayment beside the expense that replaced it", async () => {
    const { group, lunch, repayment } = await lunchOwedByBlaise();
    const settlementId = await createSettlement(group.access, repayment);
    await convertSettlementToExpense(group.access, settlementId, lunch);

    await expect(
      restoreSettlement(group.access, settlementId),
    ).rejects.toBeInstanceOf(EntryReplacedError);

    expect(await liveExpenses(group.groupId)).toHaveLength(1);
    expect(await liveSettlements(group.groupId)).toHaveLength(0);
  });

  it("still offers an ordinary deletion back from Activity", async () => {
    // The other side of the two above: without it, a restore that was never
    // offered for anything would pass them just as well.
    const { group, lunch } = await lunchOwedByBlaise();
    const expenseId = await createExpense(group.access, lunch);
    await deleteExpense(group.access, expenseId);

    const entries = await listGroupActivity(group.groupId, { limit: 100 });
    const restorable = await findRestorableDeletions(group.access, entries);

    expect(restorable.size).toBe(1);
  });
});

describe("editing a repayment", () => {
  it("saves a change of payment method", async () => {
    // Re-filing a TWINT payment as cash used to be accepted and then quietly
    // not written: every other field was saved, and the method stayed TWINT.
    const { group, repayment } = await lunchOwedByBlaise();
    const settlementId = await createSettlement(group.access, repayment);

    await updateSettlement(group.access, settlementId, {
      ...repayment,
      paymentMethod: "Cash",
    });

    const saved = await getSettlement(group.groupId, settlementId);
    expect(saved?.paymentMethod).toBe("Cash");
  });

  it("clears the method when the edit leaves it empty", async () => {
    const { group, repayment } = await lunchOwedByBlaise();
    const settlementId = await createSettlement(group.access, repayment);

    await updateSettlement(group.access, settlementId, {
      ...repayment,
      paymentMethod: "",
    });

    const saved = await getSettlement(group.groupId, settlementId);
    expect(saved?.paymentMethod).toBeNull();
  });
});
