import "server-only";
import { and, desc, eq, isNull } from "drizzle-orm";
import { getDb, type Database } from "@/lib/db/client";
import { oncePerRender } from "@/lib/render-memo";
// Aliased: `groups` is the name this module already uses for the user's own
// list of groups, and the two would shadow each other.
import {
  groupMembers,
  groups as groupsTable,
  settlements,
} from "@/lib/db/schema";
import {
  absMoney,
  addMoney,
  compareMoney,
  convertMoney,
  isNegative,
  isPositive,
  isZero,
  money,
  subtractMoney,
  zero,
  type Money,
} from "@/modules/currencies/money";
import { isSupportedCurrency } from "@/modules/currencies/iso-4217";
import { todayIso } from "@/modules/currencies/provider";
import { lookupRate } from "@/modules/currencies/rates";
import { listGroupsForUser, type GroupSummary } from "@/modules/groups/service";
import { loadBalancesForGroups, type GroupStandings } from "./service";

/**
 * The home screen's read model: where the user stands across every group.
 *
 * Per-group arithmetic is not repeated here — `loadBalancesForGroups` remains the
 * one place balances are derived, and this module only picks the user's own row
 * out of each group's result, converts it, and ranks the groups.
 *
 * Conversion is best-effort by construction. An instance with no rates provider
 * configured, or a currency the provider does not quote, leaves `net` null: the
 * screen then shows each group in its own currency and says so, because a total
 * that silently drops a currency would be a wrong number rather than a missing
 * one.
 */

/**
 * Who the user owes inside one group.
 *
 * A single creditor can be named, which is the more useful sentence; several
 * are counted instead, because listing them would not fit and picking one of
 * them would be a lie.
 */
export type Counterparty =
  | { readonly kind: "single"; readonly name: string }
  | { readonly kind: "several"; readonly count: number };

/** The user's standing in one group. */
export interface GroupPosition {
  readonly group: GroupSummary;
  /**
   * Non-zero balances of the user, in the currencies the group balances in.
   * Always empty for an archived group, whose ledger this screen does not read.
   */
  readonly amounts: readonly Money[];
  /**
   * `amounts` summed into the display currency; null if a rate was missing,
   * and for an archived group.
   */
  readonly net: Money | null;
  /** Only ever set where the user owes: nobody is owed *to* a creditor. */
  readonly owedTo: Counterparty | null;
  /**
   * Whether the group holds a single expense, income or repayment.
   *
   * A group nobody has recorded anything in has no balance either, and the
   * home screen used to file it under "Settled up" for that reason — a group
   * made a minute ago, pill and all, as though everyone had paid everyone
   * back. Square and empty are different answers, and this is what tells them
   * apart. Null for an archived group, whose ledger this screen does not read.
   */
  readonly hasEntries: boolean | null;
  /**
   * Everybody the user would settle with here, from the simplified repayment
   * plan — the same people, in the same order, as the group screen's position
   * card (`counterpartiesOf`). Signed from the user's side: positive is what
   * that person owes the user, negative what the user owes them. Largest
   * first within each currency. Empty when the user is square, and for an
   * archived group.
   */
  readonly settleWith: readonly {
    readonly participantId: string;
    readonly name: string;
    readonly amount: Money;
  }[];
  /**
   * How many spending entries the group holds, income left out as the group
   * screen's "N expenses" leaves it out. Counted off rows the balances were
   * already read from. Null for an archived group.
   */
  readonly expenseCount: number | null;
  /**
   * What the group has spent, per currency, income left out — the group
   * screen's "€90.00 spent". Empty for an archived group.
   */
  readonly totalSpent: readonly Money[];
}

export type PositionDirection = "owes" | "owed" | "settled";

