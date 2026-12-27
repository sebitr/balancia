import "server-only";
import { and, asc, count, eq, inArray, isNull, sql, sum } from "drizzle-orm";
import { unionAll } from "drizzle-orm/pg-core";
import { getDb, type Database } from "@/lib/db/client";
import { oncePerRender } from "@/lib/render-memo";
import {
  expensePayers,
  expenseShares,
  expenses,
  participants,
  settlements,
} from "@/lib/db/schema";
import { CurrencyConfigurationError } from "@/modules/currencies/conversion";
import { ledgerCurrencyOf } from "@/modules/currencies/display";
import { isSpending } from "@/modules/expenses/direction";
import type { GroupAccess } from "@/lib/security/authorization";
import {
  BalanceError,
  balancesSumToZero,
  computeBalances,
  contributionsOf,
  revenuesOf,
  simplifyDebts,
  totalSpendByCurrency,
  type BalanceInputExpense,
  type BalanceInputSettlement,
  type Contribution,
  type CurrencyBalances,
  type Revenue,
  type RepaymentSuggestion,
} from "./engine";

/**
 * Balance service: loads the facts, hands them to the pure engine.
 *
 * The only real work here is choosing which amount column to feed the engine,
 * and which currency's balance it lands in. In a converted group that is the
 * frozen converted amount, in the base currency; an entry already in the base
 * has no conversion and brings its own amount. In a separate group it is always
 * the original, in its own currency.
 *
 * One kind of entry is neither: a foreign row in a converted group that carries
 * no conversion, which is what an import or a restored backup writes. It has
 * no base figure, so it keeps its own amount and its own currency, and the
 * group gets one more balance list — exactly as a separate group would — until
 * somebody re-enters it with a rate. `ledgerCurrencyOf` is that rule.
 *
 * Deleted expenses and settlements are excluded at the query level.
 */

export interface GroupBalances {
  readonly currencies: readonly CurrencyBalances[];
  readonly suggestionsByCurrency: ReadonlyMap<string, RepaymentSuggestion[]>;
  readonly totalSpend: ReadonlyMap<string, bigint>;
  readonly participantNames: ReadonlyMap<string, string>;
  /**
   * What one participant paid and what their share came to, per currency —
   * empty unless `contributionsFor` named someone. It is derived from the same
   * rows the balances are, so asking for it costs no extra query.
   */
  readonly contributions: ReadonlyMap<string, Contribution>;
  /**
   * The same for income: what came in through that participant and what of it
   * is theirs. Kept apart from `contributions` because the two words that fit
   * spending — paid, share — invert their meaning on money coming in.
   */
  readonly revenues: ReadonlyMap<string, Revenue>;
  /**
   * Repayments involving the requested participant, kept as positive
   * magnitudes. Paying moves their position up; receiving moves it down.
   */
  readonly settlementsFor: ReadonlyMap<
    string,
    { readonly paid: bigint; readonly received: bigint }
  >;
  /**
   * Spending facts retained for the overview's period picker. These are the
   * exact normalized rows already used by the balance engine, with the group
   * calendar date added; no second money query or conversion path is needed.
   *
   * The category pair rides along for the spending card's category bars, as
   * stored — the overview normalises it the way the statistics screen does.
   * Null wherever the rows were read without it: see `BalanceRows`.
   */
  readonly spendingFacts: readonly (BalanceInputExpense & {
    readonly expenseDate: string;
    readonly category: string | null;
    readonly subcategory: string | null;
  })[];
}

/** The currency facts assembling a group's balances depends on. */
type GroupCurrencyFacts = Pick<
  GroupAccess["group"],
  "id" | "currencyMode" | "baseCurrency"
>;

/** One group's rows, however they were fetched. */
export interface BalanceRows {
  readonly participants: readonly { id: string; displayName: string }[];
  readonly expenses: readonly {
    id: string;
    // Taken from the column rather than restated, so the two cannot drift.
    direction: (typeof expenses.direction)["_"]["data"];
    expenseDate: string;
    currency: string;
    convertedCurrency: string | null;
    /*
     * Read by the one-group path only, inside the same snapshot as the money,
     * because one group's overview draws its spending by category. The home
     * screen's batch read leaves them out: it draws no category, and would be
     * reading two more columns of every entry in every group for nothing.
     */
    category?: string | null;
    subcategory?: string | null;
  }[];
  readonly payers: readonly {
    expenseId: string;
    participantId: string;
    amount: bigint;
    convertedAmount: bigint | null;
  }[];
  readonly shares: readonly {
    expenseId: string;
    participantId: string;
    amount: bigint;
    convertedAmount: bigint | null;
  }[];
  readonly settlements: readonly {
    id: string;
    fromParticipantId: string;
    toParticipantId: string;
    amount: bigint;
    currency: string;
    convertedAmount: bigint | null;
    convertedCurrency: string | null;
  }[];
}

