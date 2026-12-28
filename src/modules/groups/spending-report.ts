import { DateTime } from "luxon";
import { monthStartOf } from "@/lib/calendar-date";
import { isSpending } from "@/modules/expenses/direction";
import {
  byAmountDesc,
  categoryKeyOf,
  categorySlicesOf,
  currenciesOf,
  divide,
  medianOf,
  type GroupCategorySlice,
  type GroupStatsEntryFact,
  type GroupStatsInput,
} from "./group-stats";
import {
  bucketIndexOf,
  bucketsFor,
  leadingWith,
  percentOf,
  totalOf,
  type Granularity,
} from "./member-stats";

/**
 * What the statistics page says about a group, for every period it offers.
 *
 * `group-stats.ts` answers the mobile API and keeps the figures that API
 * promised. This answers the page, which asks fewer questions and wants each
 * answer over dates it can name. The rules are the same ones: currencies are
 * never added together, a repayment is not spending, and neither is income.
 *
 * One rule is this file's own. **A period is whole months, and everything in it
 * is counted over the same ones.** "12 months" is this month and the eleven
 * before it, so the chart has twelve bars and the per-person figure divides by
 * twelve. Counted back from today's date it touched thirteen months, and the
 * page divided by twelve in one card and thirteen in the next.
 */

export type SpendingReportInput = Omit<GroupStatsInput, "openBalances">;

/** An entry worth naming beside a figure it is most of. */
export interface ReportTopEntry {
  readonly id: string;
  readonly description: string;
  readonly amount: bigint;
}

export interface ReportBucket {
  /** First day of the week, month or quarter. What the bar is called. */
  readonly start: string;
  /** The days of it inside the period, both ends included. */
  readonly from: string;
  readonly to: string;
  readonly amount: bigint;
  readonly entryCount: number;
  /** The largest entry, when it alone is at least half of the bar. */
  readonly top: ReportTopEntry | null;
}

export interface ReportEntry extends ReportTopEntry {
  readonly date: string;
  readonly category: string | null;
  readonly subcategory: string | null;
  readonly payers: readonly {
    readonly participantId: string;
    readonly name: string;
    readonly isSelf: boolean;
  }[];
}

export interface ReportMember {
  readonly participantId: string;
  readonly name: string;
  readonly isSelf: boolean;
  readonly paid: bigint;
  readonly share: bigint;
}

/** How the period compares with the one before it. */
export interface ReportComparison {
  /**
   * What it is read against: a whole calendar year, the same dates of the
   * year before, the twelve months a year earlier, or the three months before.
   */
  readonly against: "year" | "sameDates" | "yearEarlier" | "threeMonths";
  /** The calendar year named, for the first two. */
  readonly year: number | null;
  readonly change: "times" | "more" | "less" | "same";
  /** Times to one decimal, or a whole percentage. */
  readonly value: number;
}

export interface ReportFlow {
  readonly amount: bigint;
  readonly count: number;
}

export interface ReportCurrency {
  readonly currency: string;
  readonly totalSpent: bigint;
  readonly entryCount: number;
  readonly perPersonMonth: bigint;
  /** The median month, which one large bill does not move. */
  readonly ordinaryMonth: bigint;
  readonly income: ReportFlow;
  readonly repayments: ReportFlow;
  readonly buckets: readonly ReportBucket[];
  /** The one or two months that made most of it, in the order they came. */
  readonly peak: {
    readonly months: readonly string[];
    readonly percent: number;
  } | null;
  readonly comparison: ReportComparison | null;
  /** The reader's own figures, when they are in the group. */
  readonly self: { readonly paid: bigint; readonly share: bigint } | null;
  /** Everyone in the group, and anyone who has left but is in the figures. */
  readonly members: readonly ReportMember[];
  readonly categories: readonly GroupCategorySlice[];
  readonly biggest: readonly ReportEntry[];
  readonly biggestPercent: number;
}

export interface ReportPeriod {
  /** `3m`, `12m`, `all`, or a calendar year such as `2026`. */
  readonly key: string;
  /** The days it is about, both included, and never before the first expense. */
  readonly from: string;
  readonly to: string;
  /**
   * The days a list opened from here has to be held to. Wider than `from` and
   * `to`: a repayment made a week after a trip's last expense belongs to it.
   */
  readonly window: { readonly from: string | null; readonly to: string | null };
  /** Calendar months it touches, the first and the last included. */
  readonly months: number;
  readonly granularity: Granularity;
  readonly currencies: readonly ReportCurrency[];
}

