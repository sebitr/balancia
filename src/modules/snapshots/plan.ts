import { randomUUID } from "node:crypto";
import { convertAllocations, type SplitMethod } from "@/modules/expenses/split";
import type { Snapshot, SnapshotExpense, SnapshotRecurring } from "./schema";

/**
 * A copy of one group, worked out row by row before anything is written.
 *
 * Pure: the snapshot has already been checked (`parseSnapshot`), and this
 * decides every row the copy will hold, with its new id, so that the writing
 * half (`restore.ts`) is a list of inserts and nothing else, and so that the
 * part where a mistake would lose somebody's money is tested without a
 * database.
 *
 * ## New ids, in the file's order
 *
 * Every row gets a new id: the original may still exist, and an id is a
 * primary key. Every reference inside the copy — a share's person, an entry's
 * series, a receipt's entry — is rewritten through the same map, and a
 * reference to something that is not in the copy is dropped rather than kept
 * pointing at the original.
 *
 * The new ids are not handed out at random, though, because each list breaks
 * a tie on its id, and a copy has more ties than the original had. The
 * database keeps a row's creation time to the microsecond; the file, like
 * every JSON date, to the millisecond. Two places added in the same
 * millisecond are ordered by the microsecond in the original and tie in the
 * copy — and the order of places is not cosmetic: the balance service hands
 * out rounding remainders and breaks repayment ties by it.
 *
 * The file is already in the right order — places as the balance service
 * reads them (joined, then id), entries and repayments as the list shows
 * them (newest day first, then newest written, then id) — so fresh UUIDs are
 * drawn, sorted, and handed out along it: rising for places, falling for
 * entries and repayments. Wherever the copy's times tie, its ids then say
 * what the original's microseconds said, and wherever they do not, the times
 * still agree with the file, because cutting a time to the millisecond never
 * swaps two of them.
 *
 * ## What an older file does not say
 *
 * An export written before December 2026 lacks some fields. What the copy
 * does without each:
 *
 *  - **The split as typed**: none is stored, as for any entry written before
 *    the form kept one. The shares are what balances read, and they are whole.
 *  - **A converted entry's parts**: each payer's and each person's part of the
 *    converted total is derived with `convertAllocations`, the function that
 *    split it when the entry was written, from the same totals. The totals and
 *    the rate are the file's, never recomputed.
 *  - **Who was removed**: nobody; every place comes back in the group.
 *  - **A recurring expense's payers and split**: it cannot be written without
 *    them, so it is left out and counted.
 *  - **Receipts**: only their number, so none can be found to copy.
 */

export interface PlanOptions {
  /** The place in the file that is the restorer's own (its id in the file). */
  readonly restorerParticipantId: string;
  /** The copy's name; the original's when absent or blank. */
  readonly name?: string;
  readonly now: Date;
  /** Where new ids come from; a test can make them predictable. */
  readonly newId?: () => string;
}

/** The longest group name the forms accept (`createGroupSchema`). */
export const MAX_COPY_NAME = 120;

export interface PlannedParticipant {
  readonly id: string;
  readonly sourceId: string;
  readonly displayName: string;
  readonly email: string | null;
  readonly isRestorer: boolean;
  readonly createdAt: Date;
  readonly removedAt: Date | null;
}

export interface PlannedPart {
  readonly participantId: string;
  readonly amount: bigint;
  readonly convertedAmount: bigint | null;
}

export interface PlannedExpense {
  readonly id: string;
  readonly sourceId: string;
  readonly direction: "out" | "in";
  readonly description: string;
  readonly notes: string | null;
  readonly category: string | null;
  readonly subcategory: string | null;
  readonly amount: bigint;
  readonly currency: string;
  readonly convertedAmount: bigint | null;
  readonly convertedCurrency: string | null;
  readonly exchangeRate: string | null;
  readonly exchangeRateSource: "manual" | "import" | "api" | null;
  readonly exchangeRateAt: Date | null;
  readonly splitMethod: SplitMethod;
  readonly splitInput: {
    readonly method: SplitMethod;
    readonly entries: readonly { participantId: string; value?: string }[];
  } | null;
  readonly expenseDate: string;
  readonly createdByActorType: "user" | "guest" | "system";
  readonly createdByParticipantId: string | null;
  readonly recurringExpenseId: string | null;
  readonly createdAt: Date;
  readonly payers: readonly PlannedPart[];
  readonly shares: readonly PlannedPart[];
  /** Receipts the file lists on this entry, by their id on the original. */
  readonly receiptSourceIds: readonly string[];
}

