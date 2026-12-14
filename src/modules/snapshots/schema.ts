import { z } from "zod";
import { isStorableDate } from "@/lib/calendar-date";
import { isSupportedTimezone } from "@/lib/timezones";
import { UPLOAD_CEILING_BYTES } from "@/lib/upload-limit";
import { isSupportedCurrency } from "@/modules/currencies/iso-4217";
import { SPLIT_METHODS } from "@/modules/expenses/split";
import { MAX_IMPORT_MINOR_UNITS } from "@/modules/imports/limits";
import { RECURRENCE_FREQUENCIES } from "@/modules/recurring/schedule";

/**
 * One group's export, read as something a stranger could have written.
 *
 * A restore makes a group out of a file, and in the cloud case the file is
 * posted by a browser: whatever it says, the server is about to write it as
 * somebody's money. So it is checked as a whole before a row is written, and
 * refused as a whole when any of it is wrong. A restore that "mostly worked"
 * is a group whose balances nobody can trust, which is worse than none.
 *
 * What is held to, beyond the shape:
 *
 *  - **Money is integer minor units**, as strings, within the range the
 *    forms accept (`MAX_IMPORT_MINOR_UNITS`). Nothing is parsed as a float
 *    and nothing is rounded.
 *  - **An entry adds up.** Its payers sum to its amount and its shares sum to
 *    its amount, and where it was converted, the converted parts sum to the
 *    converted total. A file that does not is refused, not repaired.
 *  - **A conversion is whole.** Converted amount, converted currency and rate
 *    are all there or all absent, as the tables demand.
 *  - **Every person an entry names is in the file**, and every id is unique
 *    in its kind. An id is a UUID, because the receipts are looked up by
 *    theirs and a malformed one must not reach a query.
 *
 * Text is held to generous limits — larger than the forms', since a group may
 * hold text written before a form had its limit — and never shortened. The
 * file as a whole is bounded by the caller (`MAX_RESTORE_BYTES`), and the
 * lists here by counts, so that a caller with no byte limit of its own still
 * cannot hand this an unbounded amount of work.
 *
 * Fields an older export does not carry are optional here. What the restorer
 * does without them is written where it does it (`plan.ts`).
 *
 * Pure: no database, no `server-only`, so every refusal is a unit test.
 */

/** The only `exportVersion` this instance can restore. */
export const SUPPORTED_EXPORT_VERSION = 1;

/**
 * The most JSON one restore reads: 25 MiB.
 *
 * The import's ceiling is a million bytes because it travels in a Server
 * Action, and Next caps an action's body at that. A restore is posted to a
 * route of its own instead, so its ceiling is the one every upload route has:
 * `UPLOAD_CEILING_BYTES`, which the proxy is configured to carry in full (see
 * `src/lib/upload-limit.ts`). At a little over a kilobyte an entry, that is
 * some twenty thousand entries — years of a busy household. It is an estimate
 * from the export's shape, not yet checked against real groups' sizes (the
 * snapshots brief, §4.8, asks for that measurement).
 */
export const MAX_RESTORE_BYTES = UPLOAD_CEILING_BYTES;

/** Counts that bound the work whatever the caller's byte limit. */
export const RESTORE_LIMITS = {
  participants: 2_000,
  entries: 100_000,
  recurring: 2_000,
  occurrences: 20_000,
  receiptsPerEntry: 100,
  splitEntries: 2_000,
} as const;

/** The longest text accepted, field by field. Refused beyond, never cut. */
export const RESTORE_TEXT_LIMITS = {
  groupName: 500,
  groupDescription: 10_000,
  displayName: 500,
  email: 320,
  description: 2_000,
  notes: 20_000,
  category: 100,
  fileName: 500,
  contentType: 200,
  paymentMethod: 200,
  splitValue: 64,
} as const;

const guid = z
  .guid()
  // Postgres hands ids out in lower case; one written in upper case by hand
  // is the same id, and must sort and match as one.
  .transform((value) => value.toLowerCase());

const text = (max: number) => z.string().max(max);

const WHOLE = /^-?\d{1,19}$/;

/**
 * Integer minor units as a decimal string, within the forms' range.
 *
 * Every refinement after the pattern tests the pattern again before it calls
 * `BigInt`: zod runs the refinements of a string whose pattern already failed,
 * and `BigInt("300.01")` throws — which would turn a file with a decimal
 * amount into a raw error instead of a refusal.
 */