export interface SpendingReport {
  /** Only periods with spending in them, in the order they are offered. */
  readonly periods: readonly ReportPeriod[];
  /** The one the page opens on. */
  readonly opensOn: string | null;
  /** Whether any two periods differ, so whether there is anything to choose. */
  readonly choice: boolean;
  /** Nothing spent in twelve months, so its last day is its last expense. */
  readonly ended: boolean;
  readonly currencies: readonly string[];
}

/** How many of the largest expenses the page lists. */
const BIGGEST = 5;

/** Past these many months, weekly bars become monthly, and monthly quarterly. */
const WEEKLY_LIMIT = 3;
const MONTHLY_LIMIT = 24;

/** A period too short for one month in it to be remarkable. */
const PEAK_MINIMUM_MONTHS = 4;
const PEAK_PAIR_MINIMUM_MONTHS = 6;

interface Span {
  readonly key: string;
  readonly from: string;
  /** The last day, before it is held to today or to a finished group's end. */
  readonly to: string;
  readonly previous: {
    readonly from: string;
    readonly to: string;
    readonly against: ReportComparison["against"];
    readonly year: number | null;
  } | null;
}

export function computeSpendingReport(
  input: SpendingReportInput,
): SpendingReport {
  const today = DateTime.fromJSDate(input.now, {
    zone: input.timezone,
  }).toISODate() as string;

  const facts = input.facts.filter((fact) => fact.expenseDate <= today);
  const spending = facts
    .filter((fact) => isSpending(fact.direction))
    .sort((a, b) => (a.expenseDate < b.expenseDate ? -1 : 1));
  if (spending.length === 0) {
    return {
      periods: [],
      opensOn: null,
      choice: false,
      ended: false,
      currencies: [],
    };
  }

  const first = spending[0].expenseDate;
  const last = spending[spending.length - 1].expenseDate;
  // Nothing in twelve months: the group is over, and its last day is when it
  // ended rather than whenever somebody happens to look.
  const ended = last < addMonths(monthStartOf(today), -11);
  const until = ended ? last : today;
  const nothingAhead = facts.length === input.facts.length;

  const currencies = leadingWith(currenciesOf(facts), input.leadCurrency);
  const settlements = input.settlements.filter((row) => row.settledOn <= today);

  const periods = spansOf(first, today, spending).flatMap((span) => {
    const inside = facts.filter(
      (fact) =>
        span.key === "all" ||
        (fact.expenseDate >= span.from && fact.expenseDate <= span.to),
    );
    if (!inside.some((fact) => isSpending(fact.direction))) return [];

    const from = span.from > first ? span.from : first;
    const to = span.to < until ? span.to : until;
    const months = monthsTouched(from, to);
    const granularity: Granularity =
      months <= WEEKLY_LIMIT
        ? "week"
        : months <= MONTHLY_LIMIT
          ? "month"
          : "quarter";
    const frame: Frame = {
      from,
      to,
      months,
      buckets: framesOf(granularity, from, to, input.timezone),
      monthStarts: bucketsFor("month", from, dayAfter(to), input.timezone),
    };

    return [
      {
        key: span.key,
        from,
        to,
        window:
          span.key === "all"
            ? { from: null, to: nothingAhead ? null : today }
            : { from: span.from, to: span.to },
        months,
        granularity,
        currencies: currencies.flatMap((currency) => {
          const own = inside.filter((fact) => fact.currency === currency);
          if (!own.some((fact) => isSpending(fact.direction))) return [];
          const repaid = settlements.filter(
            (row) =>
              row.currency === currency &&
              (span.key === "all" ||
                (row.settledOn >= span.from && row.settledOn <= span.to)),
          );
          return [
            currencyReport(input, frame, currency, own, {
              repayments: {
                amount: repaid.reduce((sum, row) => sum + row.amount, 0n),
                count: repaid.length,
              },
              comparison: comparisonOf(span, first, currency, own, spending),
            }),
          ];
        }),
      },
    ];
  });

  return {
    periods,
    opensOn: periods.some((period) => period.key === "12m") ? "12m" : "all",
    choice: periods.some(
      (period) =>
        period.from !== periods[0].from || period.to !== periods[0].to,
    ),
    ended,
    currencies,
  };
}

/** Every period there could be, before the empty ones are left out. */
function spansOf(
  first: string,
  today: string,
  spending: readonly GroupStatsEntryFact[],
): Span[] {
  const month = monthStartOf(today);
  const rolling = (key: string, length: number, back: number): Span => {
    const from = addMonths(month, 1 - length);
    return {
      key,
      from,
      to: today,
      previous: {
        from: addMonths(from, -back),
        to: addMonths(today, -back),
        against: back === 12 ? "yearEarlier" : "threeMonths",
        year: null,
      },
    };
  };

  const years = [
    ...new Set(spending.map((fact) => fact.expenseDate.slice(0, 4))),
  ].sort((a, b) => (a < b ? 1 : -1));

  return [
    rolling("3m", 3, 3),
    rolling("12m", 12, 12),
    ...years.map((year): Span => {
      const end = `${year}-12-31`;
      const to = end < today ? end : today;
      return {
        key: year,
        from: `${year}-01-01`,
        to,
        previous: {
          from: addMonths(`${year}-01-01`, -12),
          to: addMonths(to, -12),
          against: to === end ? "year" : "sameDates",
          year: Number(year) - 1,
        },
      };
    }),
    { key: "all", from: first, to: today, previous: null },
  ];
}

