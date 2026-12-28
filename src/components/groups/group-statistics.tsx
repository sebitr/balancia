"use client";

import { type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { ChevronDown } from "lucide-react";
import { Amount } from "@/components/money/amount";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/ui/empty-state";
import { rovingChoice } from "@/components/ui/roving-choice";
import { SlidingTray } from "@/components/ui/sliding-tray";
import { cn } from "@/lib/utils";
import type {
  ReportCurrencyView,
  ReportPeriodView,
  SpendingReportView,
} from "@/modules/groups/spending-report";
import { LargestExpenses } from "./statistics/largest-expenses";
import { expensesHref, incomeHref, repaymentsHref } from "./statistics/links";
import { useSpanNames } from "./statistics/names";
import { CARD, Fact, RuledTotal } from "./statistics/parts";
import { SpendChart } from "./statistics/spend-chart";
import { WhereItWent } from "./statistics/where-it-went";
import { WhoPaid } from "./statistics/who-paid";

/**
 * A group's spending, as a page that answers in the order people ask.
 *
 * How much, and what made it that much. Then where it went, who paid, and the
 * largest expenses. Every figure made of entries opens those entries.
 *
 * All of it arrives with the page, for every period and currency, so changing
 * either is immediate. The choice lives in the address: Back from an expense
 * opened here returns to the same period, the same currency and the same bar.
 *
 * Nothing on this page is a balance, so nothing on it is green or red.
 */

const PERIOD_PARAM = "period";
const CURRENCY_PARAM = "currency";
const BAR_PARAM = "bar";

/**
 * Up to this many expenses the page is a total, the categories and the people.
 * A chart of a weekend is one bar, and its five largest expenses are nearly
 * all of them.
 */
const FEW_ENTRIES = 7;

/** Fewer bars than this compare nothing. */
const FEWEST_BARS = 3;

export function GroupStatistics({
  report,
  groupId,
  selfParticipantId,
}: {
  report: SpendingReportView;
  groupId: string;
  selfParticipantId: string | null;
}) {
  const t = useTranslations("groupStats");
  const search = useSearchParams();
  const names = useSpanNames();

  const period =
    report.periods.find((one) => one.key === search.get(PERIOD_PARAM)) ??
    report.periods.find((one) => one.key === report.opensOn);
  const entry =
    period?.currencies.find(
      (one) => one.currency === search.get(CURRENCY_PARAM),
    ) ?? period?.currencies[0];

  if (period === undefined || entry === undefined) {
    return (
      <EmptyState
        art="chart"
        title={t("emptyTitle")}
        description={t("emptyDescription")}
      />
    );
  }

  /*
   * Written over the address rather than pushed onto it. A period is a way of
   * looking at this page and not a page of its own, and Back should leave.
   */
  const show = (changes: Record<string, string | null>) => {
    const params = new URLSearchParams(window.location.search);
    for (const [name, value] of Object.entries(changes)) {
      if (value === null) params.delete(name);
      else params.set(name, value);
    }
    const query = params.toString();
    window.history.replaceState(
      null,
      "",
      query ? `?${query}` : window.location.pathname,
    );
  };

  const few = entry.entryCount <= FEW_ENTRIES;
  const span = names.ends(period.from, period.to);
  const shared = {
    entry,
    groupId,
    days: period.window,
    // The transactions list cannot be narrowed to one currency, so in a group
    // with several no link promises how many entries it will show.
    counts: report.currencies.length === 1,
  };

  return (
    // `data-layout="wide"` asks the screen around this for the room two cards
    // side by side need from `lg` up. Below it, nothing here reads it.
    <div data-layout="wide" className="flex flex-col gap-3.5 lg:gap-5">
      {report.choice && (
        <div className="flex flex-col-reverse gap-2 lg:flex-row lg:items-center lg:justify-between lg:gap-4">
          <p className="text-xs text-muted-foreground lg:text-sm lg:font-medium lg:text-foreground">
            {t("span", span)}
          </p>
          <PeriodPicker
            periods={report.periods}
            chosen={period.key}
            onChoose={(key) =>
              show({
                [PERIOD_PARAM]: key === report.opensOn ? null : key,
                [BAR_PARAM]: null,
              })
            }
          />
        </div>
      )}

      {period.currencies.length > 1 && (
        <CurrencyPicker
          currencies={period.currencies}
          chosen={entry.currency}
          onChoose={(currency) =>
            show({ [CURRENCY_PARAM]: currency, [BAR_PARAM]: null })
          }
        />
      )}

      <Main
        {...shared}
        period={period}
        few={few}
        dated={report.choice}
        ended={report.ended}
        selfParticipantId={selfParticipantId}
        bar={search.get(BAR_PARAM)}
        onBar={(start) => show({ [BAR_PARAM]: start })}
      />

      {/* Keyed, so a category opened in one period is not found open in the
          next, where it may be the smallest. */}
      <div
        key={`${period.key}-${entry.currency}`}
        className="flex flex-col gap-3.5 lg:grid lg:grid-cols-2 lg:gap-5"
      >
        <WhereItWent entry={entry} groupId={groupId} days={period.window} />
        <WhoPaid entry={entry} groupId={groupId} />
      </div>

      {!few && <LargestExpenses {...shared} />}

      <p className="text-xs leading-relaxed text-pretty text-muted-foreground">
        {t("method")}
      </p>
    </div>
  );
}

function Main({
  entry,
  period,
  groupId,
  days,
  counts,
  few,
  dated,
  ended,
  selfParticipantId,
  bar,
  onBar,
}: {
  entry: ReportCurrencyView;
  period: ReportPeriodView;
  groupId: string;
  days: ReportPeriodView["window"];
  counts: boolean;
  few: boolean;
  /** Whether the dates are already written above the card. */
  dated: boolean;
  /** Whether the group has stopped spending, so whether it has a last day. */
  ended: boolean;
  selfParticipantId: string | null;
  bar: string | null;
  onBar: (start: string) => void;
}) {
  const t = useTranslations("groupStats");
  const { currency, buckets, self, income, repayments } = entry;
  const amount = (label: string, minorUnits: string, href?: string) => (
    <Fact
      label={label}
      minorUnits={minorUnits}
      currency={currency}
      href={href}
    />
  );

  return (
    <section
      aria-label={t("spentTitle")}
      className={cn(CARD, "gap-5 lg:gap-6 lg:p-6")}
    >
      <div className="flex flex-col gap-4 lg:flex-row lg:justify-between lg:gap-8">
        <div className="min-w-0">
          <h2 className="text-sm text-muted-foreground">{t("spentTitle")}</h2>
          <p className="mt-1.5 text-2xl leading-tight font-semibold tracking-[-0.02em]">
            <RuledTotal minorUnits={entry.totalSpent} currency={currency} />
          </p>
          <p className="mt-3 text-sm leading-relaxed text-pretty">
            <Summary
              entry={entry}
              period={period}
              dated={dated}
              ended={ended}
              few={few}
            />
          </p>
        </div>
        {self !== null && selfParticipantId !== null && (
          <dl className="flex shrink-0 flex-wrap gap-x-6 gap-y-2 lg:gap-x-9">
            {amount(t("yourShare"), self.share)}
            {amount(
              t("youPaid"),
              self.paid,
              self.paid === "0"
                ? undefined
                : expensesHref(groupId, days, { payers: [selfParticipantId] }),
            )}
          </dl>
        )}
      </div>

      {!few && buckets.length >= FEWEST_BARS && (
        <SpendChart
          // A new series starts with no tooltip left over from the last.
          key={`${period.key}-${currency}`}
          buckets={buckets}
          granularity={period.granularity}
          currency={currency}
          selected={
            buckets.some((bucket) => bucket.start === bar)
              ? (bar as string)
              : highestOf(buckets)
          }
          onSelect={onBar}
          hrefFor={(bucket) => expensesHref(groupId, bucket)}
          counts={counts}
        />
      )}

      {!few && (
        <dl className="grid grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] gap-x-4 gap-y-3.5 border-t border-border pt-4 empty:hidden lg:grid-cols-4">
          {period.months >= FEWEST_BARS && (
            <>
              {amount(t("perPersonMonth"), entry.perPersonMonth)}
              {amount(t("ordinaryMonth"), entry.ordinaryMonth)}
            </>
          )}
          {income.count > 0 &&
            amount(t("income"), income.amount, incomeHref(groupId, days))}
          {repayments.count > 0 &&
            amount(
              t("repayments"),
              repayments.amount,
              repaymentsHref(groupId, days),
            )}
        </dl>
      )}
    </section>
  );
}

/** One or two sentences on what the total is made of, or how many expenses. */
function Summary({
  entry,
  period,
  dated,
  ended,
  few,
}: {
  entry: ReportCurrencyView;
  period: ReportPeriodView;
  dated: boolean;
  ended: boolean;
  few: boolean;
}) {
  const t = useTranslations("groupStats");
  const names = useSpanNames();
  const { peak, comparison, entryCount: count } = entry;
  const sentences: ReactNode[] = [];

  if (!dated) {
    sentences.push(
      !ended
        ? t("countSince", {
            count,
            from: names.ends(period.from, period.from).to,
          })
        : period.from === period.to
          ? t("countOn", { count, on: names.ends(period.from, period.to).to })
          : t("countOver", { count, ...names.ends(period.from, period.to) }),
    );
  }
  // "February makes up 100%" is no news about a year with one expense in it.
  if (dated && few) sentences.push(t("count", { count }));
  if (!few && peak !== null) {
    const withYear = period.from.slice(0, 4) !== period.to.slice(0, 4);
    const [first, second] = peak.months.map((month) =>
      names.month(month, withYear),
    );
    sentences.push(
      second === undefined
        ? t("peakOne", { month: first, percent: peak.percent })
        : t("peakTwo", {
            first,
            second: names.month(peak.months[1], withYear, false),
            percent: peak.percent,
          }),
    );
  }
  if (comparison !== null) {
    sentences.push(
      t(`comparison.${comparison.change}`, {
        value: comparison.value,
        when: t(`when.${comparison.against}`, {
          year: String(comparison.year),
        }),
      }),
    );
  }
  if (sentences.length === 0) sentences.push(t("count", { count }));

  return sentences.join(" ");
}

function highestOf(buckets: ReportCurrencyView["buckets"]): string {
  return buckets.reduce((most, bucket) =>
    BigInt(bucket.amount) > BigInt(most.amount) ? bucket : most,
  ).start;
}

const TRAY =
  "flex gap-0.5 rounded-full bg-wash-2 p-[3px] max-lg:w-full lg:shrink-0";
const HIGHLIGHT =
  "rounded-full bg-card shadow-[0_1px_2px_color-mix(in_oklch,var(--foreground)_12%,transparent)]";
const SEGMENT =
  "flex h-11 min-w-11 items-center justify-center gap-1 rounded-full px-2 text-xs font-semibold whitespace-nowrap focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-lg:flex-1 lg:h-9 lg:px-3.5";

function segmentClass(active: boolean) {
  return cn(SEGMENT, active ? HIGHLIGHT : "text-muted-foreground");
}

/**
 * Three months, twelve, a calendar year, or everything.
 *
 * Buttons that are pressed rather than radios: the one in the middle opens a
 * list of years, and a radio that opens a menu is neither.
 */
function PeriodPicker({
  periods,
  chosen,
  onChoose,
}: {
  periods: SpendingReportView["periods"];
  chosen: string;
  onChoose: (key: string) => void;
}) {
  const t = useTranslations("groupStats");
  const years = periods
    .map((period) => period.key)
    .filter((key) => /^\d{4}$/.test(key));
  const year = years.includes(chosen) ? chosen : years[0];

  const fixed = (key: "3m" | "12m" | "all") =>
    periods.some((period) => period.key === key) && (
      <button
        type="button"
        aria-pressed={chosen === key}
        data-chosen={chosen === key || undefined}
        onClick={() => onChoose(key)}
        className={segmentClass(chosen === key)}
      >
        {t(`periods.${key}`)}
      </button>
    );

  return (
    <SlidingTray
      role="group"
      aria-label={t("periodLabel")}
      highlightClassName={HIGHLIGHT}
      className={TRAY}
    >
      {fixed("3m")}
      {fixed("12m")}
      {years.length === 1 ? (
        <button
          type="button"
          aria-pressed={chosen === year}
          data-chosen={chosen === year || undefined}
          onClick={() => onChoose(year)}
          className={segmentClass(chosen === year)}
        >
          {year}
        </button>
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label={t("chooseYear", { year })}
            data-chosen={chosen === year || undefined}
            className={segmentClass(chosen === year)}
          >
            {year}
            <ChevronDown aria-hidden="true" className="size-3.5 shrink-0" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-32">
            <DropdownMenuRadioGroup
              value={years.includes(chosen) ? chosen : ""}
              onValueChange={onChoose}
            >
              {years.map((one) => (
                <DropdownMenuRadioItem
                  key={one}
                  value={one}
                  className="min-h-11 lg:min-h-8"
                >
                  {one}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {fixed("all")}
    </SlidingTray>
  );
}

/**
 * One currency at a time, with every total in sight.
 *
 * The totals are on the choices themselves because they are never added up:
 * a reader who sees one figure on the page has to be able to see that there
 * is another.
 */
function CurrencyPicker({
  currencies,
  chosen,
  onChoose,
}: {
  currencies: ReportPeriodView["currencies"];
  chosen: string;
  onChoose: (currency: string) => void;
}) {
  const t = useTranslations("groupStats");
  const keys = rovingChoice({
    values: currencies.map((one) => one.currency),
    selected: chosen,
    onSelect: onChoose,
  });
  return (
    <div
      role="radiogroup"
      aria-label={t("currencyLabel")}
      className="flex flex-wrap gap-2"
    >
      {currencies.map(({ currency, totalSpent }) => {
        const on = currency === chosen;
        return (
          <button
            key={currency}
            type="button"
            role="radio"
            aria-checked={on}
            {...keys(currency)}
            onClick={() => onChoose(currency)}
            className={cn(
              "flex min-h-11 items-center gap-2 rounded-full px-4 text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none lg:min-h-9",
              on
                ? "bg-card shadow-[0_0_0_1.5px_var(--foreground)]"
                : "text-muted-foreground shadow-[0_0_0_1px_var(--border)] hover:bg-wash-1",
            )}
          >
            <span className="font-semibold">{currency}</span>{" "}
            <Amount minorUnits={totalSpent} currency={currency} />
          </button>
        );
      })}
    </div>
  );
}
