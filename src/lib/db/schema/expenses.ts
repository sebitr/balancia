import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  index,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { groups, participants } from "./groups";
import { recurringExpenses } from "./recurring";
import {
  actorTypeEnum,
  entryDirectionEnum,
  exchangeRateSourceEnum,
  splitMethodEnum,
} from "./enums";

/**
 * How the money tables refuse to outlive the people they name.
 *
 * A participant who appears on an expense or a settlement must not be deleted
 * out from under it — that would silently rewrite a balance. `restrict` used to
 * say so, and it was wrong: Postgres checks `restrict` *immediately*, before
 * the rest of the statement runs, so it fired even when the referencing rows
 * were themselves about to be cascade-deleted. Deleting a group cascades to
 * participants and to expenses at once, and the participant leg tripped the
 * check before the expense leg had cleared the shares — so deleting any group
 * that had ever recorded an expense failed outright.
 *
 * `no action` is the same guarantee, checked at the end of the transaction
 * instead of mid-statement. Deleting a lone participant who is on an expense is
 * still refused; deleting the whole group now succeeds, because by commit time
 * the shares are gone too.
 *
 * The deferral is the load-bearing half and Drizzle cannot express it, so the
 * constraints are declared `DEFERRABLE INITIALLY DEFERRED` in a hand-written
 * migration (`0008_deferred_participant_refs.sql`). Keep this value at
 * `no action` — drizzle-kit compares only the action, so a change back to
 * `restrict` would generate a migration that reintroduces the bug.
 */
const PARTICIPANT_ON_DELETE = "no action" as const;

/**
 * An expense, or an income — one table, told apart by `direction`.
 *
 * Money columns are `bigint` holding integer minor units — never numeric,
 * never float. Drizzle is configured with `mode: "bigint"` so values arrive in
 * TypeScript as `bigint` rather than a lossy `number`.
 *
 * `amount` stays positive whichever way the money went; `direction` says which
 * way to apply it. Storing income as a negative expense would have made every
 * `SUM(amount)` in the codebase quietly wrong, and every reader would have had
 * to remember the convention.
 *
 * Currency handling:
 *   - `amount` / `currency` are always what the user entered.
 *   - In a converted group with a foreign currency, `convertedAmount`,
 *     `exchangeRate`, `exchangeRateSource` and `exchangeRateAt` freeze the
 *     conversion at write time. Reads use the stored value; rates are never
 *     re-applied to history.
 */
export const expenses = pgTable(
  "expenses",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    /**
     * `out` for spending, `in` for money received on the group's behalf.
     * Defaulted so every row written before income existed reads as spending.
     */
    direction: entryDirectionEnum("direction").notNull().default("out"),
    description: text("description").notNull(),
    notes: text("notes"),
    category: text("category"),
    /**
     * An optional refinement of `category` — `fuel` under `transport`.
     *
     * Plain text like its parent, and nullable on purpose: an expense filed as
     * `home` with nothing under it is complete, not half-entered. The pair is
     * what has to be consistent, and `isValidSubcategory` enforces that at
     * every write boundary rather than a constraint here — the column also
     * holds values written before a category was retired, and a check that
     * rejected them would turn an old row into an unreadable one.
     */
    subcategory: text("subcategory"),
    amount: bigint("amount", { mode: "bigint" }).notNull(),
    currency: text("currency").notNull(),
    convertedAmount: bigint("converted_amount", { mode: "bigint" }),
    convertedCurrency: text("converted_currency"),
    exchangeRate: numeric("exchange_rate", { precision: 30, scale: 12 }),
    exchangeRateSource: exchangeRateSourceEnum("exchange_rate_source"),
    exchangeRateAt: timestamp("exchange_rate_at", { withTimezone: true }),
    splitMethod: splitMethodEnum("split_method").notNull(),
    /**
     * The original split inputs (percentages, shares, exact amounts) keyed by
     * participant, so the edit form can restore exactly what was chosen. The
     * authoritative allocations live in `expense_shares`.
     */
    splitInput: jsonb("split_input"),
    /** Calendar date of the expense in the group's timezone. */
    expenseDate: date("expense_date").notNull(),
    createdByActorType: actorTypeEnum("created_by_actor_type").notNull(),
    /** Participant who recorded it (a user or a guest, both are participants). */
    createdByParticipantId: uuid("created_by_participant_id").references(
      () => participants.id,
      { onDelete: "set null" },
    ),
    /**
     * Set when generated from a recurring template. The reference is declared
     * lazily because `recurring_expenses` also points back at this table; the
     * explicit return type keeps TypeScript from chasing the cycle.
     */
    recurringExpenseId: uuid("recurring_expense_id").references(
      (): AnyPgColumn => recurringExpenses.id,
      { onDelete: "set null" },
    ),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    index("expenses_group_date_idx").on(
      table.groupId,
      table.expenseDate.desc(),
      table.createdAt.desc(),
    ),
    index("expenses_group_active_idx")
      .on(table.groupId)
      .where(sql`${table.deletedAt} IS NULL`),
    index("expenses_recurring_idx").on(table.recurringExpenseId),
    // The author column is a `set null` target that nothing else indexes, so
    // removing a participant scanned this table once per row it cleared.
    index("expenses_created_by_idx").on(table.createdByParticipantId),
    check("expenses_amount_non_negative", sql`${table.amount} >= 0`),
    check("expenses_currency_format", sql`${table.currency} ~ '^[A-Z]{3}$'`),
    check(
      "expenses_conversion_complete",
      sql`(${table.convertedAmount} IS NULL AND ${table.exchangeRate} IS NULL AND ${table.convertedCurrency} IS NULL)
          OR (${table.convertedAmount} IS NOT NULL AND ${table.exchangeRate} IS NOT NULL AND ${table.convertedCurrency} IS NOT NULL)`,
    ),
    check(
      "expenses_exchange_rate_positive",
      sql`${table.exchangeRate} IS NULL OR ${table.exchangeRate} > 0`,
    ),
  ],
);