/**
 * One group's balances.
 *
 * A screen often asks this twice in one render without meaning to: the group
 * overview for its own figures and the reminder list for who owes the reader,
 * the settle-up plan beside that same list, the join screen's summary beside
 * its claimable names. Each ask used to read the group's entire history again,
 * because a position is a fact about all of it. So the rows are read once per
 * render, below, and only the assembly — pure, and cheap next to a round trip —
 * runs per caller. That is why `contributionsFor` is not part of what is
 * remembered: it changes what is derived from the rows, never the rows.
 *
 * A caller holding a handle of its own reads for itself. A transaction can see
 * writes the pool cannot yet, and a memo shared with it would be wrong in both
 * directions; only the application's shared handle is remembered.
 */
export async function loadGroupBalances(
  access: Pick<GroupAccess, "groupId" | "group">,
  options: {
    db?: Database;
    contributionsFor?: string | null;
  } = {},
): Promise<GroupBalances> {
  const { groupId, group } = access;
  const rows =
    options.db === undefined || options.db === getDb()
      ? await readBalanceRowsOnce(groupId)
      : await readBalanceRows(options.db, groupId);

  return assembleBalances(group, rows, options.contributionsFor ?? null);
}

/**
 * The rows, read at most once per server render.
 *
 * `oncePerRender` is scoped to one render and to nothing wider. Every render
 * starts from an empty memo — including the one Next.js runs after a Server
 * Action, which is a new render rather than the tail of the action — and
 * outside a render (the action's own body, a route handler, the worker, a test)
 * it calls straight through. So nothing that has just written can be shown the
 * ledger from before it wrote. Keyed on the group id alone, because it is the
 * only thing the reads depend on.
 */
const readBalanceRowsOnce = oncePerRender((groupId: string) =>
  readBalanceRows(getDb(), groupId),
);

