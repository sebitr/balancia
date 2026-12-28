import { filterParams, NO_FILTER } from "@/components/expenses/list-filter";
import { withQuery } from "@/components/expenses/list-query";
import type { ListFilter } from "@/components/expenses/list-filter";
import { UNCATEGORISED } from "@/modules/expenses/spread";

/**
 * Where a figure on the statistics page leads: the transactions it is made of.
 *
 * Every one of them goes through the list's own filter, so the reader lands on
 * a list whose controls show what is switched on and can switch it off.
 *
 * The list has no filter for a currency. A link that promises "24 expenses"
 * therefore only does so in a group that spends in one; see `counts` in
 * `group-statistics.tsx`.
 */

/** The days a list is held to. Null leaves that end open. */
export interface Days {
  readonly from: string | null;
  readonly to: string | null;
}

function listed(groupId: string, days: Days, filter: Partial<ListFilter>) {
  const dated = days.from !== null || days.to !== null;
  return withQuery(
    `/groups/${groupId}/expenses`,
    filterParams({
      ...NO_FILTER,
      ...(dated
        ? { when: "custom", from: days.from ?? "", to: days.to ?? "" }
        : {}),
      ...filter,
    }).toString(),
  );
}

export function expensesHref(
  groupId: string,
  days: Days,
  narrowed: Partial<ListFilter> = {},
): string {
  // The kind is always said. Without it a list for no category holds every
  // repayment too, since a repayment has none either.
  return listed(groupId, days, { kinds: ["expense"], ...narrowed });
}

export function categoryHref(
  groupId: string,
  days: Days,
  category: string | null,
  subcategory?: string,
): string {
  return expensesHref(
    groupId,
    days,
    subcategory === undefined
      ? { categories: [category ?? UNCATEGORISED] }
      : { subcategories: [`${category}.${subcategory}`] },
  );
}

export function incomeHref(groupId: string, days: Days): string {
  return listed(groupId, days, { kinds: ["revenue"] });
}

export function repaymentsHref(groupId: string, days: Days): string {
  return listed(groupId, days, { kinds: ["settlement"] });
}