/**
 * Who paid, and how much. An expense may have several payers; their
 * contributions must sum to the expense amount (enforced in the service layer
 * inside the same transaction that writes them).
 */
export const expensePayers = pgTable(
  "expense_payers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    expenseId: uuid("expense_id")
      .notNull()
      .references(() => expenses.id, { onDelete: "cascade" }),
    participantId: uuid("participant_id")
      .notNull()
      .references(() => participants.id, { onDelete: PARTICIPANT_ON_DELETE }),
    /** Minor units in the expense's own currency. */
    amount: bigint("amount", { mode: "bigint" }).notNull(),
    /** Minor units in the group base currency, when the group converts. */
    convertedAmount: bigint("converted_amount", { mode: "bigint" }),
  },
  (table) => [
    uniqueIndex("expense_payers_expense_participant_unique").on(
      table.expenseId,
      table.participantId,
    ),
    index("expense_payers_participant_idx").on(table.participantId),
    check("expense_payers_amount_non_negative", sql`${table.amount} >= 0`),
  ],
);

/**
 * Final per-participant allocations, already normalized from whatever split
 * method was used. Balances read only this table, so they are independent of
 * how the split was expressed.
 */
export const expenseShares = pgTable(
  "expense_shares",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    expenseId: uuid("expense_id")
      .notNull()
      .references(() => expenses.id, { onDelete: "cascade" }),
    participantId: uuid("participant_id")
      .notNull()
      .references(() => participants.id, { onDelete: PARTICIPANT_ON_DELETE }),
    amount: bigint("amount", { mode: "bigint" }).notNull(),
    convertedAmount: bigint("converted_amount", { mode: "bigint" }),
  },
  (table) => [
    uniqueIndex("expense_shares_expense_participant_unique").on(
      table.expenseId,
      table.participantId,
    ),
    index("expense_shares_participant_idx").on(table.participantId),
  ],
);

/**
 * A repayment between two participants. Settlements move balances without
 * being spending: totals and per-category reporting ignore them.
 */