export interface PlannedSettlement {
  readonly id: string;
  readonly sourceId: string;
  readonly fromParticipantId: string;
  readonly toParticipantId: string;
  readonly amount: bigint;
  readonly currency: string;
  readonly convertedAmount: bigint | null;
  readonly convertedCurrency: string | null;
  readonly exchangeRate: string | null;
  readonly exchangeRateSource: "manual" | "import" | "api" | null;
  readonly exchangeRateAt: Date | null;
  readonly notes: string | null;
  readonly paymentMethod: string | null;
  /** Kept from a merge of two places in the original; see the schema. */
  readonly betweenOwnPlaces: boolean;
  readonly settledOn: string;
  readonly createdByActorType: "user" | "guest" | "system";
  readonly createdByParticipantId: string | null;
  readonly createdAt: Date;
}

export interface PlannedRecurring {
  readonly id: string;
  readonly sourceId: string;
  readonly direction: "out" | "in";
  readonly description: string;
  readonly notes: string | null;
  readonly category: string | null;
  readonly subcategory: string | null;
  readonly amount: bigint;
  readonly currency: string;
  readonly exchangeRate: string | null;
  readonly exchangeRateSource: "manual" | "import" | "api" | null;
  readonly payers: readonly { participantId: string; amount: string }[];
  readonly splitMethod: SplitMethod;
  readonly splitInput: readonly { participantId: string; value?: string }[];
  readonly frequency: SnapshotRecurring["frequency"];
  readonly interval: number;
  readonly weekday: number | null;
  readonly weekOfMonth: string | null;
  readonly dayOfMonth: number | null;
  readonly monthOfYear: number | null;
  readonly timezone: string;
  readonly startDate: string;
  readonly endDate: string | null;
  readonly occurrenceCount: number | null;
  readonly nextRunAt: Date | null;
  readonly lastRunAt: Date | null;
  readonly createdByActorType: "user" | "guest" | "system";
  readonly createdByParticipantId: string | null;
  readonly createdAt: Date;
  /** Whether it was running in the original, before the copy paused it. */
  readonly wasRunning: boolean;
  readonly occurrences: readonly {
    readonly occurrenceDate: string;
    readonly expenseId: string | null;
  }[];
}

export interface CopyPlan {
  readonly group: {
    readonly id: string;
    readonly name: string;
    readonly description: string | null;
    readonly icon: string | null;
    readonly iconColor: string | null;
    readonly currencyMode: "separate" | "converted";
    readonly baseCurrency: string | null;
    readonly timezone: string;
    readonly defaultSplit: {
      readonly method: SplitMethod;
      readonly includedIds: readonly string[];
      readonly values: Readonly<Record<string, string>>;
    } | null;
  };
  /** The original as the file names it, for the copy's first activity line. */
  readonly source: { readonly id: string; readonly name: string };
  readonly restorer: PlannedParticipant;
  readonly participants: readonly PlannedParticipant[];
  readonly recurring: readonly PlannedRecurring[];
  readonly expenses: readonly PlannedExpense[];
  readonly settlements: readonly PlannedSettlement[];
  /** Recurring expenses an older file cannot describe well enough to write. */
  readonly recurringSkipped: number;
  /**
   * Receipts the file only counts and does not list (an older file), which
   * therefore cannot be looked for.
   */
  readonly receiptsUnlisted: number;
}

export type PlanRefusal =
  /** The place said to be the restorer's is not in the file, or was removed. */
  | "unknown-place"
  /** The name given for the copy is longer than a group name may be. */
  | "invalid-name";

