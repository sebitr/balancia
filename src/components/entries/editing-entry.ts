import { splitValuesToText } from "@/components/expenses/expense-form-logic";
import type { QueuedEdit } from "@/lib/offline/outbox";
import { money, toMajorString } from "@/modules/currencies/money";
import type { getExpense } from "@/modules/expenses/service";
import type { EditingEntry } from "./add-entry-form";

/**
 * An expense as the entry form reopens it: from the server's row, or from an
 * edit of it still waiting on this device.
 */

type Expense = NonNullable<Awaited<ReturnType<typeof getExpense>>>;

/** The fields of a stored expense, as somebody would type them. */
export function expenseAsEditing(
  expense: Pick<
    Expense,
    | "id"
    | "direction"
    | "description"
    | "notes"
    | "category"
    | "subcategory"
    | "amount"
    | "currency"
    | "exchangeRate"
    | "expenseDate"
    | "splitMethod"
    | "splitInput"
    | "attachmentCount"
    | "version"
  > & {
    readonly payers: readonly { participantId: string; amount: bigint }[];
    readonly shares: readonly { participantId: string; amount: bigint }[];
  },
  comments: number,
): EditingEntry {
  // The stored split input is what lets the form reopen with the original
  // method and its values rather than a normalized "exact" split.
  const entries =
    expense.splitInput?.entries ??
    expense.shares.map((share) => ({
      participantId: share.participantId,
      value: share.amount.toString(),
    }));

  return {
    kind: "expense",
    id: expense.id,
    type: expense.direction === "in" ? "income" : "expense",
    amountText: toMajorString(money(expense.amount, expense.currency)),
    currency: expense.currency,
    exchangeRate: expense.exchangeRate ?? "",
    date: expense.expenseDate,
    description: expense.description,
    category: expense.category ?? "",
    subcategory: expense.subcategory ?? "",
    notes: expense.notes ?? "",
    payerId: expense.payers[0]?.participantId ?? null,
    // All of them, so reopening a two-payer expense does not rewrite it as a
    // one-payer one. See `EditingEntry.payers`.
    payers: expense.payers.map((payer) => ({
      participantId: payer.participantId,
      amountText: toMajorString(money(payer.amount, expense.currency)),
    })),
    // An expense has no second side. Saying it was really a repayment means
    // naming who it was repaid to, and that is the one thing only a person
    // can answer.
    settleTo: null,
    includedIds: entries.map((entry) => entry.participantId),
    splitMethod: expense.splitMethod,
    // An equal split stores no values at all, which is the same empty object
    // the form starts a new equal split with. The rest come back as the text
    // their fields hold, which for an exact split is not how it was stored.
    splitValues: splitValuesToText(
      expense.splitMethod,
      entries,
      expense.currency,
    ),
    paymentMethod: "",
    keeps: { files: expense.attachmentCount, comments },
    version: expense.version,
  };
}

/**
 * The same expense with a queued edit's fields over it, so that editing again
 * offline starts from what was last typed. The version stays the one that edit
 * was made from: nothing newer has been seen.
 */
export function editingFromQueued(
  base: EditingEntry,
  queued: QueuedEdit,
): EditingEntry {
  const { payload } = queued;
  const asText = (minor: string) =>
    toMajorString(money(BigInt(minor), payload.currency));

  return {
    ...base,
    type: payload.direction === "in" ? "income" : "expense",
    amountText: asText(payload.amount),
    currency: payload.currency,
    exchangeRate: payload.exchangeRate ?? "",
    date: payload.expenseDate,
    description: payload.description,
    category: payload.category ?? "",
    subcategory: payload.subcategory ?? "",
    notes: payload.notes ?? "",
    payerId: payload.payers[0]?.participantId ?? null,
    payers: payload.payers.map((payer) => ({
      participantId: payer.participantId,
      amountText: asText(payer.amount),
    })),
    includedIds: payload.splitEntries.map((entry) => entry.participantId),
    splitMethod: payload.splitMethod,
    splitValues: splitValuesToText(
      payload.splitMethod,
      payload.splitEntries,
      payload.currency,
    ),
    version: queued.baseVersion,
  };
}
