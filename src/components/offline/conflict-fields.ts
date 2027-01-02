import type { QueuedEdit } from "@/lib/offline/outbox";

/**
 * Where a refused edit and the expense as it now stands differ, field by field,
 * so that the person choosing between them can see what each would do.
 */

/** The parts of `GET /api/groups/:g/expenses/:e` that a comparison reads. */
export interface ServerExpense {
  readonly direction?: "in" | "out";
  readonly description: string;
  readonly notes: string | null;
  readonly category: string | null;
  readonly subcategory: string | null;
  readonly amount: string;
  readonly currency: string;
  readonly exchangeRate: string | null;
  readonly expenseDate: string;
  readonly splitMethod: "equal" | "exact" | "percentage" | "shares";
  readonly payers: readonly {
    participantId: string;
    displayName: string;
    amount: string;
  }[];
  readonly shares: readonly {
    participantId: string;
    displayName: string;
    amount: string;
  }[];
  readonly splitInput: {
    readonly entries: readonly {
      participantId: string;
      value: string | null;
    }[];
  } | null;
  readonly version: string;
}

export type ConflictField =
  | "kind"
  | "description"
  | "amount"
  | "date"
  | "category"
  | "notes"
  | "rate"
  | "paidBy"
  | "split";

export interface Difference {
  readonly field: ConflictField;
  readonly theirs: string;
  readonly yours: string;
}

/** How each kind of value is written for the reader. */
export interface Wording {
  money(minorUnits: string, currency: string): string;
  date(isoDate: string): string;
  category(category: string, subcategory: string): string;
  kind(direction: "in" | "out"): string;
}

const NOTHING = "—";

/** "0.930000000000" and "0.93" are one rate. */
function plainRate(rate: string | null | undefined): string {
  if (!rate) return "";
  return rate.includes(".") ? rate.replace(/\.?0+$/, "") : rate;
}

interface Part {
  readonly id: string;
  readonly value: string;
}

/** Order does not matter to who paid or who is in a split. */
const signature = (parts: readonly Part[]): string =>
  parts
    .map((part) => `${part.id}:${part.value}`)
    .sort()
    .join("|");

export function differences(
  mine: QueuedEdit,
  theirs: ServerExpense,
  words: Wording,
): Difference[] {
  const yours = mine.payload;
  const names = new Map<string, string>([
    ...[...theirs.payers, ...theirs.shares].map(
      (person) => [person.participantId, person.displayName] as const,
    ),
    ...Object.entries(mine.people ?? {}),
  ]);
  const name = (id: string) => names.get(id) ?? "?";

  const found: Difference[] = [];
  const compare = (
    field: ConflictField,
    theirKey: string,
    yourKey: string,
    theirText: () => string,
    yourText: () => string,
  ) => {
    if (theirKey === yourKey) return;
    found.push({
      field,
      theirs: theirText() || NOTHING,
      yours: yourText() || NOTHING,
    });
  };
  const text = (field: ConflictField, their: string, your: string) =>
    compare(
      field,
      their,
      your,
      () => their,
      () => your,
    );

  const theirKind = theirs.direction ?? "out";
  const yourKind = yours.direction ?? "out";
  compare(
    "kind",
    theirKind,
    yourKind,
    () => words.kind(theirKind),
    () => words.kind(yourKind),
  );
  text("description", theirs.description, yours.description);
  compare(
    "amount",
    `${theirs.amount} ${theirs.currency}`,
    `${yours.amount} ${yours.currency}`,
    () => words.money(theirs.amount, theirs.currency),
    () => words.money(yours.amount, yours.currency),
  );
  compare(
    "date",
    theirs.expenseDate,
    yours.expenseDate,
    () => words.date(theirs.expenseDate),
    () => words.date(yours.expenseDate),
  );
  compare(
    "category",
    `${theirs.category ?? ""}/${theirs.subcategory ?? ""}`,
    `${yours.category ?? ""}/${yours.subcategory ?? ""}`,
    () => words.category(theirs.category ?? "", theirs.subcategory ?? ""),
    () => words.category(yours.category ?? "", yours.subcategory ?? ""),
  );
  text("notes", theirs.notes ?? "", yours.notes ?? "");
  text("rate", plainRate(theirs.exchangeRate), plainRate(yours.exchangeRate));

  const paid = (
    payers: readonly { participantId: string; amount: string }[],
    currency: string,
  ) =>
    payers
      .map(
        (payer) =>
          `${name(payer.participantId)} ${words.money(payer.amount, currency)}`,
      )
      .sort()
      .join(", ");
  const asParts = (
    payers: readonly { participantId: string; amount: string }[],
  ) => payers.map((p) => ({ id: p.participantId, value: p.amount }));
  compare(
    "paidBy",
    signature(asParts(theirs.payers)),
    signature(asParts(yours.payers)),
    () => paid(theirs.payers, theirs.currency),
    () => paid(yours.payers, yours.currency),
  );

  const theirSplit: Part[] = (theirs.splitInput?.entries ?? theirs.shares).map(
    (entry) => ({
      id: entry.participantId,
      value: ("value" in entry ? entry.value : entry.amount) ?? "",
    }),
  );
  const yourSplit: Part[] = yours.splitEntries.map((entry) => ({
    id: entry.participantId,
    value: entry.value ?? "",
  }));
  const split = (
    parts: readonly Part[],
    method: ServerExpense["splitMethod"],
    currency: string,
  ) =>
    parts
      .map((part) => {
        if (method === "equal" || part.value === "") return name(part.id);
        const value =
          method === "exact"
            ? words.money(part.value, currency)
            : method === "percentage"
              ? `${part.value}%`
              : `×${part.value}`;
        return `${name(part.id)} ${value}`;
      })
      .sort()
      .join(", ");
  compare(
    "split",
    `${theirs.splitMethod} ${signature(theirSplit)}`,
    `${yours.splitMethod} ${signature(yourSplit)}`,
    () => split(theirSplit, theirs.splitMethod, theirs.currency),
    () => split(yourSplit, yours.splitMethod, yours.currency),
  );

  return found;
}