export type PlanResult =
  | { readonly ok: true; readonly plan: CopyPlan }
  | { readonly ok: false; readonly code: PlanRefusal };

/**
 * Fresh ids for `sourceIds`, sorting along the list as it is given: rising
 * (`asc`) or falling (`desc`). See the note at the top of the file.
 */
export function freshIdsInOrder(
  sourceIds: readonly string[],
  direction: "asc" | "desc",
  newId: () => string = randomUUID,
): Map<string, string> {
  const fresh = sourceIds.map(() => newId().toLowerCase()).sort();
  if (direction === "desc") fresh.reverse();
  return new Map(sourceIds.map((id, index) => [id, fresh[index] as string]));
}

const at = (value: string | null | undefined): Date | null =>
  value ? new Date(value) : null;

const orNull = <T>(value: T | null | undefined): T | null => value ?? null;

/** A whole recurring expense, or null when an older file leaves out too much. */
function recurringInputs(entry: SnapshotRecurring) {
  if (!entry.payers || entry.payers.length === 0) return null;
  if (!entry.splitMethod) return null;
  if (!entry.splitEntries || entry.splitEntries.length === 0) return null;
  return {
    payers: entry.payers,
    splitMethod: entry.splitMethod,
    splitEntries: entry.splitEntries,
  };
}

/** Each part's share of a converted total, as stored or as it was derived. */
function convertedParts(
  entry: SnapshotExpense,
  list: SnapshotExpense["payers"] | SnapshotExpense["shares"],
): (bigint | null)[] {
  if (entry.convertedAmount === null || entry.convertedAmount === undefined) {
    return list.map(() => null);
  }
  if (
    list.every(
      (item) =>
        item.convertedAmount !== null && item.convertedAmount !== undefined,
    )
  ) {
    return list.map((item) => BigInt(item.convertedAmount as string));
  }
  // An older file: the parts were not written down. See the note above.
  return convertAllocations(
    list.map((item) => ({
      participantId: item.participantId,
      amount: BigInt(item.amount),
    })),
    BigInt(entry.convertedAmount),
    BigInt(entry.amount),
  ).map((item) => item.amount);
}