export interface HomeBuckets {
  /** Groups the user owes in — the only ones that ask for a decision. */
  readonly needsYou: readonly GroupPosition[];
  readonly youAreOwed: readonly GroupPosition[];
  /**
   * Nothing outstanding — which includes a group with nothing recorded yet.
   * The two stay in one bucket, so the mobile API keeps its shape; a screen
   * that words them differently splits them by `hasEntries`.
   */
  readonly settled: readonly GroupPosition[];
  readonly archived: readonly GroupPosition[];
}

export interface NetPosition {
  readonly owedToYou: Money;
  readonly youOwe: Money;
  /** `owedToYou - youOwe`; positive means the user is owed overall. */
  readonly net: Money;
  readonly owedGroupCount: number;
  readonly owingGroupCount: number;
}

export interface HomeOverview {
  /** What the header totals in. Null when there is nothing to total. */
  readonly displayCurrency: string | null;
  /** Null when any position could not be converted — never a partial sum. */
  readonly netPosition: NetPosition | null;
  /** Always populated; what the header shows when `netPosition` is null. */
  readonly currencyTotals: readonly CurrencyTotal[];
  /** Oldest fixing date behind the conversions, `YYYY-MM-DD`. */
  readonly ratesAsOf: string | null;
  /** Whether any amount actually had to be converted to reach the total. */
  readonly converted: boolean;
  readonly buckets: HomeBuckets;
  readonly groupCount: number;
  /** Most recent settlement anywhere, for the all-settled footnote. */
  readonly lastCleared: {
    readonly at: Date;
    readonly groupName: string;
  } | null;
}

/**
 * The figures one group's row shows, in the group's own currencies.
 *
 * A group's own currency is what its row shows — `CHF 210.00` stays CHF even
 * where the header totals in EUR. The exception is a group holding balances in
 * several currencies at once, which collapses to its converted net; without a
 * rate to do that with, every figure is shown rather than one of them.
 *
 * Shared by the home list and the group switcher so the same group cannot read
 * two ways on two screens.
 */
export function displayAmountsOf(position: GroupPosition): readonly Money[] {
  return position.amounts.length > 1 && position.net
    ? [position.net]
    : position.amounts;
}

/**
 * Which section a group belongs under.
 *
 * A group holding both a debt and a credit in different currencies has no
 * single sign of its own; it is ranked by its converted net where one exists,
 * and otherwise counted as owing — of the two possible mistakes, prompting
 * someone to look at a group is the harmless one.
 */
export function directionOf(position: GroupPosition): PositionDirection {
  if (position.amounts.length === 0) return "settled";
  if (position.net) {
    if (isPositive(position.net)) return "owed";
    if (isNegative(position.net)) return "owes";
    return "settled";
  }
  const positives = position.amounts.filter(isPositive).length;
  const negatives = position.amounts.filter(isNegative).length;
  if (negatives > 0) return "owes";
  return positives > 0 ? "owed" : "settled";
}

/** Largest first where amounts are comparable, most recently active otherwise. */
function byUrgency(a: GroupPosition, b: GroupPosition): number {
  if (a.net && b.net && a.net.currency === b.net.currency) {
    const size = compareMoney(absMoney(b.net), absMoney(a.net));
    if (size !== 0) return size;
  }
  return byRecency(a, b);
}

function byRecency(a: GroupPosition, b: GroupPosition): number {
  return b.group.lastActivityAt.getTime() - a.group.lastActivityAt.getTime();
}

/**
 * Ranks groups by whether they need the user: what they owe, what they are
 * owed, what is settled, then what they have archived.
 */
export function bucketPositions(
  positions: readonly GroupPosition[],
): HomeBuckets {
  const active = positions.filter(
    (position) => position.group.archivedAt === null,
  );
  const byDirection = (direction: PositionDirection) =>
    active.filter((position) => directionOf(position) === direction);

  return {
    // Largest debt first: the head of this list is the one card that gets the
    // tinted ring and the filled action.
    needsYou: byDirection("owes").sort(byUrgency),
    youAreOwed: byDirection("owed").sort(byUrgency),
    settled: byDirection("settled").sort(byRecency),
    archived: positions
      .filter((position) => position.group.archivedAt !== null)
      .sort(byRecency),
  };
}

