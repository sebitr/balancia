import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AuthorizationError } from "@/lib/security/authorization";
import {
  findRestorableDeletions,
  findReversibleConversions,
  listGroupActivity,
} from "@/modules/activity/service";
import { addComment, listComments } from "@/modules/comments/service";
import {
  convertExpenseToSettlement,
  convertSettlementToExpense,
  undoConversion,
} from "@/modules/expenses/convert";
import {
  createExpense,
  getExpense,
  listExpenses,
} from "@/modules/expenses/service";
import {
  createSettlement,
  deleteSettlement,
  getSettlement,
  listSettlements,
} from "@/modules/settlements/service";
import {
  addTestParticipant,
  createTestGroup,
  createTestUser,
  isoToday,
} from "../helpers/factories";

/**
 * Taking back a change of type.
 *
 * A repayment has nowhere to put a receipt or a comment, so the ones on an
 * expense stay with the expense when it is turned into one — and the expense
 * was deleted, with no way to put it back that did not count the money twice.
 * They were kept, and nobody could reach them.
 */

async function setup() {
  const actor = await createTestUser({ name: "Ada" });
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
  const live = async () => ({
    expenses: (await listExpenses(group.groupId)).map((row) => row.id),
    settlements: (await listSettlements(group.groupId)).map((row) => row.id),
  });
  const feed = () => listGroupActivity(group.groupId, { limit: 100 });
  return { actor, group, blaise, lunch, repayment, live, feed };
}

describe("taking back a change of type", () => {
  it("puts the expense back with what was said on it, and takes the repayment away", async () => {
    const { group, lunch, repayment, live } = await setup();
    const expenseId = await createExpense(group.access, lunch);
    await addComment(group.access, expenseId, {
      id: randomUUID(),
      body: "Was this for two?",
    });
    const settlementId = await convertExpenseToSettlement(
      group.access,
      expenseId,
      repayment,
    );
    expect(await live()).toEqual({
      expenses: [],
      settlements: [settlementId],
    });

    await undoConversion(group.access, { kind: "expense", id: expenseId });

    expect(await live()).toEqual({ expenses: [expenseId], settlements: [] });
    expect(await getExpense(group.groupId, expenseId)).toMatchObject({
      description: "Lunch",
      amount: 5000n,
    });
    expect(await listComments(group.access, expenseId)).toHaveLength(1);
  });

  it("puts a repayment back in the same way", async () => {
    const { group, lunch, repayment, live } = await setup();
    const settlementId = await createSettlement(group.access, repayment);
    await convertSettlementToExpense(group.access, settlementId, lunch);

    await undoConversion(group.access, {
      kind: "settlement",
      id: settlementId,
    });

    expect(await live()).toEqual({
      expenses: [],
      settlements: [settlementId],
    });
    expect(await getSettlement(group.groupId, settlementId)).toMatchObject({
      paymentMethod: "TWINT",
    });
  });

  it("is one line in Activity, and offered on the latest change only", async () => {
    const { group, lunch, repayment, feed } = await setup();
    const expenseId = await createExpense(group.access, lunch);
    const settlementId = await convertExpenseToSettlement(
      group.access,
      expenseId,
      repayment,
    );

    const [changed] = await feed();
    expect(changed).toMatchObject({
      action: "settlement.created",
      replaces: { action: "expense.deleted", entityId: expenseId },
    });
    expect(await findReversibleConversions(group.access, await feed())).toEqual(
      new Set([changed!.id]),
    );

    await undoConversion(group.access, { kind: "expense", id: expenseId });

    const after = await feed();
    expect(after[0]).toMatchObject({
      action: "expense.restored",
      entityId: expenseId,
      replaces: { action: "settlement.deleted", entityId: settlementId },
    });
    expect(after.map((entry) => entry.action)).not.toContain(
      "settlement.deleted",
    );
    expect(await findReversibleConversions(group.access, after)).toEqual(
      new Set([after[0]!.id]),
    );
    // Neither half is ever a plain restore: that would count both.
    expect(await findRestorableDeletions(group.access, after)).toEqual(
      new Set(),
    );
  });

  it("can be changed there and back again", async () => {
    const { group, lunch, repayment, live, feed } = await setup();
    const expenseId = await createExpense(group.access, lunch);
    const settlementId = await convertExpenseToSettlement(
      group.access,
      expenseId,
      repayment,
    );
    await undoConversion(group.access, { kind: "expense", id: expenseId });
    await undoConversion(group.access, {
      kind: "settlement",
      id: settlementId,
    });

    expect(await live()).toEqual({
      expenses: [],
      settlements: [settlementId],
    });
    const entries = await feed();
    expect(entries.filter((entry) => entry.replaces)).toHaveLength(3);
    expect(await findReversibleConversions(group.access, entries)).toEqual(
      new Set([entries[0]!.id]),
    );
  });

  it("refuses once the repayment itself is gone, and changes nothing", async () => {
    const { group, lunch, repayment, live, feed } = await setup();
    const expenseId = await createExpense(group.access, lunch);
    const settlementId = await convertExpenseToSettlement(
      group.access,
      expenseId,
      repayment,
    );
    await deleteSettlement(group.access, settlementId);

    await expect(
      undoConversion(group.access, { kind: "expense", id: expenseId }),
    ).rejects.toBeInstanceOf(AuthorizationError);
    expect(await live()).toEqual({ expenses: [], settlements: [] });
    expect(await findReversibleConversions(group.access, await feed())).toEqual(
      new Set(),
    );
  });

  it("refuses a second press, and what was never changed", async () => {
    const { group, lunch, repayment, live } = await setup();
    const plain = await createExpense(group.access, lunch);
    const expenseId = await createExpense(group.access, lunch);
    await convertExpenseToSettlement(group.access, expenseId, repayment);

    const press = () =>
      undoConversion(group.access, { kind: "expense", id: expenseId });
    const settled = await Promise.allSettled([press(), press()]);
    expect(settled.map((one) => one.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    await expect(
      undoConversion(group.access, { kind: "expense", id: plain }),
    ).rejects.toBeInstanceOf(AuthorizationError);
    expect((await live()).expenses.sort()).toEqual([plain, expenseId].sort());
  });

  it("is refused to somebody who may not change both, and in another group", async () => {
    const { group, lunch, repayment, feed } = await setup();
    const other = await setup();
    const expenseId = await createExpense(group.access, lunch);
    await convertExpenseToSettlement(group.access, expenseId, repayment);
    const original = { kind: "expense", id: expenseId } as const;

    for (const permission of ["editAnyExpense", "addSettlement"] as const) {
      const limited = {
        ...group.access,
        permissions: { ...group.access.permissions, [permission]: false },
      };
      await expect(undoConversion(limited, original)).rejects.toBeInstanceOf(
        AuthorizationError,
      );
      expect(await findReversibleConversions(limited, await feed())).toEqual(
        new Set(),
      );
    }
    await expect(
      undoConversion(other.group.access, original),
    ).rejects.toBeInstanceOf(AuthorizationError);
    expect(
      await findReversibleConversions(
        {
          ...group.access,
          group: { ...group.access.group, archivedAt: new Date() },
        },
        await feed(),
      ),
    ).toEqual(new Set());
  });
});