/** The five reads behind one group's balances. */
async function readBalanceRows(
  db: Database,
  groupId: string,
): Promise<BalanceRows> {
  /*
   * The five reads see one snapshot of the group, or the engine can be handed
   * half an edit.
   *
   * Each used to be a statement of its own on the pool, and under PostgreSQL's
   * default READ COMMITTED every statement sees whatever has committed by the
   * time it starts. An edit that committed between the payers and the shares
   * reads left an expense whose old payers met its new shares, and the engine
   * — rightly — refused to balance it: the page failed to load with "Expense …
   * is unbalanced" until somebody reloaded it. REPEATABLE READ takes the
   * snapshot at the first statement and holds it for the rest, and READ ONLY
   * says there is nothing here to serialize against.
   *
   * One after another, not in parallel: a transaction is one connection, and a
   * connection answers one statement at a time however many are sent at it.
   *
   * A caller that passes a transaction of its own gets a savepoint rather than
   * a new snapshot — Drizzle ignores the isolation settings on a nested call —
   * and so reads under whatever that transaction already sees.
   */
  return db.transaction(
    async (tx): Promise<BalanceRows> => {
      const participantRows = await tx
        .select({
          id: participants.id,
          displayName: participants.displayName,
        })
        .from(participants)
        .where(eq(participants.groupId, groupId))
        // Stable ordering: rounding remainders and repayment tie-breaks depend on it.
        .orderBy(asc(participants.createdAt), asc(participants.id));

      const expenseRows = await tx
        .select({
          id: expenses.id,
          direction: expenses.direction,
          expenseDate: expenses.expenseDate,
          currency: expenses.currency,
          convertedCurrency: expenses.convertedCurrency,
          category: expenses.category,
          subcategory: expenses.subcategory,
        })
        .from(expenses)
        .where(and(eq(expenses.groupId, groupId), isNull(expenses.deletedAt)));

      const payerRows = await tx
        .select({
          expenseId: expensePayers.expenseId,
          participantId: expensePayers.participantId,
          amount: expensePayers.amount,
          convertedAmount: expensePayers.convertedAmount,
        })
        .from(expensePayers)
        .innerJoin(expenses, eq(expenses.id, expensePayers.expenseId))
        .where(and(eq(expenses.groupId, groupId), isNull(expenses.deletedAt)));

      const shareRows = await tx
        .select({
          expenseId: expenseShares.expenseId,
          participantId: expenseShares.participantId,
          amount: expenseShares.amount,
          convertedAmount: expenseShares.convertedAmount,
        })
        .from(expenseShares)
        .innerJoin(expenses, eq(expenses.id, expenseShares.expenseId))
        .where(and(eq(expenses.groupId, groupId), isNull(expenses.deletedAt)));

      const settlementRows = await tx
        .select({
          id: settlements.id,
          fromParticipantId: settlements.fromParticipantId,
          toParticipantId: settlements.toParticipantId,
          amount: settlements.amount,
          currency: settlements.currency,
          convertedAmount: settlements.convertedAmount,
          convertedCurrency: settlements.convertedCurrency,
        })
        .from(settlements)
        .where(
          and(eq(settlements.groupId, groupId), isNull(settlements.deletedAt)),
        );

      return {
        participants: participantRows,
        expenses: expenseRows,
        payers: payerRows,
        shares: shareRows,
        settlements: settlementRows,
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

/**
 * Where everybody stands in a group, without the entries behind it: what a
 * list of groups needs, and all of `GroupBalances` it may read.
 */
export type GroupStandings = Pick<
  GroupBalances,
  "currencies" | "suggestionsByCurrency" | "totalSpend" | "participantNames"
> & {
  /** Spending entries. Income is excluded, as everywhere else. */
  readonly expenseCount: number;
};

/**
 * The same balances for many groups, in a fixed number of queries and rows.
 *
 * The home screen shows every group somebody belongs to, and asking
 * `loadGroupBalances` once per group made it cost `1 + 5N` round trips. That
 * became five reads for all the groups at once — of every payer and every
 * share ever recorded in any of them, which the sidebar then did on every
 * screen of the app: 54,000 rows parsed and folded in this process, for
 * fifteen groups' figures, on a page about something else.
 *
 * So PostgreSQL does the adding up. What comes back is one row per person,
 * per side, per currency an entry was written in, however long the history.
 *
 * The engine still does the arithmetic that has rules in it. A balance is
 * linear in the entries — the sum of what each one moves — so all of a group's
 * spending in one currency is handed to it as a single entry with everybody's
 * totals on it, and the direction, the ledger currency, the simplification and
 * the zero-sum refusal are the identical code. What is given up is naming the
 * entry when one does not balance: here it is the group's total that is
 * refused, and the group's own screens, which read every entry, say which.
 */
export async function loadBalancesForGroups(
  groups: readonly GroupCurrencyFacts[],
  options: { db?: Database } = {},
): Promise<Map<string, GroupStandings>> {
  const results = new Map<string, GroupStandings>();
  if (groups.length === 0) return results;

  const db = options.db ?? getDb();
  const groupIds = groups.map((group) => group.id);
  const liveExpense = and(
    inArray(expenses.groupId, groupIds),
    isNull(expenses.deletedAt),
  );

  /*
   * Both sides in one statement, so both come from one snapshot. Read apart,
   * an edit committing between them would leave the old payers beside the new
   * shares, and the engine would refuse the group. See `readBalanceRows`.
   *
   * Grouped by the participant and not by the group as well: a participant is
   * in one group only, and the second uuid made PostgreSQL half as fast again.
   */
  const paid = db
    .select({
      side: sql<"payer" | "share">`'payer'`,
      participantId: expensePayers.participantId,
      direction: expenses.direction,
      currency: expenses.currency,
      convertedCurrency: expenses.convertedCurrency,
      amount: sum(expensePayers.amount).mapWith(BigInt),
      convertedAmount:
        sql`sum(coalesce(${expensePayers.convertedAmount}, ${expensePayers.amount}))`.mapWith(
          BigInt,
        ),
    })
    .from(expensePayers)
    .innerJoin(expenses, eq(expenses.id, expensePayers.expenseId))
    .where(liveExpense)
    .groupBy(
      expensePayers.participantId,
      expenses.direction,
      expenses.currency,
      expenses.convertedCurrency,
    );
  const owed = db
    .select({
      side: sql<"payer" | "share">`'share'`,
      participantId: expenseShares.participantId,
      direction: expenses.direction,
      currency: expenses.currency,
      convertedCurrency: expenses.convertedCurrency,
      amount: sum(expenseShares.amount).mapWith(BigInt),
      convertedAmount:
        sql`sum(coalesce(${expenseShares.convertedAmount}, ${expenseShares.amount}))`.mapWith(
          BigInt,
        ),
    })
    .from(expenseShares)
    .innerJoin(expenses, eq(expenses.id, expenseShares.expenseId))
    .where(liveExpense)
    .groupBy(
      expenseShares.participantId,
      expenses.direction,
      expenses.currency,
      expenses.convertedCurrency,
    );

  const [participantRows, totals, countRows, settlementRows] =
    await Promise.all([
      db
        .select({
          groupId: participants.groupId,
          id: participants.id,
          displayName: participants.displayName,
        })
        .from(participants)
        .where(inArray(participants.groupId, groupIds))
        .orderBy(asc(participants.createdAt), asc(participants.id)),
      unionAll(paid, owed),
      db
        .select({
          groupId: expenses.groupId,
          direction: expenses.direction,
          entries: count(),
        })
        .from(expenses)
        .where(liveExpense)
        .groupBy(expenses.groupId, expenses.direction),
      db
        .select({
          groupId: settlements.groupId,
          id: settlements.id,
          fromParticipantId: settlements.fromParticipantId,
          toParticipantId: settlements.toParticipantId,
          amount: settlements.amount,
          currency: settlements.currency,
          convertedAmount: settlements.convertedAmount,
          convertedCurrency: settlements.convertedCurrency,
        })
        .from(settlements)
        .where(
          and(
            inArray(settlements.groupId, groupIds),
            isNull(settlements.deletedAt),
          ),
        ),
    ]);

  const byGroup = new Map<
    string,
    {
      participants: BalanceRows["participants"][number][];
      expenses: Map<string, BalanceRows["expenses"][number]>;
      payers: BalanceRows["payers"][number][];
      shares: BalanceRows["shares"][number][];
      settlements: BalanceRows["settlements"][number][];
      expenseCount: number;
    }
  >();
  for (const id of groupIds) {
    byGroup.set(id, {
      participants: [],
      expenses: new Map(),
      payers: [],
      shares: [],
      settlements: [],
      expenseCount: 0,
    });
  }

  const groupOf = new Map<string, string>();
  for (const { groupId, ...row } of participantRows) {
    byGroup.get(groupId)?.participants.push(row);
    groupOf.set(row.id, groupId);
  }
  for (const { side, participantId, ...row } of totals) {
    const rows = byGroup.get(groupOf.get(participantId) ?? "");
    if (!rows) {
      // Dropping it would leave a balance quietly wrong.
      throw new BalanceError(
        `Entries reference participant ${participantId}, which is not part of any group asked about`,
      );
    }
    const id = `${row.direction} ${row.currency} ${row.convertedCurrency ?? "unconverted"}`;
    rows.expenses.set(id, {
      id,
      direction: row.direction,
      // Many days and none: standings do not date an entry.
      expenseDate: "",
      currency: row.currency,
      convertedCurrency: row.convertedCurrency,
    });
    (side === "payer" ? rows.payers : rows.shares).push({
      expenseId: id,
      participantId,
      amount: row.amount,
      convertedAmount: row.convertedAmount,
    });
  }
  for (const { groupId, direction, entries } of countRows) {
    const rows = byGroup.get(groupId);
    if (rows && isSpending(direction)) rows.expenseCount += entries;
  }
  for (const { groupId, ...row } of settlementRows) {
    byGroup.get(groupId)?.settlements.push(row);
  }

  for (const group of groups) {
    const rows = byGroup.get(group.id);
    if (!rows) continue;
    const { currencies, suggestionsByCurrency, totalSpend, participantNames } =
      assembleBalances(
        group,
        { ...rows, expenses: [...rows.expenses.values()] },
        null,
      );
    results.set(group.id, {
      currencies,
      suggestionsByCurrency,
      totalSpend,
      participantNames,
      expenseCount: rows.expenseCount,
    });
  }
  return results;
}

/**
 * Turns one group's rows into its balances. Pure: no query, no clock — which
 * is also what makes the currency rules testable without a database.
 *
 * Shared by both loaders above so that batching the reads cannot change an
 * answer — only how many round trips it took to get the rows.
 */
export function assembleBalances(
  group: GroupCurrencyFacts,
  rows: BalanceRows,
  contributionsFor: string | null,
): GroupBalances {
  const groupId = group.id;
  const converts = group.currencyMode === "converted";

  if (converts && !group.baseCurrency) {
    throw new CurrencyConfigurationError(
      "A converted-currency group must define a base currency",
    );
  }

  const participantRows = rows.participants;
  const expenseRows = rows.expenses;
  const payerRows = rows.payers;
  const shareRows = rows.shares;
  const settlementRows = rows.settlements;

  const participantIds = participantRows.map((row) => row.id);
  const participantNames = new Map(
    participantRows.map((row) => [row.id, row.displayName]),
  );

  const payersByExpense = new Map<
    string,
    { participantId: string; amount: bigint }[]
  >();
  const sharesByExpense = new Map<
    string,
    { participantId: string; amount: bigint }[]
  >();

  // An allocation carries a converted amount exactly when its entry does, so
  // the fallback here is the entry kept in its own money — base or foreign —
  // and the amount always matches the currency `ledgerOf` labels it with.
  const pick = (original: bigint, converted: bigint | null): bigint =>
    converts ? (converted ?? original) : original;
  const ledgerOf = (row: {
    currency: string;
    convertedCurrency: string | null;
  }): string => ledgerCurrencyOf(row, group.currencyMode);

  for (const row of payerRows) {
    const list = payersByExpense.get(row.expenseId) ?? [];
    list.push({
      participantId: row.participantId,
      amount: pick(row.amount, row.convertedAmount),
    });
    payersByExpense.set(row.expenseId, list);
  }
  for (const row of shareRows) {
    const list = sharesByExpense.get(row.expenseId) ?? [];
    list.push({
      participantId: row.participantId,
      amount: pick(row.amount, row.convertedAmount),
    });
    sharesByExpense.set(row.expenseId, list);
  }

  const engineExpenses: BalanceInputExpense[] = expenseRows.map((row) => ({
    id: row.id,
    direction: row.direction,
    currency: ledgerOf(row),
    payers: payersByExpense.get(row.id) ?? [],
    shares: sharesByExpense.get(row.id) ?? [],
  }));
  const spendingFacts = expenseRows.map((row) => ({
    id: row.id,
    direction: row.direction,
    expenseDate: row.expenseDate,
    category: row.category ?? null,
    subcategory: row.subcategory ?? null,
    currency: ledgerOf(row),
    payers: payersByExpense.get(row.id) ?? [],
    shares: sharesByExpense.get(row.id) ?? [],
  }));

  /*
   * A repayment between two places that were since merged into one has the
   * same place at both ends (`settlements.betweenOwnPlaces`). It nets to
   * nothing for that person and moves nobody else, so it is left out here,
   * before the engine — which still refuses anyone paying themselves, because
   * only a merge can write one and anything else that does is a fault.
   */
  const engineSettlements: BalanceInputSettlement[] = settlementRows
    .filter((row) => row.fromParticipantId !== row.toParticipantId)
    .map((row) => ({
      id: row.id,
      currency: ledgerOf(row),
      fromParticipantId: row.fromParticipantId,
      toParticipantId: row.toParticipantId,
      amount: pick(row.amount, row.convertedAmount),
    }));

  const computed = computeBalances({
    participantIds,
    expenses: engineExpenses,
    settlements: engineSettlements,
  });

  // A converted group's base currency leads, whatever the alphabet says. It is
  // the list the group was set up to keep, and a screen with room for a single
  // position shows the first one — which, before rows could be left in their
  // own currency, was the only one. The rest follow in code order, as a
  // separate group's do.
  const currencies = converts
    ? [
        ...computed.filter((entry) => entry.currency === group.baseCurrency),
        ...computed.filter((entry) => entry.currency !== group.baseCurrency),
      ]
    : computed;

  // The invariant that makes the rest of the product trustworthy. If it ever
  // fails the data is inconsistent, and showing a number would be worse than
  // failing.
  for (const entry of currencies) {
    if (!balancesSumToZero(entry.balances)) {
      throw new Error(
        `Balance invariant violated for group ${groupId} in ${entry.currency}: balances do not sum to zero`,
      );
    }
  }

  const suggestionsByCurrency = new Map<string, RepaymentSuggestion[]>();
  for (const entry of currencies) {
    suggestionsByCurrency.set(entry.currency, simplifyDebts(entry.balances));
  }

  const settlementsFor = new Map<string, { paid: bigint; received: bigint }>();
  if (contributionsFor) {
    for (const settlement of engineSettlements) {
      if (
        settlement.fromParticipantId !== contributionsFor &&
        settlement.toParticipantId !== contributionsFor
      ) {
        continue;
      }
      const running = settlementsFor.get(settlement.currency) ?? {
        paid: 0n,
        received: 0n,
      };
      settlementsFor.set(settlement.currency, {
        paid:
          running.paid +
          (settlement.fromParticipantId === contributionsFor
            ? settlement.amount
            : 0n),
        received:
          running.received +
          (settlement.toParticipantId === contributionsFor
            ? settlement.amount
            : 0n),
      });
    }
  }

  return {
    currencies,
    suggestionsByCurrency,
    totalSpend: totalSpendByCurrency(engineExpenses),
    participantNames,
    contributions: contributionsFor
      ? contributionsOf(engineExpenses, contributionsFor)
      : new Map(),
    revenues: contributionsFor
      ? revenuesOf(engineExpenses, contributionsFor)
      : new Map(),
    settlementsFor,
    spendingFacts,
  };
}