interface Frame {
  readonly from: string;
  readonly to: string;
  readonly months: number;
  readonly buckets: readonly { start: string; from: string; to: string }[];
  readonly monthStarts: readonly string[];
}

/** The bars of a period, each held inside it. */
function framesOf(
  granularity: Granularity,
  from: string,
  to: string,
  timezone: string,
): Frame["buckets"] {
  const starts = bucketsFor(granularity, from, dayAfter(to), timezone);
  return starts.map((start, index) => {
    const next = starts[index + 1];
    return {
      start,
      from: start > from ? start : from,
      to: next === undefined ? to : dayBefore(next),
    };
  });
}

function currencyReport(
  input: SpendingReportInput,
  frame: Frame,
  currency: string,
  facts: readonly GroupStatsEntryFact[],
  given: Pick<ReportCurrency, "repayments" | "comparison">,
): ReportCurrency {
  const { names, memberIds, selfParticipantId } = input;
  const starts = frame.buckets.map((bucket) => bucket.start);
  const tallies = frame.buckets.map(() => ({
    amount: 0n,
    entryCount: 0,
    top: null as ReportTopEntry | null,
  }));
  const byMonth = frame.monthStarts.map(() => 0n);
  const paidBy = new Map<string, bigint>();
  const shareBy = new Map<string, bigint>();
  const spent: { fact: GroupStatsEntryFact; total: bigint }[] = [];
  let totalSpent = 0n;
  let income = 0n;

  for (const fact of facts) {
    const total = totalOf(fact);
    if (!isSpending(fact.direction)) {
      income += total;
      continue;
    }
    spent.push({ fact, total });
    totalSpent += total;
    for (const row of fact.payers) add(paidBy, row.participantId, row.amount);
    for (const row of fact.shares) add(shareBy, row.participantId, row.amount);

    const index = bucketIndexOf(starts, fact.expenseDate);
    if (index !== null) {
      const tally = tallies[index];
      tally.amount += total;
      tally.entryCount += 1;
      if (tally.top === null || total > tally.top.amount) {
        tally.top = {
          id: fact.id,
          description: fact.description,
          amount: total,
        };
      }
    }
    const month = bucketIndexOf(frame.monthStarts, fact.expenseDate);
    if (month !== null) byMonth[month] += total;
  }

  const members = [
    ...new Set([...memberIds, ...paidBy.keys(), ...shareBy.keys()]),
  ]
    .map((participantId) => ({
      participantId,
      name: names.get(participantId) ?? "",
      isSelf: participantId === selfParticipantId,
      paid: paidBy.get(participantId) ?? 0n,
      share: shareBy.get(participantId) ?? 0n,
    }))
    .sort(
      (a, b) =>
        byAmountDesc(a.paid, b.paid) ||
        byAmountDesc(a.share, b.share) ||
        a.name.localeCompare(b.name),
    );
  const self = members.find((member) => member.isSelf);

  const biggest = [...spent]
    .sort(
      (a, b) =>
        byAmountDesc(a.total, b.total) ||
        b.fact.expenseDate.localeCompare(a.fact.expenseDate),
    )
    .slice(0, BIGGEST);

  return {
    currency,
    totalSpent,
    entryCount: spent.length,
    perPersonMonth: divide(
      totalSpent,
      BigInt(Math.max(1, memberIds.length)) * BigInt(frame.months),
    ),
    ordinaryMonth: medianOf(byMonth),
    income: { amount: income, count: facts.length - spent.length },
    buckets: frame.buckets.map((bucket, index) => {
      const { amount, entryCount, top } = tallies[index];
      return {
        ...bucket,
        amount,
        entryCount,
        top: top !== null && top.amount * 2n >= amount ? top : null,
      };
    }),
    peak: peakOf(frame.monthStarts, byMonth, totalSpent),
    self: self ? { paid: self.paid, share: self.share } : null,
    members,
    categories: categorySlicesOf(spent.map(({ fact }) => fact)),
    biggest: biggest.map(({ fact, total }) => {
      const filed = categoryKeyOf(fact.category, fact.subcategory);
      return {
        id: fact.id,
        description: fact.description,
        amount: total,
        date: fact.expenseDate,
        category: filed.key,
        subcategory: filed.child,
        payers: fact.payers.map((payer) => ({
          participantId: payer.participantId,
          name: names.get(payer.participantId) ?? "",
          isSelf: payer.participantId === selfParticipantId,
        })),
      };
    }),
    biggestPercent: wholePercent(
      biggest.reduce((sum, one) => sum + one.total, 0n),
      totalSpent,
    ),
    ...given,
  };
}

