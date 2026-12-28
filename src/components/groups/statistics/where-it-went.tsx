"use client";

import { useId, useState, type ReactNode } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { ChevronDown } from "lucide-react";
import { Amount } from "@/components/money/amount";
import { PUSH } from "@/components/motion/transitions";
import { Collapse } from "@/components/ui/collapse";
import { cn } from "@/lib/utils";
import type { ReportCurrencyView } from "@/modules/groups/spending-report";
import { categoryHref, type Days } from "./links";
import { useCategoryNames } from "./names";
import { CARD, CARD_TITLE, Chevron, FOCUS } from "./parts";

type Slice = ReportCurrencyView["categories"][number];

/** Past this share, one category is the story and the others are the rest. */
const DOMINANT_PERCENT = 80;

/** How many rows stand before the tail is folded into one. */
const ROWS = 7;

/**
 * What the spending went on, largest first.
 *
 * Every row leads to its expenses, at the end of it: a category with
 * subcategories opens onto those, and a category without goes straight to the
 * list. When one category is nearly everything it is open from the start,
 * since "Home, 98%" has said nothing until Home is taken apart.
 */
export function WhereItWent({
  entry,
  groupId,
  days,
}: {
  entry: ReportCurrencyView;
  groupId: string;
  days: Days;
}) {
  const t = useTranslations("groupStats");
  const { categories } = entry;
  const [first, ...others] = categories;
  const dominant =
    first !== undefined &&
    first.percent > DOMINANT_PERCENT &&
    first.children.length > 0;

  // One left over is a row of its own: "the rest, 1 category" saves nothing.
  const shown = dominant ? 1 : ROWS;
  const folds = categories.length > shown + 1;
  const rows = folds ? categories.slice(0, shown) : categories;
  const tail = folds ? categories.slice(shown) : [];
  const largest = first ? BigInt(first.amount) : 0n;

  const row = (slice: Slice, bare = false) => (
    <CategoryRow
      key={slice.category ?? ""}
      slice={slice}
      currency={entry.currency}
      groupId={groupId}
      days={days}
      largest={bare ? null : largest}
      opened={dominant && slice === first}
    />
  );

  return (
    <section className={cn(CARD, "gap-3")} aria-label={t("whereTitle")}>
      <h2 className={CARD_TITLE}>{t("whereTitle")}</h2>

      {dominant && others.length > 0 && (
        <span aria-hidden="true" className="flex h-2.5 gap-0.5">
          <span
            className="rounded-l-full rounded-r-xs bg-chart-1"
            style={{ flex: `${first.percent} 1 0` }}
          />
          <span
            className={cn("min-w-1.5 rounded-l-xs rounded-r-full", QUIET)}
            style={{ flex: `${100 - first.percent} 1 0` }}
          />
        </span>
      )}

      <ul className="flex flex-col">
        {rows.map((slice) => row(slice, dominant))}
        {tail.length > 0 && (
          <li
            className={cn(dominant && "mt-1.5 border-t border-border pt-1.5")}
          >
            <Disclosure
              label={t("rest", { count: tail.length })}
              amount={tail
                .reduce((sum, slice) => sum + BigInt(slice.amount), 0n)
                .toString()}
              currency={entry.currency}
              percent={
                Math.round(
                  tail.reduce((sum, slice) => sum + slice.percent, 0) * 10,
                ) / 10
              }
            >
              <ul className={INNER}>{tail.map((slice) => row(slice, true))}</ul>
            </Disclosure>
          </li>
        )}
      </ul>
    </section>
  );
}

/** A second-rank bar: the first chart colour, let down towards the card. */
const QUIET = "bg-[color-mix(in_oklch,var(--chart-1)_65%,var(--card))]";

const INNER = "ml-0.5 flex flex-col border-l border-border pl-3.5";