const minorUnits = z
  .string()
  .regex(WHOLE, "not an integer amount in minor units")
  .refine((value) => {
    if (!WHOLE.test(value)) return true; // Already refused above.
    const amount = BigInt(value);
    return (
      amount <= MAX_IMPORT_MINOR_UNITS && amount >= -MAX_IMPORT_MINOR_UNITS
    );
  }, "amount out of range");

const nonNegativeMinorUnits = minorUnits.refine(
  (value) => !value.startsWith("-"),
  "negative amount",
);

const positiveMinorUnits = nonNegativeMinorUnits.refine(
  (value) => !WHOLE.test(value) || BigInt(value) > 0n,
  "amount must be above zero",
);

const currency = z
  .string()
  .refine((value) => isSupportedCurrency(value), "unsupported currency");

/** `numeric(30, 12)`: at most eighteen digits before the point, twelve after. */
const rate = z
  .string()
  .regex(/^\d{1,18}(\.\d{1,12})?$/, "not a decimal rate")
  .refine((value) => /[1-9]/.test(value), "rate must be above zero");

const day = z.string().refine(isStorableDate, "not a calendar date");

const instant = z
  .string()
  .max(40)
  .refine((value) => !Number.isNaN(Date.parse(value)), "not a timestamp");

const rateSource = z.enum(["manual", "import", "api"]);
const actorType = z.enum(["user", "guest", "system"]);
const splitMethod = z.enum(SPLIT_METHODS);

const splitEntry = z.object({
  participantId: guid,
  value: text(RESTORE_TEXT_LIMITS.splitValue).optional(),
});

const slug = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,31}$/)
  .nullable()
  .optional()
  .catch(null);

const part = (amount: typeof minorUnits) =>
  z.object({
    participantId: guid,
    displayName: z.string().optional(),
    amount,
    convertedAmount: minorUnits.nullable().optional(),
  });

const expense = z.object({
  id: guid,
  direction: z.enum(["out", "in"]).optional().default("out"),
  description: text(RESTORE_TEXT_LIMITS.description),
  notes: text(RESTORE_TEXT_LIMITS.notes).nullable().optional(),
  category: text(RESTORE_TEXT_LIMITS.category).nullable().optional(),
  subcategory: text(RESTORE_TEXT_LIMITS.category).nullable().optional(),
  amount: nonNegativeMinorUnits,
  currency,
  convertedAmount: nonNegativeMinorUnits.nullable().optional(),
  convertedCurrency: currency.nullable().optional(),
  exchangeRate: rate.nullable().optional(),
  splitMethod,
  expenseDate: day,
  createdAt: instant,
  recurringExpenseId: guid.nullable().optional(),
  attachmentCount: z.number().int().min(0).max(100_000).optional(),
  splitInput: z
    .object({
      method: splitMethod,
      entries: z.array(splitEntry).max(RESTORE_LIMITS.splitEntries),
    })
    .nullable()
    .optional(),
  exchangeRateSource: rateSource.nullable().optional(),
  exchangeRateAt: instant.nullable().optional(),
  createdByParticipantId: guid.nullable().optional(),
  createdByActorType: actorType.optional(),
  attachments: z
    .array(
      z.object({
        id: guid,
        fileName: text(RESTORE_TEXT_LIMITS.fileName),
        contentType: text(RESTORE_TEXT_LIMITS.contentType),
        byteSize: z.string().regex(/^\d{1,15}$/),
      }),
    )
    .max(RESTORE_LIMITS.receiptsPerEntry)
    .optional(),
  // Payers never pay a negative amount (the table refuses one); a share may
  // be negative, which is how a credit inside an entry is written.
  payers: z.array(part(nonNegativeMinorUnits)).min(1).max(2_000),
  shares: z.array(part(minorUnits)).min(1).max(2_000),
});

const settlement = z.object({
  id: guid,
  fromParticipantId: guid,
  toParticipantId: guid,
  amount: positiveMinorUnits,
  currency,
  convertedAmount: nonNegativeMinorUnits.nullable().optional(),
  convertedCurrency: currency.nullable().optional(),
  exchangeRate: rate.nullable().optional(),
  settledOn: day,
  notes: text(RESTORE_TEXT_LIMITS.notes).nullable().optional(),
  createdAt: instant,
  paymentMethod: text(RESTORE_TEXT_LIMITS.paymentMethod).nullable().optional(),
  /**
   * Between two places since merged into one (`modules/groups/merge.ts`):
   * the same person at both ends. Absent from files written before merging
   * existed, when no repayment could be one.
   */
  betweenOwnPlaces: z.boolean().optional().default(false),
  exchangeRateSource: rateSource.nullable().optional(),
  exchangeRateAt: instant.nullable().optional(),
  createdByParticipantId: guid.nullable().optional(),
  createdByActorType: actorType.optional(),
});

