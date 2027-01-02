import { describe, expect, it } from "vitest";
import type { QueuedEdit } from "@/lib/offline/outbox";
import { editingFromQueued, expenseAsEditing } from "./editing-entry";

const EXPENSE = {
  id: "e1",
  direction: "out" as const,
  description: "Dinner",
  notes: null,
  category: "dining",
  subcategory: null,
  amount: 9000n,
  currency: "EUR",
  exchangeRate: "0.930000000000",
  expenseDate: "2026-12-25",
  splitMethod: "exact" as const,
  splitInput: {
    method: "exact" as const,
    entries: [
      { participantId: "ada", value: "6000" },
      { participantId: "ben", value: "3000" },
    ],
  },
  attachmentCount: 1,
  payers: [
    { participantId: "ada", amount: 5000n },
    { participantId: "ben", amount: 4000n },
  ],
  shares: [
    { participantId: "ada", amount: 6000n },
    { participantId: "ben", amount: 3000n },
  ],
  version: "v1",
};

describe("expenseAsEditing", () => {
  it("reads an expense as the form types it", () => {
    expect(expenseAsEditing(EXPENSE, 2)).toMatchObject({
      kind: "expense",
      id: "e1",
      type: "expense",
      amountText: "90.00",
      exchangeRate: "0.930000000000",
      payers: [
        { participantId: "ada", amountText: "50.00" },
        { participantId: "ben", amountText: "40.00" },
      ],
      includedIds: ["ada", "ben"],
      splitValues: { ada: "60.00", ben: "30.00" },
      keeps: { files: 1, comments: 2 },
      version: "v1",
    });
  });
});

describe("editingFromQueued", () => {
  it("shows what was typed and keeps the version it was typed over", () => {
    const queued = {
      kind: "edit",
      baseVersion: "v0",
      payload: {
        direction: "in",
        description: "Refund",
        notes: "",
        category: "",
        subcategory: "",
        amount: "1200",
        currency: "CHF",
        exchangeRate: "",
        expenseDate: "2026-12-26",
        payers: [{ participantId: "ben", amount: "1200" }],
        splitMethod: "equal",
        splitEntries: [{ participantId: "ada" }],
      },
    } as unknown as QueuedEdit;

    expect(
      editingFromQueued(expenseAsEditing(EXPENSE, 0), queued),
    ).toMatchObject({
      id: "e1",
      type: "income",
      amountText: "12.00",
      currency: "CHF",
      exchangeRate: "",
      date: "2026-12-26",
      description: "Refund",
      payerId: "ben",
      includedIds: ["ada"],
      splitMethod: "equal",
      splitValues: {},
      version: "v0",
    });
  });
});