/**
 * The two totals the header decomposes into, and their difference.
 *
 * Returns null if a single position is missing its conversion: the whole point
 * of the figure is that it covers everything.
 */
export function netPositionOf(
  positions: readonly GroupPosition[],
  currency: string,
): NetPosition | null {
  let owedToYou = zero(currency);
  let youOwe = zero(currency);
  let owedGroupCount = 0;
  let owingGroupCount = 0;

  for (const position of positions) {
    // An archived group is out of sight on this screen; leaving it in the
    // total would make the figure impossible to reconcile with the list.
    if (position.group.archivedAt !== null) continue;
    if (position.amounts.length === 0) continue;
    if (!position.net) return null;

    if (isPositive(position.net)) {
      owedToYou = addMoney(owedToYou, position.net);
      owedGroupCount += 1;
    } else if (isNegative(position.net)) {
      youOwe = addMoney(youOwe, absMoney(position.net));
      owingGroupCount += 1;
    }
  }

  return {
    owedToYou,
    youOwe,
    net: subtractMoney(owedToYou, youOwe),
    owedGroupCount,
    owingGroupCount,
  };
}

export interface CurrencyTotal {
  readonly currency: string;
  readonly owedToYou: Money;
  readonly youOwe: Money;
}

/**
 * The same two totals, kept per currency and never added together.
 *
 * This is what the header falls back to when there is no rate to convert with:
 * several honest figures instead of one invented one.
 */
export function perCurrencyTotals(
  positions: readonly GroupPosition[],
): CurrencyTotal[] {
  const owed = new Map<string, Money>();
  const owing = new Map<string, Money>();

  for (const position of positions) {
    if (position.group.archivedAt !== null) continue;
    for (const amount of position.amounts) {
      const bucket = isPositive(amount) ? owed : owing;
      const running = bucket.get(amount.currency) ?? zero(amount.currency);
      bucket.set(amount.currency, addMoney(running, absMoney(amount)));
    }
  }

  const currencies = [...new Set([...owed.keys(), ...owing.keys()])].sort();
  return currencies.map((currency) => ({
    currency,
    owedToYou: owed.get(currency) ?? zero(currency),
    youOwe: owing.get(currency) ?? zero(currency),
  }));
}

/**
 * What to total in: the user's stated choice, or the currency their own groups
 * balance in most often. Ties go to the most recently active group, since
 * `positions` arrives in that order.
 */
export function resolveDisplayCurrency(
  preferred: string | null,
  positions: readonly GroupPosition[],
): string | null {
  if (preferred && isSupportedCurrency(preferred)) return preferred;

  const counts = new Map<string, number>();
  for (const position of positions) {
    if (position.group.archivedAt !== null) continue;
    for (const amount of position.amounts) {
      counts.set(amount.currency, (counts.get(amount.currency) ?? 0) + 1);
    }
  }

  let winner: string | null = null;
  let best = 0;
  for (const [currency, count] of counts) {
    if (count > best) {
      winner = currency;
      best = count;
    }
  }
  return winner;
}

type Quote = { rate: string; quotedOn: string } | null;

async function rateFor(from: string, to: string, on: string): Promise<Quote> {
  try {
    const looked = await lookupRate({
      from,
      to,
      on,
      // A screen being drawn, not somebody asking for a rate: with the provider
      // down it goes without, rather than waiting out the timeout every time.
      skipIfFailing: true,
    });
    return looked ? { rate: looked.rate, quotedOn: looked.quotedOn } : null;
  } catch {
    // An unknown currency or a misconfigured provider is a missing rate, not
    // a broken home screen.
    return null;
  }
}

/**
 * Who the user has to pay in this group, from the simplified repayment plan.
 *
 * The plan is already the answer to "who pays whom"; this only asks how many
 * distinct people the user's own side of it names. Nobody is returned when the
 * user owes nothing — a creditor has no counterparty to chase.
 */
