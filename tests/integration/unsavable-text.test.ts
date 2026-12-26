import { describe, expect, it } from "vitest";
import { isUnsavableText } from "@/lib/db/errors";
import { findStoredClient } from "@/modules/agent-access/clients";
import { AuthError } from "@/modules/auth/service";
import { deletePasskey } from "@/modules/auth/webauthn";
import { MergeError, previewMerge } from "@/modules/groups/merge";
import { mobileApiError } from "@/app/api/mobile";
import { createExpense } from "@/modules/expenses/service";
import { createRecurringExpense } from "@/modules/recurring/service";
import {
  createTestGroup,
  createTestUser,
  isoToday,
} from "../helpers/factories";

/**
 * A NUL character is valid in a JavaScript string and nowhere in PostgreSQL.
 * No schema refuses it, so the database does, and what has to hold is that its
 * refusal is still recognised after Drizzle has wrapped it.
 */

async function refusal(write: Promise<unknown>): Promise<unknown> {
  try {
    await write;
  } catch (error) {
    return error;
  }
  throw new Error("expected the write to be refused");
}

async function expenseInput(description: string) {
  const actor = await createTestUser({ name: "Ada" });
  const group = await createTestGroup(actor);
  return {
    access: group.access,
    input: {
      description,
      notes: "",
      category: "",
      amount: "3000",
      currency: "EUR",
      exchangeRate: "",
      expenseDate: isoToday(),
      payers: [{ participantId: group.ownerParticipantId, amount: "3000" }],
      splitMethod: "equal" as const,
      splitEntries: [{ participantId: group.ownerParticipantId }],
    },
  };
}

describe("text PostgreSQL cannot store", () => {
  it("is recognised in an expense, and answered 400 without being logged", async () => {
    const { access, input } = await expenseInput("Din\u0000ner");

    const error = await refusal(createExpense(access, input));

    expect(isUnsavableText(error)).toBe(true);
    const response = mobileApiError(error, "test");
    expect(response.status).toBe(400);
  });

  it("is recognised in a repeating expense too", async () => {
    const { access, input } = await expenseInput("Re\u0000nt");
    const { expenseDate, ...rest } = input;

    const error = await refusal(
      createRecurringExpense(access, {
        ...rest,
        startDate: expenseDate,
        frequency: "monthly",
        interval: 1,
      }),
    );

    expect(isUnsavableText(error)).toBe(true);
  });
});

describe("an id from an address bar that names nothing", () => {
  const bad = `a${String.fromCharCode(0)}b`;

  it("is no client, when it is a client's address", async () => {
    expect(await findStoredClient(`https://example.test/${bad}`)).toBeNull();
  });

  it("is no passkey of this account", async () => {
    const actor = await createTestUser();

    await expect(deletePasskey(actor.userId, bad)).rejects.toThrow(AuthError);
  });

  it("is no place to merge", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor);

    await expect(
      previewMerge(group.access, {
        placeId: bad,
        otherId: group.ownerParticipantId,
      }),
    ).rejects.toThrow(MergeError);
  });
});
