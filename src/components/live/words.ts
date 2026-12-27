"use client";

import { useCallback } from "react";
import { useNumberLocale } from "@/i18n/format-context";
import { formatMoney, money } from "@/modules/currencies/money";
import type { LiveEntryDetails } from "@/modules/live/entry-shape";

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