function counterpartyOf(
  group: GroupSummary,
  balances: GroupStandings,
): Counterparty | null {
  const creditors = new Set<string>();
  for (const suggestions of balances.suggestionsByCurrency.values()) {
    for (const suggestion of suggestions) {
      if (suggestion.fromParticipantId === group.participantId) {
        creditors.add(suggestion.toParticipantId);
      }
    }
  }

  if (creditors.size === 0) return null;
  if (creditors.size === 1) {
    const [only] = [...creditors];
    const name = only ? balances.participantNames.get(only) : undefined;
    return name ? { kind: "single", name } : { kind: "several", count: 1 };
  }
  return { kind: "several", count: creditors.size };
}

/**
 * The user's own side of the simplified repayment plan, signed from where
 * they stand: what each person would pay them (positive) or be paid by them
 * (negative). Ordered as `counterpartiesOf` orders the group screen's list —
 * by currency as the group balances in them, then largest first.
 */
function settleWithOf(
  group: GroupSummary,
  balances: GroupStandings,
): GroupPosition["settleWith"] {
  return balances.currencies.flatMap((entry) =>
    (balances.suggestionsByCurrency.get(entry.currency) ?? [])
      .flatMap((suggestion) => {
        if (suggestion.toParticipantId === group.participantId) {
          return [
            {
              participantId: suggestion.fromParticipantId,
              signed: 1n,
              ...suggestion,
            },
          ];
        }
        if (suggestion.fromParticipantId === group.participantId) {
          return [
            {
              participantId: suggestion.toParticipantId,
              signed: -1n,
              ...suggestion,
            },
          ];
        }
        return [];
      })
      .sort((a, b) => (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : 0))
      .map((party) => ({
        participantId: party.participantId,
        name: balances.participantNames.get(party.participantId) ?? "",
        amount: money(party.signed * party.amount, entry.currency),
      })),
  );
}

/** The user's own balances in one group, zero-filtered. */
function ownAmounts(
  group: GroupSummary,
  currencies: GroupStandings["currencies"],
): Money[] {
  const amounts: Money[] = [];
  for (const entry of currencies) {
    const mine = entry.balances.find(
      (balance) => balance.participantId === group.participantId,
    );
    if (mine && mine.amount !== 0n) {
      amounts.push(money(mine.amount, entry.currency));
    }
  }
  return amounts;
}

/**
 * The last time the user cleared anything, anywhere.
 *
 * Only asked for when every group is square, so the "nothing outstanding"
 * footnote can say when that became true rather than leaving it undated.
 */
async function loadLastCleared(
  userId: string,
  options: { db?: Database } = {},
): Promise<{ at: Date; groupName: string } | null> {
  const db = options.db ?? getDb();
  const [row] = await db
    .select({ at: settlements.createdAt, groupName: groupsTable.name })
    .from(settlements)
    .innerJoin(groupsTable, eq(groupsTable.id, settlements.groupId))
    .innerJoin(groupMembers, eq(groupMembers.groupId, groupsTable.id))
    .where(and(eq(groupMembers.userId, userId), isNull(settlements.deletedAt)))
    .orderBy(desc(settlements.createdAt))
    .limit(1);

  return row ?? null;
}

/**
 * The user's standing in each of `groups`, before anything is converted.
 *
 * Archived groups are listed and never read. Nothing shows their figures —
 * the home list gives them a word where an amount would go, the switcher
 * leaves them out, and every total skips them — yet each one's whole history
 * used to be summed on every visit, and archived groups only pile up.
 */