/**
 * The month that made half of the total, or the two that made most of it.
 *
 * Nothing when the spending is spread out: "July made 14%" is what an even
 * year looks like, and a sentence saying so would teach the reader to skip the
 * sentence on the day it has something to say.
 */
function peakOf(
  starts: readonly string[],
  amounts: readonly bigint[],
  total: bigint,
): ReportCurrency["peak"] {
  if (starts.length < PEAK_MINIMUM_MONTHS) return null;
  const ranked = starts
    .map((start, index) => ({ start, amount: amounts[index] }))
    .sort((a, b) => byAmountDesc(a.amount, b.amount));

  const [one, two] = ranked;
  if (one.amount * 2n >= total) {
    return { months: [one.start], percent: wholePercent(one.amount, total) };
  }
  const pair = one.amount + two.amount;
  if (starts.length >= PEAK_PAIR_MINIMUM_MONTHS && pair * 10n >= total * 6n) {
    return {
      months: [one.start, two.start].sort(),
      percent: wholePercent(pair, total),
    };
  }
  return null;
}

/**
 * Against the period before, when the group was there for the whole of it.
 *
 * Past double it speaks in times. The page used to print the percentage, and a
 * house that had its roof done "grew by 3,287%".
 */
function comparisonOf(
  span: Span,
  first: string,
  currency: string,
  own: readonly GroupStatsEntryFact[],
  spending: readonly GroupStatsEntryFact[],
): ReportComparison | null {
  const { previous } = span;
  if (previous === null || previous.from < monthStartOf(first)) return null;

  let before = 0n;
  for (const fact of spending) {
    if (
      fact.currency === currency &&
      fact.expenseDate >= previous.from &&
      fact.expenseDate <= previous.to
    ) {
      before += totalOf(fact);
    }
  }
  if (before <= 0n) return null;
  let now = 0n;
  for (const fact of own) if (isSpending(fact.direction)) now += totalOf(fact);

  const { against, year } = previous;
  const difference = Number(divide((now - before) * 100n, before));
  if (now >= before * 2n) {
    const tenths = Number(divide(now * 10n, before));
    return {
      against,
      year,
      change: "times",
      value: tenths < 100 ? tenths / 10 : Math.round(tenths / 10),
    };
  }
  if (Math.abs(difference) < 5) {
    return { against, year, change: "same", value: 0 };
  }
  return {
    against,
    year,
    change: difference > 0 ? "more" : "less",
    value: Math.abs(difference),
  };
}

/** A whole percentage, and 100 only for all of it. */
function wholePercent(part: bigint, whole: bigint): number {
  const percent = Math.round(percentOf(part, whole));
  return percent === 100 && part < whole ? 99 : percent;
}

function add(into: Map<string, bigint>, key: string, amount: bigint): void {
  into.set(key, (into.get(key) ?? 0n) + amount);
}

/*
 * Arithmetic on calendar days. They have no zone, so it is done in UTC, where
 * no day is an hour short.
 */
function shifted(day: string, by: { days?: number; months?: number }): string {
  return DateTime.fromISO(day, { zone: "utc" }).plus(by).toISODate() as string;
}

function addMonths(day: string, months: number): string {
  return shifted(day, { months });
}

function dayAfter(day: string): string {
  return shifted(day, { days: 1 });
}

function dayBefore(day: string): string {
  return shifted(day, { days: -1 });
}

function monthsTouched(from: string, to: string): number {
  const index = (day: string) =>
    Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7));
  return index(to) - index(from) + 1;
}

/** A value as it crosses to the browser: every amount a string. */
export type Wire<T> = T extends bigint
  ? string
  : T extends readonly (infer Item)[]
    ? readonly Wire<Item>[]
    : T extends object
      ? { readonly [Key in keyof T]: Wire<T[Key]> }
      : T;

export type SpendingReportView = Wire<SpendingReport>;
export type ReportPeriodView = Wire<ReportPeriod>;
export type ReportCurrencyView = Wire<ReportCurrency>;
export type ReportBucketView = Wire<ReportBucket>;

/** The report with its amounts written out, for a Client Component to read. */
export function spendingReportView(report: SpendingReport): SpendingReportView {
  return wire(report) as SpendingReportView;
}

function wire(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(wire);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, wire(inner)]),
    );
  }
  return value;
}
