"use client";

import { useLocale, useTranslations } from "next-intl";
import { Amount, BalanceAmount } from "@/components/money/amount";
import { useDateFormatter } from "@/i18n/format-context";
import type { DayView } from "@/modules/snapshots/day-view";

/**
 * Frame S2's body: the balances and the entries of one kept day.
 *
 * Every figure keeps the app's money rules. A balance takes its tone, sign
 * and word from `BalanceAmount`, which reads `TONE`; an entry's amount is
 * plain ink, as it is in the transactions list, because what somebody spent
 * is not what anybody owes. Nothing here is a control: rows are not links,
 * since the entry they would open is today's, or is gone.
 */
export function VersionDay({ view }: { view: DayView }) {
  const t = useTranslations("earlierVersions");
  const dates = useDateFormatter();
  const locale = useLocale();
  const list = (names: readonly string[]) =>
    new Intl.ListFormat(locale, { type: "conjunction" }).format(names);

  return (
    <div className="flex flex-col gap-5">
      {view.balances.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            {t("balances")}
          </h2>
          {view.balances.map((group) => (
            <ul
              key={group.currency}
              className="divide-y divide-border overflow-hidden rounded-xl border bg-card"
            >
              {group.entries.map((entry) => (
                <li
                  key={entry.participantId}
                  className="flex items-center gap-3 px-3.5 py-2.5"
                >
                  <span className="min-w-0 flex-1 truncate text-sm">
                    {entry.displayName}
                  </span>
                  <BalanceAmount
                    minorUnits={entry.amount}
                    currency={group.currency}
                    size="small"
                  />
                </li>
              ))}
            </ul>
          ))}
        </section>
      )}

      <section className="space-y-2">
        <h2 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          {t("entriesTitle")}
        </h2>
        {view.entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("noEntries")}</p>
        ) : (
          <ul className="divide-y divide-border overflow-hidden rounded-xl border bg-card">
            {view.entries.map((entry) => (
              <li
                key={entry.id}
                className="flex items-center gap-3 px-3.5 py-2.5"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">
                    {entry.kind === "repayment"
                      ? t("repayment", {
                          from: entry.from[0] ?? "",
                          to: entry.to ?? "",
                        })
                      : entry.description}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {dates.plain(entry.date)}
                    {entry.kind !== "repayment" &&
                      ` · ${
                        entry.kind === "income"
                          ? t("receivedBy", { names: list(entry.from) })
                          : t("paidBy", { names: list(entry.from) })
                      }`}
                  </span>
                </span>
                <Amount
                  minorUnits={entry.amount}
                  currency={entry.currency}
                  className="shrink-0 text-sm font-medium tabular-nums"
                />
              </li>
            ))}
          </ul>
        )}
        {view.hidden > 0 && (
          <p className="text-xs text-pretty text-muted-foreground">
            {t("more", { count: view.hidden })}
          </p>
        )}
      </section>
    </div>
  );
}