export async function readPositions(
  groups: readonly GroupSummary[],
  db: Database | undefined,
): Promise<GroupPosition[]> {
  // One set of reads for every group at once, rather than one set per group:
  // see `loadBalancesForGroups`. This is the screen that made the difference.
  const balancesByGroup = await loadBalancesForGroups(
    groups.filter((group) => group.archivedAt === null),
    { db },
  );

  return groups.map((group) => {
    if (group.archivedAt !== null) {
      return {
        group,
        amounts: [],
        net: null,
        owedTo: null,
        hasEntries: null,
        settleWith: [],
        expenseCount: null,
        totalSpent: [],
      };
    }
    const balances = balancesByGroup.get(group.id);
    if (!balances) {
      throw new Error(`Balances missing for group ${group.id}`);
    }
    return {
      // Off the rows and the plan already in hand: no query of its own.
      settleWith: settleWithOf(group, balances),
      expenseCount: balances.expenseCount,
      totalSpent: [...balances.totalSpend]
        .filter(([, amount]) => amount !== 0n)
        .map(([currency, amount]) => money(amount, currency)),
      group,
      amounts: ownAmounts(group, balances.currencies),
      net: null,
      owedTo: counterpartyOf(group, balances),
      // The engine opens a currency's ledger at the first entry written in
      // it, so a group with no ledger at all is a group with no entries —
      // read off rows already in hand rather than counted by another query.
      hasEntries: balances.currencies.length > 0,
    };
  });
}

/**
 * Each position's net in `displayCurrency`, and the fixing dates the
 * conversions used.
 *
 * Group by group, so a position comes out the same whichever other groups
 * were converted beside it — which is what lets `loadPositionsAmong` convert
 * a few of them and agree with the home screen about each.
 */
async function convertPositions(
  unconverted: readonly GroupPosition[],
  displayCurrency: string,
  now: Date,
): Promise<{ positions: GroupPosition[]; quotedOnDates: string[] }> {
  const on = todayIso(now);
  const quotedOnDates: string[] = [];

  // Each currency once, since several groups usually share one, and all at the
  // same time: one after another, a slow provider was as slow as the reader
  // has currencies.
  const foreign = new Set(
    unconverted
      .filter((position) => position.group.archivedAt === null)
      .flatMap((position) => position.amounts.map((amount) => amount.currency))
      .filter((currency) => currency !== displayCurrency),
  );
  const quotes = new Map<string, Quote>(
    await Promise.all(
      [...foreign].map(
        async (currency) =>
          [currency, await rateFor(currency, displayCurrency, on)] as const,
      ),
    ),
  );

  const positions: GroupPosition[] = [];
  for (const position of unconverted) {
    // An archived group was never read, so its net stays null: a zero here
    // would claim it is square, which nobody checked.
    if (position.group.archivedAt !== null) {
      positions.push(position);
      continue;
    }
    let net: Money | null = zero(displayCurrency);
    for (const amount of position.amounts) {
      if (amount.currency === displayCurrency) {
        net = addMoney(net, amount);
        continue;
      }
      const quote = quotes.get(amount.currency);
      if (!quote) {
        net = null;
        break;
      }
      quotedOnDates.push(quote.quotedOn);
      net = addMoney(net, convertMoney(amount, displayCurrency, quote.rate));
    }
    positions.push({ ...position, net });
  }
  return { positions, quotedOnDates };
}

