import {
  contributionsOf,
  revenuesOf,
  totalSpendByCurrency,
  type BalanceInputExpense,
} from "@/modules/balances/engine";
import { isSpending } from "@/modules/expenses/direction";

/**
 * What everyone paid, was repaid and had as their share, for the People screen.
 *
 * In one currency, because the bars share one scale: a bar in euros over a bar
 * in francs would be two lengths nobody could compare. The others are named
 * under the list and are on each person's page, where the statistics repeat
 * per currency.
 *
 * Which currency leads is the one the group spends in most often — counted in
 * entries, not in minor units, because a single yen row imported without a
 * rate outweighs years of euros by the second measure. A converted group's
 * base currency leads whatever the count, as it heads the statistics: it is
 * the currency the group keeps its books in.
 *
 * Read off the rows the balances were computed from (`spendingFacts`), so the
 * figures cost no query and cannot disagree with the position beside them.
 * Paid and share are spending only, as `contributionsOf` is: neither word
 * survives income.
 *
 * Repaid is what is left of the position once spending and income are taken
 * out of it, which is the repayments and nothing else. Income is taken out by
 * name rather than left in the remainder, or a rent cheque somebody is holding
 * would read as money they had been repaid.
 */
export interface PeopleLedger {
  /** The currency the figures below are in. */
  readonly currency: string;
  /** Every other currency the group spends in, for the line under the table. */
  readonly others: readonly string[];
  /** What the group has spent, per currency, the leading one first. */
  readonly spent: readonly {
    readonly minorUnits: string;
    readonly currency: string;
  }[];
  /** Per participant, in minor units. Absent means nothing at all. */
  readonly figures: Readonly<Record<string, LedgerFigures>>;
}

export interface LedgerFigures {
  readonly paid: string;
  readonly share: string;
  /** Net: positive paid back to the group, negative got back from it. */
  readonly repaid: string;
}

/** Where everybody stands in one currency, as the balances hold it. */
interface CurrencyPositions {
  readonly currency: string;
  readonly balances: readonly {
    readonly participantId: string;
    readonly amount: bigint;
  }[];
}

export function peopleLedger(
  facts: readonly BalanceInputExpense[],
  participantIds: readonly string[],
  /** A converted group's base currency, which leads when it is spent in. */
  lead: string | null,
  positions: readonly CurrencyPositions[],
): PeopleLedger | null {
  const entries = new Map<string, number>();
  for (const fact of facts) {
    if (!isSpending(fact.direction)) continue;
    entries.set(fact.currency, (entries.get(fact.currency) ?? 0) + 1);
  }
  if (entries.size === 0) return null;

  const ordered = [...entries.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([currency]) => currency);
  const currency =
    lead !== null && ordered.includes(lead) ? lead : (ordered[0] ?? "");

  const standing = new Map(
    positions
      .find((entry) => entry.currency === currency)
      ?.balances.map((balance) => [balance.participantId, balance.amount]),
  );

  const figures: Record<string, LedgerFigures> = {};
  for (const id of participantIds) {
    const { paid, share } = contributionsOf(facts, id).get(currency) ?? {
      paid: 0n,
      share: 0n,
    };
    const { received, credited } = revenuesOf(facts, id).get(currency) ?? {
      received: 0n,
      credited: 0n,
    };
    const repaid =
      (standing.get(id) ?? 0n) - (paid - share) - (credited - received);
    if (paid === 0n && share === 0n && repaid === 0n) continue;
    figures[id] = {
      paid: paid.toString(),
      share: share.toString(),
      repaid: repaid.toString(),
    };
  }

  const totals = totalSpendByCurrency(facts);
  const others = ordered.filter((other) => other !== currency);

  return {
    currency,
    others,
    spent: [currency, ...others].map((code) => ({
      minorUnits: (totals.get(code) ?? 0n).toString(),
      currency: code,
    })),
    figures,
  };
}
