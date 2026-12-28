"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { Amount } from "@/components/money/amount";
import { PUSH } from "@/components/motion/transitions";
import { useDateFormatter } from "@/i18n/format-context";
import { cn } from "@/lib/utils";
import type { ReportCurrencyView } from "@/modules/groups/spending-report";
import { expensesHref, type Days } from "./links";
import { useCategoryNames } from "./names";
import { CARD, CARD_TITLE, Chevron, FOCUS, TextLink } from "./parts";

type Entry = ReportCurrencyView["biggest"][number];

/** The five expenses that say most about the total, each one a way in. */
export function LargestExpenses({
  entry,
  groupId,
  days,
  counts,
}: {
  entry: ReportCurrencyView;
  groupId: string;
  days: Days;
  counts: boolean;
}) {
  const t = useTranslations("groupStats");
  const names = useCategoryNames();
  const dates = useDateFormatter();

  const paidBy = ({ payers }: Entry) => {
    if (payers.length !== 1) return t("paidByMany", { count: payers.length });
    const [payer] = payers;
    return payer.isSelf ? t("paidByYou") : t("paidBy", { name: payer.name });
  };

  const filedUnder = ({ category, subcategory }: Entry) =>
    category !== null && subcategory !== null
      ? `${names.category(category)}, ${names.subcategory(category, subcategory)}`
      : names.category(category);

  return (
    <section className={CARD} aria-label={t("biggestTitle")}>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 className={CARD_TITLE}>{t("biggestTitle")}</h2>
        <span className="text-xs text-muted-foreground">
          {t("biggestPart", {
            count: entry.biggest.length,
            percent: entry.biggestPercent,
          })}
        </span>
      </div>

      <ul>
        {entry.biggest.map((one) => (
          <li key={one.id} className="border-t border-border">
            <Link
              href={`/groups/${groupId}/expenses/${one.id}`}
              transitionTypes={PUSH}
              className={cn(
                "-mx-2 flex min-h-11 items-center gap-3 px-2 py-2.5 text-sm hover:bg-wash-1",
                FOCUS,
              )}
            >
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate font-medium">{one.description}</span>{" "}
                <span className="text-xs text-pretty text-muted-foreground">
                  {[dates.plain(one.date), filedUnder(one), paidBy(one)].join(
                    " · ",
                  )}
                </span>
              </span>{" "}
              <Amount
                minorUnits={one.amount}
                currency={entry.currency}
                display="none"
                className="font-semibold whitespace-nowrap"
              />
              <Chevron />
            </Link>
          </li>
        ))}
      </ul>

      <TextLink
        href={expensesHref(groupId, days, { sort: "largest" })}
        className="mt-1 self-start"
      >
        {counts
          ? t("allBySize", { count: entry.entryCount })
          : t("allBySizeNoCount")}
      </TextLink>
    </section>
  );
}