export async function loadHomeOverview(
  userId: string,
  options: {
    preferredCurrency?: string | null;
    now?: Date;
    db?: Database;
    /**
     * Read this one group and none of the others, for a connection pinned to
     * it. Its buckets, directions and per-currency amounts are the ones the
     * full load gives it; `groupCount` is 1, and without a stated currency
     * the display currency (which only decides a mixed-currency group's
     * direction, and the totals) is the group's own commonest rather than
     * the account's, which would take every group's ledger to learn.
     */
    onlyGroupId?: string;
  } = {},
): Promise<HomeOverview> {
  const now = options.now ?? new Date();
  const groups = await listGroupsForUser(userId, {
    db: options.db,
    groupId: options.onlyGroupId,
  });
  const unconverted = await readPositions(groups, options.db);

  const displayCurrency = resolveDisplayCurrency(
    options.preferredCurrency ?? null,
    unconverted,
  );

  if (!displayCurrency) {
    // Nothing outstanding anywhere, which is the all-settled screen: it is the
    // only state whose footnote asks when things were last cleared.
    return {
      displayCurrency: null,
      netPosition: null,
      currencyTotals: perCurrencyTotals(unconverted),
      ratesAsOf: null,
      converted: false,
      buckets: bucketPositions(unconverted),
      groupCount: groups.length,
      lastCleared: await loadLastCleared(userId, { db: options.db }),
    };
  }

  const { positions, quotedOnDates } = await convertPositions(
    unconverted,
    displayCurrency,
    now,
  );

  const netPosition = netPositionOf(positions, displayCurrency);
  const squareEverywhere = netPosition !== null && isZeroNet(netPosition);

  return {
    displayCurrency,
    netPosition,
    currencyTotals: perCurrencyTotals(positions),
    ratesAsOf:
      quotedOnDates.length > 0
        ? quotedOnDates.reduce((a, b) => (a < b ? a : b))
        : null,
    converted: quotedOnDates.length > 0,
    buckets: bucketPositions(positions),
    groupCount: groups.length,
    // One extra query, and only on the screen that shows the answer.
    lastCleared: squareEverywhere
      ? await loadLastCleared(userId, { db: options.db })
      : null,
  };
}

/**
 * The home screen's overview, computed at most once per server render.
 *
 * Home draws it, and the sidebar beside Home lists the same groups from it
 * (`loadNavigationGroups`); both are in one render, and each used to walk
 * every group's balances for itself. Keyed on primitives only, as
 * `oncePerRender` asks: the day rather than the instant, because the day is
 * all `now` decides — which fixing the conversions look up — and two callers
 * a few milliseconds apart hold two different instants on one day.
 *
 * Every render starts from nothing, so a render after a Server Action never
 * sees the overview from before it wrote; outside a render it reads every
 * time. Callers that pass a database handle of their own call
 * `loadHomeOverview` instead.
 */
export const loadHomeOverviewOnce = oncePerRender(
  (
    userId: string,
    preferredCurrency: string | null,
    today: string,
  ): Promise<HomeOverview> =>
    loadHomeOverview(userId, {
      preferredCurrency,
      // Midnight UTC of `today`, which `todayIso` reads back as `today`.
      now: new Date(`${today}T00:00:00.000Z`),
    }),
);

/**
 * Where the user stands in some of their groups, each exactly as
 * `loadHomeOverview` has it — or null when that cannot be known without
 * reading every group.
 *
 * A position depends on the rest of the list through one thing only: the
 * currency its net is converted into. A stated preference fixes that currency
 * without reading anything; without one it is whichever currency the user's
 * balances across every group use most, and only the whole overview can say.
 * So this answers when the preference is stated and supported, and leaves the
 * other case to the caller, who reads the whole list as before.
 *
 * For a screen that shows a few groups and has no use for totals — the
 * command palette's matches — so nobody pays for every group's ledger to show
 * two of them.
 */
export async function loadPositionsAmong(
  groups: readonly GroupSummary[],
  options: {
    preferredCurrency: string | null;
    now?: Date;
    db?: Database;
  },
): Promise<GroupPosition[] | null> {
  const { preferredCurrency } = options;
  if (!preferredCurrency || !isSupportedCurrency(preferredCurrency)) {
    return null;
  }
  if (groups.length === 0) return [];

  const unconverted = await readPositions(groups, options.db);
  const { positions } = await convertPositions(
    unconverted,
    // What `resolveDisplayCurrency` answers for a stated preference, without
    // asking it to look at positions it would not use.
    preferredCurrency,
    options.now ?? new Date(),
  );
  return positions;
}

/** Square overall *and* square in every group — not merely netting to zero. */
function isZeroNet(netPosition: NetPosition): boolean {
  return (
    isZero(netPosition.owedToYou) &&
    isZero(netPosition.youOwe) &&
    isZero(netPosition.net)
  );
}