function CategoryRow({
  slice,
  currency,
  groupId,
  days,
  largest,
  opened,
}: {
  slice: Slice;
  currency: string;
  groupId: string;
  days: Days;
  /** What a full bar stands for, or null for a row with no bar. */
  largest: bigint | null;
  opened: boolean;
}) {
  const t = useTranslations("groupStats");
  const names = useCategoryNames();
  const { category, children } = slice;
  const label = names.category(category);
  const href = categoryHref(groupId, days, category);
  const bar =
    largest === null ? null : (
      <Bar part={BigInt(slice.amount)} whole={largest} />
    );

  if (category === null || children.length === 0) {
    return (
      <li>
        <RowLink
          href={href}
          label={label}
          amount={slice.amount}
          currency={currency}
          percent={slice.percent}
        >
          {bar}
        </RowLink>
      </li>
    );
  }

  const widest = [slice.remainder, ...children.map((child) => child.amount)]
    .map(BigInt)
    .reduce((most, amount) => (amount > most ? amount : most), 0n);

  return (
    <li>
      <Disclosure
        label={label}
        amount={slice.amount}
        currency={currency}
        percent={slice.percent}
        bar={bar}
        opened={opened}
      >
        <ul className={INNER}>
          {children.map((child) => (
            <li key={child.subcategory}>
              <RowLink
                href={categoryHref(groupId, days, category, child.subcategory)}
                label={names.subcategory(category, child.subcategory)}
                amount={child.amount}
                currency={currency}
                percent={child.percent}
              >
                <Bar part={BigInt(child.amount)} whole={widest} />
              </RowLink>
            </li>
          ))}
          {BigInt(slice.remainder) > 0n && (
            // Not a link: the list has no filter for "nothing beneath it".
            <li className="py-2 lg:py-1.5">
              <RowText
                label={t("noSubcategory")}
                amount={slice.remainder}
                currency={currency}
                percent={
                  Number(
                    (BigInt(slice.remainder) * 1000n) / BigInt(slice.amount),
                  ) / 10
                }
                end={<span className="w-3.5 shrink-0" />}
              />
              <Bar part={BigInt(slice.remainder)} whole={widest} />
            </li>
          )}
          <li>
            <Link
              href={href}
              transitionTypes={PUSH}
              className={cn(
                "flex min-h-11 items-center gap-2.5 text-sm font-medium hover:underline lg:min-h-8",
                FOCUS,
              )}
            >
              <span className="min-w-0 flex-1 truncate">
                {t("allOf", { category: label })}
              </span>
              <Chevron />
            </Link>
          </li>
        </ul>
      </Disclosure>
    </li>
  );
}

function RowLink({
  href,
  children,
  ...text
}: {
  href: string;
  label: string;
  amount: string;
  currency: string;
  percent: number;
  children?: ReactNode;
}) {
  return (
    <Link
      href={href}
      transitionTypes={PUSH}
      className={cn(
        "-mx-2 flex min-h-11 flex-col justify-center rounded-md px-2 py-2 hover:bg-wash-1 lg:min-h-0 lg:py-1.5",
        FOCUS,
      )}
    >
      <RowText {...text} end={<Chevron />} />
      {children}
    </Link>
  );
}

function Disclosure({
  opened = false,
  bar,
  children,
  ...text
}: {
  opened?: boolean;
  bar?: ReactNode;
  label: string;
  amount: string;
  currency: string;
  percent: number;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(opened);
  const panel = useId();
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panel}
        onClick={() => setOpen((was) => !was)}
        className={cn(
          "-mx-2 flex min-h-11 w-[calc(100%+1rem)] flex-col justify-center rounded-md px-2 py-2 text-left hover:bg-wash-1 lg:min-h-0 lg:py-1.5",
          open && "font-semibold",
          FOCUS,
        )}
      >
        <RowText
          {...text}
          end={
            <ChevronDown
              aria-hidden="true"
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none",
                open && "rotate-180",
              )}
            />
          }
        />
        {bar}
      </button>
      <Collapse open={open} id={panel}>
        {children}
      </Collapse>
    </>
  );
}

function RowText({
  label,
  amount,
  currency,
  percent,
  end,
}: {
  label: string;
  amount: string;
  currency: string;
  percent: number;
  end: ReactNode;
}) {
  const t = useTranslations("groupStats");
  return (
    <span className="flex w-full items-center gap-2.5 text-sm">
      <span className="min-w-0 flex-1 truncate" title={label}>
        {label}
      </span>{" "}
      <Amount
        minorUnits={amount}
        currency={currency}
        display="none"
        className="font-medium whitespace-nowrap"
      />{" "}
      <span className="min-w-12 text-right text-xs font-normal whitespace-nowrap text-muted-foreground tabular-nums">
        {percent < 0.1 ? t("tiny") : t("percent", { percent })}
      </span>
      {end}
    </span>
  );
}

function Bar({ part, whole }: { part: bigint; whole: bigint }) {
  const width = whole === 0n ? 0 : Number((part * 1000n) / whole) / 10;
  return (
    <span
      aria-hidden="true"
      className="mt-1.5 mr-6 block h-1.5 rounded-full bg-wash-2"
    >
      <span
        data-slot="category-bar"
        className={cn("block h-1.5 min-w-1 rounded-full", QUIET)}
        style={{ width: `${width}%` }}
      />
    </span>
  );
}