const recurring = z.object({
  id: guid,
  direction: z.enum(["out", "in"]).optional().default("out"),
  description: text(RESTORE_TEXT_LIMITS.description),
  notes: text(RESTORE_TEXT_LIMITS.notes).nullable().optional(),
  category: text(RESTORE_TEXT_LIMITS.category).nullable().optional(),
  subcategory: text(RESTORE_TEXT_LIMITS.category).nullable().optional(),
  amount: positiveMinorUnits,
  currency,
  exchangeRate: rate.nullable().optional(),
  exchangeRateSource: rateSource.nullable().optional(),
  frequency: z.enum(RECURRENCE_FREQUENCIES),
  interval: z.number().int().min(1).max(1_000),
  weekday: z.number().int().min(1).max(7).nullable(),
  weekOfMonth: z
    .union([
      z.literal(1),
      z.literal(2),
      z.literal(3),
      z.literal(4),
      z.literal("last"),
    ])
    .nullable(),
  dayOfMonth: z.number().int().min(1).max(31).nullable(),
  monthOfYear: z.number().int().min(1).max(12).nullable(),
  startDate: day,
  endDate: day.nullable(),
  occurrenceCount: z.number().int().min(1).max(1_000_000).nullable(),
  paused: z.boolean(),
  timezone: z.string().max(100).refine(isSupportedTimezone, "unknown timezone"),
  generatedCount: z.number().int().min(0).optional(),
  payers: z
    .array(z.object({ participantId: guid, amount: nonNegativeMinorUnits }))
    .max(2_000)
    .optional(),
  splitMethod: splitMethod.optional(),
  splitEntries: z.array(splitEntry).max(RESTORE_LIMITS.splitEntries).optional(),
  nextRunAt: instant.nullable().optional(),
  lastRunAt: instant.nullable().optional(),
  createdAt: instant.optional(),
  createdByParticipantId: guid.nullable().optional(),
  createdByActorType: actorType.optional(),
  occurrences: z
    .array(z.object({ occurrenceDate: day, expenseId: guid.nullable() }))
    .max(RESTORE_LIMITS.occurrences)
    .optional(),
});

const participant = z.object({
  id: guid,
  displayName: text(RESTORE_TEXT_LIMITS.displayName).refine(
    (value) => value.trim() !== "",
    "empty name",
  ),
  email: text(RESTORE_TEXT_LIMITS.email).nullable().optional(),
  role: z.enum(["owner", "member", "guest"]),
  hasAccount: z.boolean().optional(),
  removedAt: instant.nullable().optional(),
  createdAt: instant.optional(),
});

const snapshotShape = z.object({
  balancia: z.object({
    exportVersion: z.literal(SUPPORTED_EXPORT_VERSION),
    exportedAt: instant,
  }),
  group: z.object({
    id: guid,
    name: text(RESTORE_TEXT_LIMITS.groupName),
    currencyMode: z.enum(["separate", "converted"]),
    baseCurrency: currency.nullable(),
    timezone: z
      .string()
      .max(100)
      .refine(isSupportedTimezone, "unknown timezone"),
    archivedAt: instant.nullable().optional(),
    description: text(RESTORE_TEXT_LIMITS.groupDescription)
      .nullable()
      .optional(),
    // Decoration: something unreadable is dropped rather than refused.
    icon: slug,
    iconColor: slug,
    defaultSplit: z
      .object({
        method: splitMethod,
        includedIds: z.array(guid).max(RESTORE_LIMITS.splitEntries),
        values: z.record(z.string(), text(RESTORE_TEXT_LIMITS.splitValue)),
      })
      .nullable()
      .optional()
      .catch(null),
  }),
  participants: z.array(participant).min(1).max(RESTORE_LIMITS.participants),
  expenses: z.array(expense).max(RESTORE_LIMITS.entries),
  settlements: z.array(settlement).max(RESTORE_LIMITS.entries),
  recurringExpenses: z
    .array(recurring)
    .max(RESTORE_LIMITS.recurring)
    .optional()
    .default([]),
});

