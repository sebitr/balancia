"use client";

import {
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { useTranslations } from "next-intl";
import { Amount } from "@/components/money/amount";
import { rovingChoice } from "@/components/ui/roving-choice";
import { useNumberLocale } from "@/i18n/format-context";
import { cn } from "@/lib/utils";
import { formatMoney, money, toMajorString } from "@/modules/currencies/money";
import { minorUnitsPerMajor } from "@/modules/currencies/iso-4217";
import type { Granularity } from "@/modules/groups/member-stats";
import type {
  ReportBucketView,
  ReportPeriodView,
} from "@/modules/groups/spending-report";
import { useSpanNames, type SpanNames } from "./names";
import { TextLink } from "./parts";

/**
 * The spending, bar by bar.
 *
 * A bar says two things. Under a mouse or the keyboard it says them in a
 * tooltip above itself; pressed, it says them in the line under the chart,
 * which stays, and which links to the expenses behind it. A finger gets only
 * the line: a tooltip under a finger is under the finger.
 *
 * The scale is linear. One roof makes eleven other months small, and that is
 * what the year was; the line under the chart is how the small ones are read.
 */
export function SpendChart({
  buckets,
  granularity,
  currency,
  selected,
  onSelect,
  hrefFor,
  counts,
}: {
  buckets: readonly ReportBucketView[];
  granularity: ReportPeriodView["granularity"];
  currency: string;
  /** The `start` of the pressed bar. */
  selected: string;
  onSelect: (start: string) => void;
  hrefFor: (bucket: ReportBucketView) => string;
  /** Whether the list a link opens holds exactly this currency's expenses. */
  counts: boolean;
}) {
  const t = useTranslations("groupStats");
  const names = useSpanNames();
  const locale = useNumberLocale();
  const [tip, setTip] = useState<string | null>(null);
  /** Focus follows a tap too, and a tap gets no tooltip. */
  const touched = useRef(false);

  const { top, ticks } = scaleOf(buckets, currency);
  const heightOf = (amount: bigint) =>
    top === 0n ? 0 : Number((amount * 10000n) / top) / 100;
  const tickLabel = new Intl.NumberFormat(locale, {
    notation: "compact",
    maximumFractionDigits: 1,
  });

  const chosen =
    buckets.find((bucket) => bucket.start === selected) ?? buckets[0];
  const keys = rovingChoice({
    values: buckets.map((bucket) => bucket.start),
    selected: chosen.start,
    onSelect,
  });
  const labels = axisLabels(buckets, granularity, names);
  const amounts = ticks.map((tick) =>
    tickLabel.format(Number(toMajorString(money(tick, currency)))),
  );
  // German spells a hundred thousand out where French writes "100 k", so the
  // bars start where the longest of these ends.
  const gutter = {
    paddingLeft: `calc(${Math.max(0, ...amounts.map((one) => one.length))}ch + 0.5rem)`,
  };

  return (
    <div className="flex flex-col gap-3.5">
      {/* The room above is the tooltip's, over a bar that reaches the top. */}
      <div className="flex flex-col gap-1.5 lg:pt-12">
        <div className="relative h-[150px] border-b border-foreground/30 lg:h-50">
          {ticks.map((tick, index) => (
            <span
              key={tick.toString()}
              aria-hidden="true"
              className="absolute inset-x-0 border-t border-border"
              style={{ bottom: `${heightOf(tick)}%` }}
            >
              {/* The engine's own abbreviation, and a server and a browser may
                  carry different editions of it. */}
              <span
                suppressHydrationWarning
                className="absolute bottom-0.5 left-0 text-2xs whitespace-nowrap text-muted-foreground tabular-nums"
              >
                {amounts[index]}
              </span>
            </span>
          ))}

          <div
            role="radiogroup"
            aria-label={t(`chart.${granularity}`)}
            className={cn(
              "absolute inset-0 flex text-2xs",
              gapFor(buckets.length),
            )}
            suppressHydrationWarning
            style={gutter}
          >
            {buckets.map((bucket, index) => {
              const on = bucket.start === chosen.start;
              const roving = keys(bucket.start);
              return (
                <button
                  key={bucket.start}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  aria-label={spoken(bucket)}
                  tabIndex={roving.tabIndex}
                  onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
                    if (event.key === "Escape") setTip(null);
                    roving.onKeyDown(event);
                  }}
                  onClick={() => onSelect(bucket.start)}
                  onPointerDown={(event: PointerEvent) => {
                    touched.current = event.pointerType === "touch";
                  }}
                  onPointerEnter={(event: PointerEvent) => {
                    if (event.pointerType !== "touch") setTip(bucket.start);
                  }}
                  onPointerLeave={() => setTip(null)}
                  onFocus={(event: FocusEvent<HTMLButtonElement>) => {
                    if (!touched.current) setTip(event.currentTarget.value);
                    touched.current = false;
                  }}
                  onBlur={() => setTip(null)}
                  value={bucket.start}
                  className="group/bar relative flex h-full min-w-0 flex-1 cursor-pointer items-end justify-center rounded-t-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span
                    aria-hidden="true"
                    data-slot="bar"
                    className={cn(
                      "block w-full max-w-11 rounded-t-[3px]",
                      on
                        ? "bg-chart-1"
                        : "bg-[color-mix(in_oklch,var(--chart-1)_65%,var(--card))] group-hover/bar:bg-[color-mix(in_oklch,var(--chart-1)_82%,var(--card))]",
                    )}
                    style={{
                      height: `${heightOf(BigInt(bucket.amount))}%`,
                      // A month with one coffee in it is not an empty one.
                      minHeight: bucket.entryCount > 0 ? 2 : 0,
                    }}
                  />
                  {tip === bucket.start && (
                    <Tip
                      bucket={bucket}
                      currency={currency}
                      name={names.bucket(bucket, granularity)}
                      height={heightOf(BigInt(bucket.amount))}
                      side={sideFor(index, buckets.length)}
                    />
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <div
          aria-hidden="true"
          className={cn(
            "flex h-4 text-2xs text-muted-foreground",
            gapFor(buckets.length),
          )}
          suppressHydrationWarning
          style={gutter}
        >
          {buckets.map((bucket, index) => (
            <span
              key={bucket.start}
              className={cn(
                "flex min-w-0 flex-1 justify-center whitespace-nowrap",
                bucket.start === chosen.start &&
                  "font-semibold text-foreground",
              )}
            >
              <span className="lg:hidden">{labels[index].phone}</span>
              <span className="hidden lg:inline">{labels[index].desk}</span>
            </span>
          ))}
        </div>
      </div>

      <div
        aria-live="polite"
        data-slot="readout"
        className="flex flex-wrap items-center gap-x-3.5 gap-y-1 rounded-lg bg-wash-1 px-3.5 py-2.5 text-sm"
      >
        <span className="font-semibold">
          {names.bucket(chosen, granularity)}
        </span>
        <Amount
          minorUnits={chosen.amount}
          currency={currency}
          className="font-semibold whitespace-nowrap"
        />
        <EntryBehind bucket={chosen} currency={currency} />
        {chosen.entryCount > 0 && (
          <TextLink href={hrefFor(chosen)} className="lg:ml-auto">
            {counts
              ? t("seeExpenses", { count: chosen.entryCount })
              : t("seeAll")}
          </TextLink>
        )}
      </div>
    </div>
  );

  function spoken(bucket: ReportBucketView): string {
    return [
      names.bucket(bucket, granularity),
      formatMoney(money(BigInt(bucket.amount), currency), { locale }),
      t("expenses", { count: bucket.entryCount }),
    ].join(", ");
  }
}

/** The one entry that is most of a bar, or the only one in it. */
function EntryBehind({
  bucket,
  currency,
  className,
}: {
  bucket: ReportBucketView;
  currency: string;
  className?: string;
}) {
  const t = useTranslations("groupStats");
  if (bucket.top === null) return null;
  const alone = bucket.entryCount === 1;
  return (
    <span
      className={cn(
        "flex max-w-full min-w-0 gap-x-1.5",
        className ?? "text-muted-foreground",
      )}
    >
      <span className="truncate">
        {alone
          ? bucket.top.description
          : t("mostly", { entry: bucket.top.description })}
      </span>
      {!alone && (
        <Amount
          minorUnits={bucket.top.amount}
          currency={currency}
          className="whitespace-nowrap"
        />
      )}
    </span>
  );
}

type Side = "left" | "middle" | "right";

/** What a mouse or the keyboard is told, over the bar it is on. */
function Tip({
  bucket,
  currency,
  name,
  height,
  side,
}: {
  bucket: ReportBucketView;
  currency: string;
  name: string;
  height: number;
  side: Side;
}) {
  const t = useTranslations("groupStats");
  return (
    // Hidden from a screen reader, which has all of it: the bar is named with
    // its month, its amount and its count, and the line below says the rest.
    <span
      aria-hidden="true"
      data-slot="chart-tip"
      className={cn(
        "pointer-events-none absolute z-10 flex w-max max-w-72 flex-col items-start rounded-lg bg-foreground px-3 py-2 text-xs text-background",
        side === "left" && "left-0",
        side === "right" && "right-0",
        side === "middle" && "left-1/2 -translate-x-1/2",
      )}
      style={{ bottom: `calc(max(${height}%, 2px) + 8px)` }}
    >
      <span>
        {name}, {t("expenses", { count: bucket.entryCount })}
      </span>
      <Amount
        minorUnits={bucket.amount}
        currency={currency}
        className="text-sm font-semibold"
      />
      <EntryBehind bucket={bucket} currency={currency} className="" />
    </span>
  );
}

/** A tooltip over the first or last bars would leave the card. */
function sideFor(index: number, count: number): Side {
  const place = (index + 0.5) / count;
  if (place < 0.18) return "left";
  if (place > 0.82) return "right";
  return "middle";
}

function gapFor(count: number): string {
  return count > 14 ? "gap-px lg:gap-1" : "gap-[3px] lg:gap-2";
}

/**
 * The top of the scale, and one to four round amounts to draw a line at.
 *
 * In minor units throughout: the only number made of an amount is the one the
 * axis prints, abbreviated, which nothing adds up.
 */
export function scaleOf(
  buckets: readonly { readonly amount: string }[],
  currency: string,
): { top: bigint; ticks: bigint[] } {
  const highest = buckets.reduce(
    (most, bucket) =>
      BigInt(bucket.amount) > most ? BigInt(bucket.amount) : most,
    0n,
  );
  // A little air over the highest bar.
  const top = highest + highest / 20n;
  let step = minorUnitsPerMajor(currency);
  for (let factor = 0; top / step > 4n; factor += 1) {
    // 1, 2, 5, 10, 20, 50 and so on.
    step = factor % 3 === 1 ? (step * 5n) / 2n : step * 2n;
  }
  const ticks: bigint[] = [];
  for (let tick = step; tick <= top; tick += step) ticks.push(tick);
  return { top, ticks };
}

/**
 * What stands under the bars.
 *
 * Twelve months have a name each. More bars than that have no room for one, so
 * the axis says where a year starts, or a month when the bars are weeks.
 */
function axisLabels(
  buckets: readonly ReportBucketView[],
  granularity: Granularity,
  names: SpanNames,
): { phone: string; desk: string }[] {
  if (granularity === "month" && buckets.length <= 12) {
    return buckets.map(({ start }) => ({
      phone: names.narrowMonth(start),
      desk: names.shortMonth(start),
    }));
  }
  const weekly = granularity === "week";
  // A week belongs to the month of its first day inside the period.
  const groupOf = (bucket: ReportBucketView) =>
    weekly ? bucket.from.slice(0, 7) : bucket.start.slice(0, 4);
  const opens = buckets.map(
    (bucket, index) =>
      index === 0 || groupOf(bucket) !== groupOf(buckets[index - 1]),
  );
  return buckets.map((bucket, index) => {
    // The first bars of a series can be the last of a year, and two labels a
    // bar apart would be written over each other.
    const crowded = opens.slice(index + 1, index + 3).some(Boolean);
    if (!opens[index] || (crowded && index === 0)) {
      return { phone: "", desk: "" };
    }
    const label = weekly ? names.shortMonth(bucket.from) : groupOf(bucket);
    return { phone: label, desk: label };
  });
}