export const settlements = pgTable(
  "settlements",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    fromParticipantId: uuid("from_participant_id")
      .notNull()
      .references(() => participants.id, { onDelete: PARTICIPANT_ON_DELETE }),
    toParticipantId: uuid("to_participant_id")
      .notNull()
      .references(() => participants.id, { onDelete: PARTICIPANT_ON_DELETE }),
    amount: bigint("amount", { mode: "bigint" }).notNull(),
    currency: text("currency").notNull(),
    convertedAmount: bigint("converted_amount", { mode: "bigint" }),
    convertedCurrency: text("converted_currency"),
    exchangeRate: numeric("exchange_rate", { precision: 30, scale: 12 }),
    exchangeRateSource: exchangeRateSourceEnum("exchange_rate_source"),
    exchangeRateAt: timestamp("exchange_rate_at", { withTimezone: true }),
    notes: text("notes"),
    /**
     * How the money actually changed hands — "TWINT", "Cash", "Revolut".
     *
     * Free text rather than an enum: the picker offers a known list, but
     * payment habits are regional and change faster than migrations, and a
     * method nobody has heard of is still worth recording verbatim.
     */
    paymentMethod: text("payment_method"),
    settledOn: date("settled_on").notNull(),
    /**
     * A repayment between two places that have since been merged into one
     * (§10 rule 3 of `docs/design/people-across-groups.md`): "Benji paid Ben
     * CHF 50", after Benji turned out to be Ben.
     *
     * Kept rather than deleted, because it happened, and marked, because its
     * payer and its receiver are now the same place. It nets to nothing for
     * them and moves nobody else, so the balances leave it out, and so does
     * anything that adds repayments up; a list shows it, saying whose own
     * places it was between. The check below allows one person on both ends
     * only with this set, so an ordinary write still cannot record somebody
     * paying themselves — only a merge marks one.
     */
    betweenOwnPlaces: boolean("between_own_places").notNull().default(false),
    createdByActorType: actorTypeEnum("created_by_actor_type").notNull(),
    createdByParticipantId: uuid("created_by_participant_id").references(
      () => participants.id,
      { onDelete: "set null" },
    ),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    index("settlements_group_date_idx").on(
      table.groupId,
      table.settledOn.desc(),
      table.createdAt.desc(),
    ),
    index("settlements_group_active_idx")
      .on(table.groupId)
      .where(sql`${table.deletedAt} IS NULL`),
    index("settlements_from_idx").on(table.fromParticipantId),
    index("settlements_to_idx").on(table.toParticipantId),
    // As above: the two directional columns are indexed, the author column was
    // not, and it is a foreign key that participant removal has to clear.
    index("settlements_created_by_idx").on(table.createdByParticipantId),
    check("settlements_amount_positive", sql`${table.amount} > 0`),
    check("settlements_currency_format", sql`${table.currency} ~ '^[A-Z]{3}$'`),
    check(
      "settlements_distinct_parties",
      sql`${table.fromParticipantId} <> ${table.toParticipantId} OR ${table.betweenOwnPlaces}`,
    ),
    check(
      "settlements_conversion_complete",
      sql`(${table.convertedAmount} IS NULL AND ${table.exchangeRate} IS NULL AND ${table.convertedCurrency} IS NULL)
          OR (${table.convertedAmount} IS NOT NULL AND ${table.exchangeRate} IS NOT NULL AND ${table.convertedCurrency} IS NOT NULL)`,
    ),
  ],
);

/**
 * Keys a client generated for entries it wrote before the server had heard of
 * them — the offline outbox's protection against writing an expense twice.
 *
 * The shape is `imported_fingerprints`: a group, a key that is unique within
 * it, and the row that key produced. A replay looks the key up, finds the
 * entry it already made, and hands back that id instead of a second one.
 *
 * What is *not* the same is where the key comes from, and the difference
 * matters. An import fingerprint is a hash of what the row means, because two
 * exports of one transaction have nothing else in common. Here the client is
 * the same device that queued the entry, so it mints a random key and keeps it
 * with the payload — which is the only way two genuinely identical entries can
 * both land. Four people splitting the same €3 coffee twice in one afternoon is
 * two expenses, and a content hash would silently eat the second.
 *
 * `entityId` carries no foreign key, as in `imported_fingerprints`: the row it
 * names may be soft-deleted later, and the key must go on being spent — a
 * replay arriving after somebody deleted the entry must not resurrect it.
 */
export const entryClientKeys = pgTable(
  "entry_client_keys",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    clientKey: text("client_key").notNull(),
    /**
     * `expense`, `settlement`, `recurring_expense` or `expense_edit` — what
     * the key wrote, and so which table `entityId` is in. The unique index
     * below ignores it, so a key is spent on whichever kind it wrote first;
     * the lookups read it, so a key is never answered with the other kind's
     * id.
     */
    entityType: text("entity_type").notNull(),
    entityId: uuid("entity_id").notNull(),
    /**
     * For `expense_edit`, the version the edit left the expense at — what a
     * replay is answered with, and what lets a later edit from the same device
     * say it follows this one (`updateExpense`). Null for the rest.
     */
    resultVersion: text("result_version"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    // The whole guarantee, in one index. The lookup below it is a fast path;
    // this is what holds when two replays of one entry race each other.
    uniqueIndex("entry_client_keys_group_key_unique").on(
      table.groupId,
      table.clientKey,
    ),
  ],
);
