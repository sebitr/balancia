"use client";

import { startTransition, useOptimistic } from "react";
import { useTranslations } from "next-intl";
import { Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/**
 * The list's search field, which shows a letter before the list has caught up.
 *
 * What is searched for lives in the address, and the list is drawn from it. So
 * a letter typed used to be on screen only once every row had been drawn
 * again, and over a few hundred of them, on a phone, that was most of a second
 * in which the field looked dead.
 *
 * The letter is now the field's own until the list has it: `typed` is drawn at
 * once, in this component alone, and the address is written in a transition,
 * which the next letter interrupts rather than waits for. When the list has
 * been drawn, `typed` is `query` again, so a search changed from anywhere else
 * shows here as it always did.
 */
export function SearchField({
  query,
  onSearch,
  desk = false,
}: {
  /** What the list on screen was searched for. */
  query: string;
  /** Writes the search to the address. Called inside a transition. */
  onSearch: (query: string) => void;
  /** Drawn for the table's filter row rather than for a phone. */
  desk?: boolean;
}) {
  const t = useTranslations("expensesList");
  const [typed, setTyped] = useOptimistic(query);

  const search = (value: string) =>
    startTransition(() => {
      setTyped(value);
      onSearch(value);
    });

  return (
    <div
      className={cn(
        "relative flex-1",
        // From `xl` the table's filters keep to one row, and the field is what
        // gives way first.
        desk ? "min-w-56 basis-56 xl:min-w-36 xl:basis-36" : "min-w-0",
      )}
    >
      <Search
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute top-1/2 -translate-y-1/2 text-muted-foreground",
          desk ? "left-3 size-4" : "left-2.5 size-[15px]",
        )}
      />
      <Input
        type="search"
        value={typed}
        onChange={(event) => search(event.target.value)}
        aria-label={t("searchLabel")}
        placeholder={t("searchPlaceholder")}
        // The platform's own clear affordance is hidden: it sits where ours
        // does and only one of them tells the URL about it.
        className={cn(
          "rounded-xl pr-9 text-base [&::-webkit-search-cancel-button]:hidden",
          desk
            ? "h-9 bg-card pl-9 md:text-sm"
            : "h-[34px] pl-[34px] md:text-xs",
        )}
      />
      {typed !== "" && (
        <button
          type="button"
          onClick={() => search("")}
          aria-label={t("clearSearch")}
          className="tap-target absolute top-1/2 right-2.5 flex size-5 -translate-y-1/2 items-center justify-center rounded-full bg-muted text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none"
        >
          <X aria-hidden="true" className={desk ? "size-3" : "size-[11px]"} />
        </button>
      )}
    </div>
  );
}
