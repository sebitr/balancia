import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Bot } from "lucide-react";
import { SlidingTray } from "@/components/ui/sliding-tray";
import { cn } from "@/lib/utils";

/** What the history can be narrowed to; `all` is no narrowing. */
export type ActivityFilterName = "all" | "assistant";

const FILTERS: readonly ActivityFilterName[] = ["all", "assistant"];

/** The filter an address asks for. Anything unknown is the whole history. */
export function activityFilterFrom(
  via: string | string[] | undefined,
): ActivityFilterName {
  return via === "assistant" ? "assistant" : "all";
}

/**
 * Everything, or only what an AI assistant did.
 *
 * Links and not buttons: the narrowing is done by the query, so that it
 * reaches past the latest hundred events, and the address is what carries it
 * through a refresh. They replace the address, so the way back still leads out
 * of the history and not through the filters tried on it.
 */
export async function ActivityFilter({
  groupId,
  filter,
}: {
  groupId: string;
  filter: ActivityFilterName;
}) {
  const t = await getTranslations("activity");
  const path = `/groups/${groupId}/activity`;

  return (
    <nav aria-label={t("filter.label")}>
      <SlidingTray
        as="ul"
        highlightClassName="rounded-md bg-accent"
        className="flex gap-0.5 rounded-xl bg-wash-2 p-[3px] lg:w-fit"
      >
        {FILTERS.map((one) => (
          <li key={one} className="flex-1 lg:flex-none">
            <Link
              href={one === "all" ? path : `${path}?via=${one}`}
              replace
              scroll={false}
              aria-current={filter === one ? "page" : undefined}
              data-chosen={filter === one || undefined}
              className={cn(
                "tap-target flex h-7 items-center justify-center gap-1.5 rounded-md text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none lg:h-7.5 lg:px-3 lg:text-sm",
                filter === one
                  ? "bg-accent font-semibold text-foreground"
                  : "font-medium text-muted-foreground hover:text-foreground",
              )}
            >
              {one === "assistant" && (
                <Bot aria-hidden="true" className="size-3.5" />
              )}
              {t(`filter.${one}`)}
            </Link>
          </li>
        ))}
      </SlidingTray>
    </nav>
  );
}
