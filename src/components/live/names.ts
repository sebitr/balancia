"use client";

import { useCallback } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { LivePerson } from "@/modules/live/entry-shape";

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
