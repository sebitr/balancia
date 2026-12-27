import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { activityEvents } from "@/lib/db/schema";
import {
  hasAssistantActivity,
  listGroupActivity,
} from "@/modules/activity/service";
import { actorOf, type Principal } from "@/modules/agent-access/principal";
import {
  createExpense,
  deleteExpense,
  restoreExpense,
  updateExpense,
} from "@/modules/expenses/service";
import { createSettlement } from "@/modules/settlements/service";
import { authorizeGroup } from "@/lib/security/authorization";
import {
  addTestParticipant,
  createTestGroup,
  createTestUser,
  isoToday,
} from "../helpers/factories";

/**
 * A change an assistant makes says so in the log.
 *
 * The assistant's actor is `actorOf(principal)` — the road `/mcp` takes — and
 * the services derive the activity event from the access context, so the
 * marker has to come out the other end without any call site naming it.
 */

async function setup() {
  const user = await createTestUser({ name: "Ada" });
  const group = await createTestGroup(user);
  const blaise = await addTestParticipant(group.groupId, "Blaise");

  const principal: Principal = {
    kind: "grant",
    credentialId: "grant-1",
    userId: user.userId,
    email: user.email,
    name: user.name,
    scope: "write",
    groupId: null,
    // A client names itself, and must never reach the log.
    label: "Definitely The Bank",
    expiresAt: null,
  } as unknown as Principal;
  const assistant = await authorizeGroup(actorOf(principal), group.groupId);

  const expense = (description: string) => ({
    description,
    notes: "",
    category: "",
    amount: "3000",
    currency: "EUR",
    exchangeRate: "",
    expenseDate: isoToday(),
    payers: [{ participantId: group.ownerParticipantId, amount: "3000" }],
    splitMethod: "equal" as const,
    splitEntries: [
      { participantId: group.ownerParticipantId },
      { participantId: blaise },
    ],
  });
  return { group, blaise, assistant, expense };
}

describe("a change made through an assistant", () => {
  it("is marked on every expense and repayment event", async () => {
    const { group, blaise, assistant, expense } = await setup();

    const id = await createExpense(assistant, expense("Dinner"));
    await updateExpense(assistant, id, expense("Dinner out"));
    await deleteExpense(assistant, id);
    await restoreExpense(assistant, id);
    await createSettlement(assistant, {
      fromParticipantId: blaise,
      toParticipantId: group.ownerParticipantId,
      amount: "1500",
      currency: "EUR",
      exchangeRate: "",
      settledOn: isoToday(),
      notes: "",
    });

    const rows = await getDb()
      .select({
        action: activityEvents.action,
        via: activityEvents.viaAssistant,
        actorType: activityEvents.actorType,
        actorLabel: activityEvents.actorLabel,
      })
      .from(activityEvents)
      .where(eq(activityEvents.groupId, group.groupId));

    expect(rows.map((row) => row.action).sort()).toEqual(
      [
        "expense.created",
        "expense.updated",
        "expense.deleted",
        "expense.restored",
        "settlement.created",
      ].sort(),
    );
    expect(rows.every((row) => row.via)).toBe(true);
    // Still the account holder's own line: their name, as a user.
    expect(rows.every((row) => row.actorType === "user")).toBe(true);
    expect(rows.every((row) => row.actorLabel === "Ada")).toBe(true);
    // And nowhere is the client's self-declared name.
    expect(JSON.stringify(rows)).not.toContain("Definitely The Bank");

    const feed = await listGroupActivity(group.groupId);
    expect(feed.every((entry) => entry.viaAssistant === true)).toBe(true);
  });

  it("is not marked when the account holder does it themselves", async () => {
    const { group, expense } = await setup();

    await createExpense(group.access, expense("Lunch"));

    const [row] = await getDb()
      .select({ via: activityEvents.viaAssistant })
      .from(activityEvents)
      .where(eq(activityEvents.groupId, group.groupId));
    expect(row!.via).toBe(false);

    const [entry] = await listGroupActivity(group.groupId);
    expect(entry!.viaAssistant).toBeUndefined();
  });
});

describe("the history narrowed to assistants", () => {
  it("reaches past newer changes that people made", async () => {
    const { group, assistant, expense } = await setup();
    await createExpense(assistant, expense("Dinner"));
    await createExpense(group.access, expense("Lunch"));
    await createExpense(group.access, expense("Taxi"));

    // Two rows would hold only the people's own; the limit counts what is
    // shown, not what was looked through.
    const feed = await listGroupActivity(group.groupId, {
      limit: 2,
      viaAssistant: true,
    });

    expect(feed.map((entry) => entry.metadata?.description)).toEqual([
      "Dinner",
    ]);
  });

  it("knows whether a group has any, and never asks about another", async () => {
    const { group, assistant, expense } = await setup();
    const elsewhere = await setup();
    await createExpense(elsewhere.assistant, elsewhere.expense("Elsewhere"));
    await createExpense(group.access, expense("Lunch"));
    expect(await hasAssistantActivity(group.groupId)).toBe(false);

    await createExpense(assistant, expense("Dinner"));
    expect(await hasAssistantActivity(group.groupId)).toBe(true);
  });
});
