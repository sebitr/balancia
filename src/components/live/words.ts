"use client";

import { useCallback } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useNumberLocale } from "@/i18n/format-context";
import { formatMoney, money } from "@/modules/currencies/money";
import type { LiveEntryDetails, LivePerson } from "@/modules/live/entry-shape";

/** "Dinner at Ramiro · €64.00", as much of it as has been typed. */
export function useSummary(): (details: LiveEntryDetails | null) => string {
  const locale = useNumberLocale();
  return useCallback(
    (details) =>
      details === null
        ? ""
        : [details.description, amountOf(details, locale)]
            .filter(Boolean)
            .join(" · "),
    [locale],
  );
}

/** Null until there is an amount: nobody is adding an expense of nothing. */
export function amountOf(
  { amount, currency }: LiveEntryDetails,
  locale: string,
): string | null {
  return amount === null || BigInt(amount) === 0n
    ? null
    : formatMoney(money(BigInt(amount), currency), { locale });
}

/** "Grace", "Grace and Blaise", "Grace, Blaise and 2 others". */
export function useNames(): (people: readonly LivePerson[]) => string {
  const t = useTranslations("group.live");
  const locale = useLocale();
  return useCallback(
    (people) => {
      const names = people.map(({ name }) => name);
      const shown =
        names.length <= 3
          ? names
          : [...names.slice(0, 2), t("others", { count: names.length - 2 })];
      return new Intl.ListFormat(locale, { type: "conjunction" }).format(shown);
    },
    [t, locale],
  );
}

/** One of each: somebody with two forms open is one person. */
export function peopleIn(
  entries: readonly { readonly who: LivePerson }[],
): LivePerson[] {
  return [...new Map(entries.map(({ who }) => [who.id, who])).values()];
}
