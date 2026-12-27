import "server-only";
import type { Database } from "@/lib/db/client";
import type { GroupAccess } from "@/lib/security/authorization";
import { ledgerOf, loadLedgerRows } from "@/modules/balances/service";
import { computeMemberStats, type MemberStats } from "./member-stats";

/**
 * The facts behind one member's statistics.
 *
 * Balances are not derived here — `loadGroupBalances` remains the only place a
 * position comes from, and the member screen reads its headline from there.
 * What this reports on is the *history* behind it: descriptions, categories,
 * calendar days and the instants rows were written.
 *
 * They are the same rows, so they are the same read: `loadLedgerRows` is
 * remembered for the render, and the screen that asks for the balances too
 * pays for one. `ledgerOf` puts them in the currency the group balances in,
 * which is what keeps a chart in the currency of the position above it.
 */
export async function loadMemberStats(
  access: Pick<GroupAccess, "groupId" | "group">,
  participantId: string,
  options: { db?: Database; now?: Date } = {},
): Promise<MemberStats> {
  const { group } = access;
  const rows = await loadLedgerRows(access.groupId, options);
  const ledger = ledgerOf(group, rows);

  return computeMemberStats({
    facts: ledger.entries,
    // Between two places since merged into one: inert, and counted as a
    // payment by one person to themselves it would be both.
    settlements: ledger.settlements.filter((row) => !row.betweenOwnPlaces),
    participantId,
    names: new Map(rows.participants.map((row) => [row.id, row.displayName])),
    // Somebody who has left still spent what they spent, but "an even split
    // would be" is about the people carrying the group now.
    memberCount: rows.participants.filter((row) => row.removedAt === null)
      .length,
    timezone: group.timezone,
    now: options.now ?? new Date(),
    leadCurrency:
      group.currencyMode === "converted" ? group.baseCurrency : null,
  });
}