export type Snapshot = z.infer<typeof snapshotShape>;
/** What a file may hold for `parseSnapshot` to accept it, before defaults. */
export type SnapshotInput = z.input<typeof snapshotShape>;
export type SnapshotExpense = Snapshot["expenses"][number];
export type SnapshotSettlement = Snapshot["settlements"][number];
export type SnapshotRecurring = Snapshot["recurringExpenses"][number];

type Issue = (message: string, path: (string | number)[]) => void;

function sum(values: readonly string[]): bigint {
  return values.reduce((total, value) => total + BigInt(value), 0n);
}

function unique(
  ids: readonly string[],
  what: string,
  issue: Issue,
  path: (string | number)[],
): void {
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) issue(`${what} ${id} appears twice`, path);
    seen.add(id);
  }
}

/** All three of a conversion, or none of it. */
function conversionWhole(
  entry: {
    convertedAmount?: string | null;
    convertedCurrency?: string | null;
    exchangeRate?: string | null;
  },
  issue: Issue,
  path: (string | number)[],
): boolean {
  const present = [
    entry.convertedAmount,
    entry.convertedCurrency,
    entry.exchangeRate,
  ].filter((value) => value !== null && value !== undefined).length;
  if (present !== 0 && present !== 3) {
    issue("a conversion must have its amount, currency and rate", path);
  }
  return present === 3;
}

/** The checks that need more than one field: sums, references, uniqueness. */
function checkWhole(snapshot: Snapshot, issue: Issue): void {
  const people = new Set(snapshot.participants.map((person) => person.id));
  const known = (id: string, path: (string | number)[]) => {
    if (!people.has(id)) issue(`names a person not in the file: ${id}`, path);
  };

  unique(
    snapshot.participants.map((person) => person.id),
    "person",
    issue,
    ["participants"],
  );
  unique(
    snapshot.expenses.map((entry) => entry.id),
    "expense",
    issue,
    ["expenses"],
  );
  unique(
    snapshot.settlements.map((entry) => entry.id),
    "repayment",
    issue,
    ["settlements"],
  );
  unique(
    snapshot.recurringExpenses.map((entry) => entry.id),
    "recurring expense",
    issue,
    ["recurringExpenses"],
  );
  unique(
    snapshot.expenses.flatMap((entry) =>
      (entry.attachments ?? []).map((receipt) => receipt.id),
    ),
    "receipt",
    issue,
    ["expenses"],
  );

  if (
    snapshot.group.currencyMode === "converted" &&
    snapshot.group.baseCurrency === null
  ) {
    issue("a converted group needs a base currency", ["group", "baseCurrency"]);
  }

  snapshot.expenses.forEach((entry, index) => {
    const path = ["expenses", index];
    const total = BigInt(entry.amount);

    for (const [name, list] of [
      ["payers", entry.payers],
      ["shares", entry.shares],
    ] as const) {
      list.forEach((item, at) =>
        known(item.participantId, [...path, name, at]),
      );
    }
    unique(
      entry.payers.map((payer) => payer.participantId),
      "payer",
      issue,
      [...path, "payers"],
    );
    unique(
      entry.shares.map((share) => share.participantId),
      "share",
      issue,
      [...path, "shares"],
    );
    if (sum(entry.payers.map((payer) => payer.amount)) !== total) {
      issue("payers do not add up to the amount", [...path, "payers"]);
    }
    if (sum(entry.shares.map((share) => share.amount)) !== total) {
      issue("shares do not add up to the amount", [...path, "shares"]);
    }

    const converted = conversionWhole(entry, issue, path);
    const parts = [...entry.payers, ...entry.shares];
    const withConverted = parts.filter(
      (item) =>
        item.convertedAmount !== null && item.convertedAmount !== undefined,
    ).length;
    if (!converted && withConverted > 0) {
      issue("converted parts on an entry that was not converted", path);
    }
    if (converted) {
      const convertedTotal = BigInt(entry.convertedAmount as string);
      if (withConverted !== 0 && withConverted !== parts.length) {
        issue("some converted parts are missing", path);
      }
      if (withConverted === parts.length) {
        if (
          sum(entry.payers.map((payer) => payer.convertedAmount as string)) !==
          convertedTotal
        ) {
          issue("converted payers do not add up", [...path, "payers"]);
        }
        if (
          sum(entry.shares.map((share) => share.convertedAmount as string)) !==
          convertedTotal
        ) {
          issue("converted shares do not add up", [...path, "shares"]);
        }
      }
    }

    entry.splitInput?.entries.forEach((item, at) =>
      known(item.participantId, [...path, "splitInput", at]),
    );
    if (entry.createdByParticipantId) {
      known(entry.createdByParticipantId, [...path, "createdByParticipantId"]);
    }
  });

  snapshot.settlements.forEach((entry, index) => {
    const path = ["settlements", index];
    known(entry.fromParticipantId, [...path, "fromParticipantId"]);
    known(entry.toParticipantId, [...path, "toParticipantId"]);
    // One person at both ends only where a merge made it so, and marked; the
    // mark only where it is true. The balances leave such a repayment out by
    // its two ends, so the file has to agree with itself both ways.
    const samePerson = entry.fromParticipantId === entry.toParticipantId;
    if (samePerson && !entry.betweenOwnPlaces) {
      issue("a repayment from somebody to themselves", path);
    }
    if (!samePerson && entry.betweenOwnPlaces) {
      issue("marked as between one person's own places, but names two", path);
    }
    conversionWhole(entry, issue, path);
    if (entry.createdByParticipantId) {
      known(entry.createdByParticipantId, [...path, "createdByParticipantId"]);
    }
  });

  snapshot.recurringExpenses.forEach((entry, index) => {
    const path = ["recurringExpenses", index];
    entry.payers?.forEach((payer, at) =>
      known(payer.participantId, [...path, "payers", at]),
    );
    entry.splitEntries?.forEach((item, at) =>
      known(item.participantId, [...path, "splitEntries", at]),
    );
    if (entry.createdByParticipantId) {
      known(entry.createdByParticipantId, [...path, "createdByParticipantId"]);
    }
    if (entry.payers && entry.payers.length > 0) {
      if (
        sum(entry.payers.map((payer) => payer.amount)) !== BigInt(entry.amount)
      ) {
        issue("payers do not add up to the amount", [...path, "payers"]);
      }
    }
    // The table's own rules for a schedule, checked here so that they are
    // refused as a file and not as a database error halfway through.
    if (entry.endDate !== null && entry.endDate < entry.startDate) {
      issue("ends before it starts", path);
    }
    if (entry.endDate !== null && entry.occurrenceCount !== null) {
      issue("ends both on a date and after a count", path);
    }
    if (
      entry.weekOfMonth !== null &&
      (entry.dayOfMonth !== null || entry.weekday === null)
    ) {
      issue("names a week of the month without a weekday", path);
    }
    unique(
      (entry.occurrences ?? []).map((item) => item.occurrenceDate),
      "occurrence",
      issue,
      [...path, "occurrences"],
    );
  });
}

