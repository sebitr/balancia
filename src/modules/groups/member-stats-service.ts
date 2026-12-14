import "server-only";
import { and, asc, eq, isNull } from "drizzle-orm";
import { getDb, type Database } from "@/lib/db/client";
import {
  expensePayers,
  expenseShares,
  expenses,
  participants,
  settlements,
} from "@/lib/db/schema";
import type { GroupAccess } from "@/lib/security/authorization";
import { CurrencyConfigurationError } from "@/modules/currencies/conversion";
import { ledgerCurrencyOf } from "@/modules/currencies/display";
import {
  computeMemberStats,
  type MemberStats,
  type StatsEntryFact,
  type StatsSettlementFact,
} from "./member-stats";

/**
 * The facts behind one member's statistics.
 *
 * Balances are not derived here — `loadGroupBalances` remains the only place a
 * position comes from, and the member screen reads its headline from there.
 * What this loads is the *history* that screen reports on: descriptions,
 * categories, calendar days and the instants rows were written, none of which
 * a balance needs and all of which a statistic does.
 *
 * The one thing it repeats is the choice of amount column, because that choice
 * is what "the currency this group balances in" means: a converted group reads
 * the frozen converted figure, a separate one reads what was actually typed.
 * Getting it wrong here would put a chart in a different currency from the
 * position above it.
 *
 * That includes the one exception to it: a foreign row a converted group holds
 * no rate for — an import, a restored backup — has no base figure, so it stays
 * out of the base currency's figures and is counted under its own, where
 * `ledgerCurrencyOf` puts its balance too.
 */
export async function loadMemberStats(
  access: Pick<GroupAccess, "groupId" | "group">,
  participantId: string,
  options: { db?: Database; now?: Date } = {},
): Promise<MemberStats> {
  const db = options.db ?? getDb();
  const { groupId, group } = access;
  const converts = group.currencyMode === "converted";

  if (converts && !group.baseCurrency) {
    throw new CurrencyConfigurationError(
      "A converted-currency group must define a base currency",
    );
  }

  const [entryRows, payerRows, shareRows, settlementRows, memberRows] =
    await Promise.all([
      db
        .select({
          id: expenses.id,
          description: expenses.description,
          category: expenses.category,
          direction: expenses.direction,
          expenseDate: expenses.expenseDate,
          createdAt: expenses.createdAt,
          currency: expenses.currency,
          convertedCurrency: expenses.convertedCurrency,
        })
        .from(expenses)
        .where(and(eq(expenses.groupId, groupId), isNull(expenses.deletedAt))),
      db
        .select({
          expenseId: expensePayers.expenseId,
          participantId: expensePayers.participantId,
          amount: expensePayers.amount,
          convertedAmount: expensePayers.convertedAmount,
        })
        .from(expensePayers)
        .innerJoin(expenses, eq(expenses.id, expensePayers.expenseId))
        .where(and(eq(expenses.groupId, groupId), isNull(expenses.deletedAt))),
      db
        .select({
          expenseId: expenseShares.expenseId,
          participantId: expenseShares.participantId,
          amount: expenseShares.amount,
          convertedAmount: expenseShares.convertedAmount,
        })
        .from(expenseShares)
        .innerJoin(expenses, eq(expenses.id, expenseShares.expenseId))
        .where(and(eq(expenses.groupId, groupId), isNull(expenses.deletedAt))),
      db
        .select({
          id: settlements.id,
          settledOn: settlements.settledOn,
          createdAt: settlements.createdAt,
          currency: settlements.currency,
          convertedAmount: settlements.convertedAmount,
          convertedCurrency: settlements.convertedCurrency,
          amount: settlements.amount,
          fromParticipantId: settlements.fromParticipantId,
          toParticipantId: settlements.toParticipantId,
        })
        .from(settlements)
        .where(
          and(
            eq(settlements.groupId, groupId),
            isNull(settlements.deletedAt),
            // Between two places since merged into one: inert, and counted
            // as a payment by one person to themselves it would be both.
            eq(settlements.betweenOwnPlaces, false),
          ),
        ),
      db
        .select({
          id: participants.id,
          displayName: participants.displayName,
          removedAt: participants.removedAt,
        })
        .from(participants)
        .where(eq(participants.groupId, groupId))
        .orderBy(asc(participants.createdAt), asc(participants.id)),
    ]);

  // A row's allocations carry a converted amount exactly when the row does, so
  // the amount picked always matches the currency `currencyOf` names.
  const pick = (original: bigint, converted: bigint | null): bigint =>
    converts ? (converted ?? original) : original;
  const currencyOf = (row: {
    currency: string;
    convertedCurrency: string | null;
  }): string => ledgerCurrencyOf(row, group.currencyMode);

  const payersByEntry = new Map<
    string,
    { participantId: string; amount: bigint }[]
  >();
  for (const row of payerRows) {
    const list = payersByEntry.get(row.expenseId) ?? [];
    list.push({
      participantId: row.participantId,
      amount: pick(row.amount, row.convertedAmount),
    });
    payersByEntry.set(row.expenseId, list);
  }

  const sharesByEntry = new Map<
    string,
    { participantId: string; amount: bigint }[]
  >();
  for (const row of shareRows) {
    const list = sharesByEntry.get(row.expenseId) ?? [];
    list.push({
      participantId: row.participantId,
      amount: pick(row.amount, row.convertedAmount),
    });
    sharesByEntry.set(row.expenseId, list);
  }

  const facts: StatsEntryFact[] = entryRows.map((row) => ({
    id: row.id,
    description: row.description,
    category: row.category,
    direction: row.direction,
    expenseDate: row.expenseDate,
    createdAt: row.createdAt,
    currency: currencyOf(row),
    payers: payersByEntry.get(row.id) ?? [],
    shares: sharesByEntry.get(row.id) ?? [],
  }));

  const settlementFacts: StatsSettlementFact[] = settlementRows.map((row) => ({
    id: row.id,
    settledOn: row.settledOn,
    createdAt: row.createdAt,
    currency: currencyOf(row),
    fromParticipantId: row.fromParticipantId,
    toParticipantId: row.toParticipantId,
    amount: pick(row.amount, row.convertedAmount),
  }));

  return computeMemberStats({
    facts,
    settlements: settlementFacts,
    participantId,
    names: new Map(memberRows.map((row) => [row.id, row.displayName])),
    // Somebody who has left still spent what they spent, but "an even split
    // would be" is about the people carrying the group now.
    memberCount: memberRows.filter((row) => row.removedAt === null).length,
    timezone: group.timezone,
    now: options.now ?? new Date(),
    leadCurrency: converts ? group.baseCurrency : null,
  });
}
