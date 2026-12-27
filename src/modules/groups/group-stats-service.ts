import "server-only";
import type { Database } from "@/lib/db/client";
import type { GroupAccess } from "@/lib/security/authorization";
import {
  assembleBalances,
  ledgerOf,
  loadLedgerRows,
} from "@/modules/balances/service";
import { computeGroupStats, type GroupStats } from "./group-stats";
import {
  computeSpendingReport,
  type SpendingReport,
  type SpendingReportInput,
} from "./spending-report";

/**
 * The facts behind a group's statistics, as the mobile API answers them.
 *
 * One payload for the whole screen: three windows, every currency and the
 * all-time records come out of the same rows, so the range switcher costs no
 * round trip and cannot show two blocks read at different instants.
 *
 * Those rows are the ones the balances are made of, read once by the balance
 * module and put in the group's currency by it (`ledgerOf`), which is also
 * where a foreign row with no rate is kept out of the base currency's totals.
 * This used to read them for itself, beside the balance module reading them
 * again for the "Open" column: a group's whole history, twice.
 *
 * Balances are not derived here. `assembleBalances` remains the only place a
 * position comes from — a screen that recomputed today's balance from history
 * would be a second answer to a question that already has one.
 */
export async function loadGroupStats(
  access: Access,
  options: Options = {},
): Promise<GroupStats> {
  const { rows, ledger, input } = await readFacts(access, options);
  const balances = assembleBalances(access.group, rows, null, ledger);

  const openBalances = new Map<string, ReadonlyMap<string, bigint>>();
  for (const entry of balances.currencies) {
    openBalances.set(
      entry.currency,
      new Map(
        entry.balances.map((balance) => [
          balance.participantId,
          balance.amount,
        ]),
      ),
    );
  }

  return computeGroupStats({ ...input, openBalances });
}

/**
 * The same facts, read as the statistics page asks for them.
 *
 * No balances: nothing on that page is one. It says who paid, and links to the
 * overview for who owes.
 */
export async function loadSpendingReport(
  access: Access,
  options: Options = {},
): Promise<SpendingReport> {
  const { input } = await readFacts(access, options);
  return computeSpendingReport(input);
}

type Access = Pick<GroupAccess, "groupId" | "group" | "participantId">;
type Options = { db?: Database; now?: Date };

/** The one read, and what both statistics make of it. */
async function readFacts(access: Access, options: Options) {
  const { group } = access;
  const rows = await loadLedgerRows(access.groupId, options);
  const ledger = ledgerOf(group, rows);
  const input: SpendingReportInput = {
    facts: ledger.entries,
    // Between two places since merged into one: inert, and counted as a
    // payment by one person to themselves it would be both.
    settlements: ledger.settlements.filter((row) => !row.betweenOwnPlaces),
    names: new Map(rows.participants.map((row) => [row.id, row.displayName])),
    // Somebody who has left still spent what they spent, but "per person" is
    // about the people carrying the group now.
    memberIds: rows.participants
      .filter((row) => row.removedAt === null)
      .map((row) => row.id),
    selfParticipantId: access.participantId ?? null,
    timezone: group.timezone,
    now: options.now ?? new Date(),
    leadCurrency:
      group.currencyMode === "converted" ? group.baseCurrency : null,
  };
  return { rows, ledger, input };
}
