"use client";

import { useTranslations } from "next-intl";
import { useNumberLocale } from "@/i18n/format-context";
import { formatMoney, money } from "@/modules/currencies/money";
import { cn } from "@/lib/utils";
import { percentOf, type Contribution } from "./contribution";
import type { LedgerFigures } from "./people-ledger";

/*
 * The three parts of a bar. Two are the money colours and mean what they mean
 * everywhere: green is what the others owe this person, red what this person
 * owes. What is simply covered is the settled grey, because nothing about it
 * is outstanding. Red is an outline on a wash rather than a fill, so that the
 * missing part reads as missing, in greyscale as well.
 */
const COVERED = "bg-neutral-balance";
const AHEAD = "bg-positive";
const OWED = "border-[1.5px] border-negative bg-negative/15";

/**
 * What one person has put in, against their share, drawn to a scale the whole
 * group is on. The upright mark is the share: a bar that stops short of it
 * owes, one that runs past it is owed.
 *
 * `label` is the sentence that says it. Left out where the sentence is printed
 * beside the bar, which a screen reader would otherwise hear twice.
 */
export function ContributionBar({
  contribution,
  scale,
  label,
}: {
  contribution: Contribution;
  scale: bigint;
  label?: string;
}) {
  const { covered, ahead, owed, share } = contribution;
  const parts = [
    { key: "covered", part: covered, look: COVERED },
    { key: "ahead", part: ahead, look: AHEAD },
    { key: "owed", part: owed, look: OWED },
  ].filter(({ part }) => part > 0n);

  return (
    <span
      {...(label
        ? { role: "img", "aria-label": label }
        : { "aria-hidden": true })}
      className="relative block h-2.5 rounded-full bg-wash-2"
    >
      <span className="flex h-full gap-0.5">
        {parts.map(({ key, part, look }) => (
          <span
            key={key}
            data-part={key}
            className={cn(
              // A cent of debt is still a debt, so no part is ever invisible.
              "min-w-1 shrink-0 first:rounded-l-full last:rounded-r-full",
              look,
            )}
            style={{ width: `calc(${percentOf(part, scale)}% - 2px)` }}
          />
        ))}
      </span>
      {share > 0n && (
        <span
          data-part="share"
          className="absolute -inset-y-1 w-0.5 -translate-x-1/2 rounded-full bg-foreground"
          style={{ left: `${percentOf(share, scale)}%` }}
        />
      )}
    </span>
  );
}

/** What each part of a bar is, for the table's header. */
export function ContributionLegend({ className }: { className?: string }) {
  const t = useTranslations("membersPage.contribution");
  const swatch = "h-2 w-3.5 rounded-sm";
  return (
    <span
      aria-hidden="true"
      className={cn("flex flex-wrap items-center gap-x-3 gap-y-0.5", className)}
    >
      {(
        [
          ["covered", cn(swatch, COVERED)],
          ["ahead", cn(swatch, AHEAD)],
          ["owed", cn(swatch, OWED)],
          ["share", "h-3.5 w-0.5 rounded-full bg-foreground"],
        ] as const
      ).map(([key, look]) => (
        <span key={key} className="flex items-center gap-1.5 whitespace-nowrap">
          <span className={look} />
          {t(key)}
        </span>
      ))}
    </span>
  );
}

/** A figure with no currency on it, for the captions beside a bar. */
function useBareFigure(currency: string): (minorUnits: bigint) => string {
  const locale = useNumberLocale();
  return (minorUnits) =>
    formatMoney(money(minorUnits < 0n ? -minorUnits : minorUnits, currency), {
      locale,
      display: "none",
    });
}

/** What the bar shows, said: how much of the share is covered. */
export function useCoveredText(
  currency: string,
): (contribution: Contribution) => string {
  const t = useTranslations("membersPage.contribution");
  const figure = useBareFigure(currency);
  return ({ share: part, covered, ahead, owed }) => {
    const share = figure(part);
    if (part === 0n) {
      return ahead > 0n
        ? t("aheadOnly", { ahead: figure(ahead) })
        : t("noShare");
    }
    if (ahead > 0n) return t("coveredAhead", { share, ahead: figure(ahead) });
    if (owed === 0n) return t("coveredAll", { share });
    return covered === 0n
      ? t("coveredNone", { share })
      : t("coveredPart", { covered: figure(covered), share });
  };
}

/** Where it came from: what was paid, and what has moved back since. */
export function usePaidText(
  currency: string,
): (figures: LedgerFigures) => string {
  const t = useTranslations("membersPage.contribution");
  const figure = useBareFigure(currency);
  return (figures) => {
    const paid = BigInt(figures.paid);
    const back = BigInt(figures.repaid);
    const words = { paid: figure(paid), repaid: figure(back) };
    if (back === 0n) return paid === 0n ? t("nothing") : t("paid", words);
    if (paid === 0n)
      return back > 0n ? t("repaid", words) : t("gotBack", words);
    return back > 0n ? t("paidRepaid", words) : t("paidGotBack", words);
  };
}

/** "Share 600.00", at the far end of the same line. */
export function useShareText(
  currency: string,
): (figures: LedgerFigures) => string {
  const t = useTranslations("membersPage.contribution");
  const figure = useBareFigure(currency);
  return (figures) => t("shareOf", { share: figure(BigInt(figures.share)) });
}
