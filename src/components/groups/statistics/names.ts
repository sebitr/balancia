"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import { hasGlyph } from "@/components/expenses/category-icon";
import { useDateFormatter, useFormatPreferences } from "@/i18n/format-context";
import { parsePlainDate } from "@/i18n/format";
import type { Granularity } from "@/modules/groups/member-stats";
import type { ReportBucketView } from "@/modules/groups/spending-report";

/** What a category and a subcategory are called, in the reader's language. */
export function useCategoryNames(): {
  category: (category: string | null) => string;
  subcategory: (category: string, subcategory: string) => string;
} {
  const t = useTranslations("groupStats");
  const tCategories = useTranslations("expenses.categories");
  const tSub = useTranslations("expenses.subcategories");
  return {
    category: (category) =>
      category === null
        ? t("uncategorized")
        : hasGlyph(category)
          ? tCategories(category)
          : category,
    // The cast is what the nesting costs: `t()` is typed over the literal key
    // paths in `en.json`, and most pairs of a parent and a leaf are not one.
    // The pairs reaching this came out of the taxonomy, so they are.
    subcategory: (category, subcategory) =>
      tSub(`${category}.${subcategory}` as Parameters<typeof tSub>[0]),
  };
}

export interface SpanNames {
  /** "1 January" to "27 December 2026", the year said once when it is one. */
  ends: (from: string, to: string) => { from: string; to: string };
  /** A bar in full: "November 2026", "Q4 2026", "5 Oct to 11 Oct". */
  bucket: (bucket: ReportBucketView, granularity: Granularity) => string;
  /** A month in a sentence, which it opens unless told otherwise. */
  month: (start: string, withYear: boolean, opening?: boolean) => string;
  shortMonth: (start: string) => string;
  /** One letter, for twelve bars across a phone. */
  narrowMonth: (start: string) => string;
}

/**
 * Dates as this page says them.
 *
 * Months come from `Intl` rather than through the reader's date notation: that
 * choice settles the order of a numeric date, and "November 2026" has no order
 * to settle. A whole day follows the notation.
 */
export function useSpanNames(): SpanNames {
  const t = useTranslations("groupStats");
  const dates = useDateFormatter();
  const { dateFormat, formatLocale } = useFormatPreferences();

  return useMemo(() => {
    const format = (options: Intl.DateTimeFormatOptions) => {
      const formatter = new Intl.DateTimeFormat(formatLocale, {
        ...options,
        timeZone: "UTC",
      });
      return (day: string) => formatter.format(parsePlainDate(day));
    };
    const dayAndMonth = format({ day: "numeric", month: "long" });
    const monthAndYear = format({ month: "long", year: "numeric" });
    const month = format({ month: "long" });

    // French and Spanish write a month small, and these start a line.
    const capital = (text: string) =>
      text.charAt(0).toLocaleUpperCase(formatLocale) + text.slice(1);

    return {
      ends: (from, to) => ({
        from:
          dateFormat === "auto" && from.slice(0, 4) === to.slice(0, 4)
            ? dayAndMonth(from)
            : dates.plain(from, "long"),
        to: dates.plain(to, "long"),
      }),
      bucket: (bucket, granularity) => {
        if (granularity === "week") {
          return t("week", {
            from: dates.plain(bucket.from, "dayMonth"),
            to: dates.plain(bucket.to, "dayMonth"),
          });
        }
        if (granularity === "quarter") {
          return t("quarter", {
            quarter: (Number(bucket.start.slice(5, 7)) + 2) / 3,
            year: bucket.start.slice(0, 4),
          });
        }
        return capital(monthAndYear(bucket.start));
      },
      month: (start, withYear, opening = true) => {
        const name = withYear ? monthAndYear(start) : month(start);
        return opening ? capital(name) : name;
      },
      shortMonth: format({ month: "short" }),
      narrowMonth: format({ month: "narrow" }),
    };
  }, [t, dates, dateFormat, formatLocale]);
}
