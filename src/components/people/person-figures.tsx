"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { rowFigure } from "@/components/dashboard/group-sections";
import { BalanceArrow } from "@/components/money/balance-arrow";
import { TONE, type BalanceTone } from "@/components/money/balance-tone";
import { useNumberLocale } from "@/i18n/format-context";
import { cn } from "@/lib/utils";
import { formatMoney, money } from "@/modules/currencies/money";
import { readTotal, type PersonTotalView } from "./person-view";
import { useGroupNames } from "./use-group-names";

/**
 * What stands between the reader and one person, a line to a currency, at the
 * end of a row.
 *
 * Where repayments run both ways the line is the difference, and it says
 * "overall": nobody can pay that sum in one go. What the reader owes of it is
 * then a line of its own with the group it is owed in, because it is the half
 * waiting on them and the difference would hide it.
 */
export function PersonFigures({
  totals,
  exact = false,
  className,
}: {
  totals: readonly PersonTotalView[];
  /**
   * With the cents. A list is scanned and rounds, as Home's groups do; a row
   * beside a card that has the cents does not.
   */
  exact?: boolean;
  className?: string;
}) {
  const t = useTranslations("people.list");
  const tHome = useTranslations("dashboard");
  const groupNames = useGroupNames();

  return (
    <span className={cn("flex flex-col items-end gap-0.5", className)}>
      {totals.map((total) => {
        const { tone, net, bothWays } = readTotal(total);
        const { currency } = total;
        const owes = (
          <Figure
            tone="negative"
            minorUnits={total.youOwe}
            currency={currency}
            exact={exact}
          >
            {t("oweIn", { groups: groupNames(total.oweIn) })}
          </Figure>
        );

        if (tone === "neutral") {
          return (
            <span key={currency} className="contents">
              <EachWay
                minorUnits={total.youOwe}
                currency={currency}
                exact={exact}
              />
              {owes}
            </span>
          );
        }
        return (
          <span key={currency} className="contents">
            <Figure
              tone={tone}
              minorUnits={net}
              currency={currency}
              exact={exact}
            >
              {tone === "positive"
                ? bothWays
                  ? t("owedOverall")
                  : tHome("wordOwedToYou")
                : bothWays
                  ? t("oweOverall")
                  : tHome("wordYouOwe")}
            </Figure>
            {bothWays && tone === "positive" && owes}
          </span>
        );
      })}
    </span>
  );
}

/** One figure and its words: under it on a phone, beside it from `lg`. */
function Figure({
  tone,
  minorUnits,
  currency,
  exact,
  children,
}: {
  tone: BalanceTone;
  minorUnits: string;
  currency: string;
  exact: boolean;
  children: ReactNode;
}) {
  const written = useFigure(exact);
  return (
    <span
      className={cn(
        "flex flex-col items-end lg:flex-row lg:items-center lg:gap-1.5",
        TONE[tone].ink,
      )}
    >
      <span className="inline-flex items-center gap-1.5 text-base font-medium whitespace-nowrap tabular-nums lg:text-sm lg:font-semibold">
        <BalanceArrow tone={tone} className="size-[15px]" />
        <span>{written(minorUnits, currency)}</span>
      </span>{" "}
      <span className="text-right text-xs">{children}</span>
    </span>
  );
}

/** "CHF 30 each way": a sum with no direction, so no arrow and no tone. */
function EachWay({
  minorUnits,
  currency,
  exact,
}: {
  minorUnits: string;
  currency: string;
  exact: boolean;
}) {
  const t = useTranslations("people.list");
  const written = useFigure(exact);
  return (
    <span className="text-right text-base font-medium tabular-nums lg:text-sm lg:font-semibold">
      {t("eachWay", { amount: written(minorUnits, currency) })}
    </span>
  );
}

function useFigure(exact: boolean) {
  const locale = useNumberLocale();
  const t = useTranslations("money");
  return (minorUnits: string, currency: string) => {
    const { fractionDigits, approximate } = exact
      ? { fractionDigits: undefined, approximate: false }
      : rowFigure(minorUnits, currency);
    const figure = formatMoney(money(BigInt(minorUnits), currency), {
      locale,
      fractionDigits,
    });
    return approximate ? t("approximately", { amount: figure }) : figure;
  };
}