export type SnapshotRefusal =
  /** No `balancia` envelope: not an export at all. */
  | { readonly code: "not-an-export" }
  /** Written by a newer Balancia than this one. */
  | { readonly code: "too-new" }
  /** An export, but something in it is wrong. */
  | { readonly code: "invalid"; readonly issues: readonly string[] };

export type ParsedSnapshot =
  | { readonly ok: true; readonly snapshot: Snapshot }
  | ({ readonly ok: false } & SnapshotRefusal);

/** How many problems a refusal lists. The first few say what is wrong. */
const MAX_ISSUES = 20;

/**
 * Reads `input` as one group's export, or says why it cannot be.
 *
 * The version is looked at first and on its own: a file from a newer
 * Balancia is refused as that, whatever else it holds, because a field this
 * instance does not know may be exactly the one that would have changed the
 * answer.
 */
export function parseSnapshot(input: unknown): ParsedSnapshot {
  const envelope =
    typeof input === "object" && input !== null
      ? (input as { balancia?: unknown }).balancia
      : undefined;
  const version =
    typeof envelope === "object" && envelope !== null
      ? (envelope as { exportVersion?: unknown }).exportVersion
      : undefined;
  if (typeof version !== "number") return { ok: false, code: "not-an-export" };
  if (version > SUPPORTED_EXPORT_VERSION) return { ok: false, code: "too-new" };

  const parsed = snapshotShape.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      code: "invalid",
      issues: parsed.error.issues
        .slice(0, MAX_ISSUES)
        .map((item) => `${item.path.join(".")}: ${item.message}`),
    };
  }

  const issues: string[] = [];
  checkWhole(parsed.data, (message, path) => {
    if (issues.length < MAX_ISSUES)
      issues.push(`${path.join(".")}: ${message}`);
  });
  if (issues.length > 0) return { ok: false, code: "invalid", issues };

  return { ok: true, snapshot: parsed.data };
}