export function planCopy(snapshot: Snapshot, options: PlanOptions): PlanResult {
  const newId = options.newId ?? randomUUID;
  const now = options.now;

  // A name somebody typed is theirs, and too long is refused. The original's,
  // used when nobody typed one, is only ever too long because an older form
  // allowed it, and is cut to fit.
  const typed = (options.name ?? "").trim();
  const name =
    typed || snapshot.group.name.trim().slice(0, MAX_COPY_NAME).trim();
  if (name.length === 0 || name.length > MAX_COPY_NAME) {
    return { ok: false, code: "invalid-name" };
  }

  const restorerSourceId = options.restorerParticipantId.toLowerCase();
  const chosen = snapshot.participants.find(
    (person) => person.id === restorerSourceId,
  );
  if (
    !chosen ||
    (chosen.removedAt !== null && chosen.removedAt !== undefined)
  ) {
    return { ok: false, code: "unknown-place" };
  }

  const people = freshIdsInOrder(
    snapshot.participants.map((person) => person.id),
    "asc",
    newId,
  );
  const expenseIds = freshIdsInOrder(
    snapshot.expenses.map((entry) => entry.id),
    "desc",
    newId,
  );
  const settlementIds = freshIdsInOrder(
    snapshot.settlements.map((entry) => entry.id),
    "desc",
    newId,
  );

  const writable = snapshot.recurringExpenses.flatMap((entry) => {
    const inputs = recurringInputs(entry);
    return inputs ? [{ entry, inputs }] : [];
  });
  const recurringIds = freshIdsInOrder(
    writable.map(({ entry }) => entry.id),
    "asc",
    newId,
  );

  /** A person in the copy; every reference was checked to be in the file. */
  const person = (id: string): string => people.get(id) as string;
  const personOrNull = (id: string | null | undefined): string | null =>
    id ? (people.get(id) ?? null) : null;

  // Places with no recorded join time keep the file's order, a millisecond
  // apart, the way `createGroup` stamps the people it is given.
  const participants: PlannedParticipant[] = snapshot.participants.map(
    (entry, index) => ({
      id: person(entry.id),
      sourceId: entry.id,
      displayName: entry.displayName,
      email: orNull(entry.email),
      isRestorer: entry.id === restorerSourceId,
      createdAt: at(entry.createdAt) ?? new Date(now.getTime() + index),
      removedAt: at(entry.removedAt),
    }),
  );
  const restorer = participants.find(
    (entry) => entry.isRestorer,
  ) as PlannedParticipant;

  const recurring: PlannedRecurring[] = writable.map(
    ({ entry, inputs }, index) => ({
      id: recurringIds.get(entry.id) as string,
      sourceId: entry.id,
      direction: entry.direction,
      description: entry.description,
      notes: orNull(entry.notes),
      category: orNull(entry.category),
      subcategory: orNull(entry.subcategory),
      amount: BigInt(entry.amount),
      currency: entry.currency,
      exchangeRate: orNull(entry.exchangeRate),
      exchangeRateSource: entry.exchangeRate
        ? (entry.exchangeRateSource ?? "import")
        : null,
      payers: inputs.payers.map((payer) => ({
        participantId: person(payer.participantId),
        amount: payer.amount,
      })),
      splitMethod: inputs.splitMethod,
      splitInput: inputs.splitEntries.map((item) =>
        item.value === undefined
          ? { participantId: person(item.participantId) }
          : { participantId: person(item.participantId), value: item.value },
      ),
      frequency: entry.frequency,
      interval: entry.interval,
      weekday: entry.weekday,
      weekOfMonth:
        entry.weekOfMonth === null ? null : String(entry.weekOfMonth),
      dayOfMonth: entry.dayOfMonth,
      monthOfYear: entry.monthOfYear,
      timezone: entry.timezone,
      startDate: entry.startDate,
      endDate: entry.endDate,
      occurrenceCount: entry.occurrenceCount,
      nextRunAt: at(entry.nextRunAt),
      lastRunAt: at(entry.lastRunAt),
      createdByActorType: entry.createdByActorType ?? "user",
      createdByParticipantId: personOrNull(entry.createdByParticipantId),
      createdAt: at(entry.createdAt) ?? new Date(now.getTime() + index),
      wasRunning: !entry.paused,
      // An occurrence whose entry is not in the file — deleted since — still
      // happened, and still counts towards the series; it just names nothing.
      occurrences: (entry.occurrences ?? []).map((item) => ({
        occurrenceDate: item.occurrenceDate,
        expenseId: item.expenseId
          ? (expenseIds.get(item.expenseId) ?? null)
          : null,
      })),
    }),
  );

  let receiptsUnlisted = 0;
  const expenses: PlannedExpense[] = snapshot.expenses.map((entry) => {
    const payerConverted = convertedParts(entry, entry.payers);
    const shareConverted = convertedParts(entry, entry.shares);
    const converted =
      entry.convertedAmount !== null && entry.convertedAmount !== undefined;
    if (!entry.attachments) receiptsUnlisted += entry.attachmentCount ?? 0;

    return {
      id: expenseIds.get(entry.id) as string,
      sourceId: entry.id,
      direction: entry.direction,
      description: entry.description,
      notes: orNull(entry.notes),
      category: orNull(entry.category),
      subcategory: orNull(entry.subcategory),
      amount: BigInt(entry.amount),
      currency: entry.currency,
      convertedAmount: converted
        ? BigInt(entry.convertedAmount as string)
        : null,
      convertedCurrency: orNull(entry.convertedCurrency),
      exchangeRate: orNull(entry.exchangeRate),
      exchangeRateSource: converted
        ? (entry.exchangeRateSource ?? "import")
        : null,
      exchangeRateAt: converted ? at(entry.exchangeRateAt) : null,
      splitMethod: entry.splitMethod,
      splitInput: entry.splitInput
        ? {
            method: entry.splitInput.method,
            entries: entry.splitInput.entries.map((item) =>
              item.value === undefined
                ? { participantId: person(item.participantId) }
                : {
                    participantId: person(item.participantId),
                    value: item.value,
                  },
            ),
          }
        : null,
      expenseDate: entry.expenseDate,
      createdByActorType: entry.createdByActorType ?? "user",
      createdByParticipantId: personOrNull(entry.createdByParticipantId),
      // A series an older file could not describe is not in the copy, so its
      // entries stand on their own.
      recurringExpenseId: entry.recurringExpenseId
        ? (recurringIds.get(entry.recurringExpenseId) ?? null)
        : null,
      createdAt: new Date(entry.createdAt),
      payers: entry.payers.map((payer, index) => ({
        participantId: person(payer.participantId),
        amount: BigInt(payer.amount),
        convertedAmount: payerConverted[index] ?? null,
      })),
      shares: entry.shares.map((share, index) => ({
        participantId: person(share.participantId),
        amount: BigInt(share.amount),
        convertedAmount: shareConverted[index] ?? null,
      })),
      receiptSourceIds: (entry.attachments ?? []).map((receipt) => receipt.id),
    };
  });

  const settlements: PlannedSettlement[] = snapshot.settlements.map((entry) => {
    const converted =
      entry.convertedAmount !== null && entry.convertedAmount !== undefined;
    return {
      id: settlementIds.get(entry.id) as string,
      sourceId: entry.id,
      fromParticipantId: person(entry.fromParticipantId),
      toParticipantId: person(entry.toParticipantId),
      amount: BigInt(entry.amount),
      currency: entry.currency,
      convertedAmount: converted
        ? BigInt(entry.convertedAmount as string)
        : null,
      convertedCurrency: orNull(entry.convertedCurrency),
      exchangeRate: orNull(entry.exchangeRate),
      exchangeRateSource: converted
        ? (entry.exchangeRateSource ?? "import")
        : null,
      exchangeRateAt: converted ? at(entry.exchangeRateAt) : null,
      notes: orNull(entry.notes),
      paymentMethod: orNull(entry.paymentMethod),
      betweenOwnPlaces: entry.betweenOwnPlaces,
      settledOn: entry.settledOn,
      createdByActorType: entry.createdByActorType ?? "user",
      createdByParticipantId: personOrNull(entry.createdByParticipantId),
      createdAt: new Date(entry.createdAt),
    };
  });

  // The group's saved split names people too. Anybody it names who is not in
  // the file is dropped, as `groupSplitDefault` would drop them on read.
  const saved = snapshot.group.defaultSplit;
  let defaultSplit: CopyPlan["group"]["defaultSplit"] = null;
  if (saved) {
    const includedIds = saved.includedIds.flatMap((id) => {
      const mapped = people.get(id);
      return mapped ? [mapped] : [];
    });
    const values: Record<string, string> = {};
    for (const [id, value] of Object.entries(saved.values)) {
      const mapped = people.get(id.toLowerCase());
      if (mapped) values[mapped] = value;
    }
    defaultSplit =
      includedIds.length >= 2
        ? { method: saved.method, includedIds, values }
        : null;
  }

  return {
    ok: true,
    plan: {
      group: {
        id: newId().toLowerCase(),
        name,
        description: orNull(snapshot.group.description),
        icon: orNull(snapshot.group.icon),
        iconColor: orNull(snapshot.group.iconColor),
        currencyMode: snapshot.group.currencyMode,
        baseCurrency: snapshot.group.baseCurrency,
        timezone: snapshot.group.timezone,
        defaultSplit,
      },
      source: { id: snapshot.group.id, name: snapshot.group.name },
      restorer,
      participants,
      recurring,
      expenses,
      settlements,
      recurringSkipped: snapshot.recurringExpenses.length - writable.length,
      receiptsUnlisted,
    },
  };
}
