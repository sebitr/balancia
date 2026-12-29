"use client";

import { useId, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { rovingChoice } from "@/components/ui/roving-choice";
import { SlidingTray } from "@/components/ui/sliding-tray";
import { cn } from "@/lib/utils";

const VIEWS = ["groups", "people"] as const;
type View = (typeof VIEWS)[number];

/**
 * Home's one switch: the same balances by group, or by person.
 *
 * Kept in the address, so that Back from a person returns to the people and a
 * reload stays where it was, and written with the History API rather than the
 * router: both sides are already here, and running the dashboard's queries
 * again to show the other one would be a pause for nothing. `useSearchParams`
 * follows it either way, which leaves the address the only place the choice
 * is held.
 *
 * Not remembered beyond that. Home opens on the groups, which is where the
 * sidebar, the shortcuts and everybody's habits expect it to.
 */
export function HomeViews({
  groups,
  people,
}: {
  groups: ReactNode;
  people: ReactNode;
}) {
  const t = useTranslations("people.list");
  const params = useSearchParams();
  const view: View = params.get("view") === "people" ? "people" : "groups";
  const id = useId();

  const choose = (next: View) => {
    const rest = new URLSearchParams(window.location.search);
    if (next === "people") rest.set("view", next);
    else rest.delete("view");
    const query = rest.toString();
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${query && `?${query}`}`,
    );
  };
  const roving = rovingChoice({
    values: VIEWS,
    selected: view,
    onSelect: choose,
  });

  return (
    <>
      <SlidingTray
        role="tablist"
        aria-label={t("switchLabel")}
        highlightClassName="rounded-lg bg-accent"
        className="flex gap-0.5 rounded-xl bg-wash-2 p-[3px] lg:w-fit"
      >
        {VIEWS.map((one) => (
          <button
            key={one}
            type="button"
            role="tab"
            id={`${id}-${one}`}
            aria-selected={view === one}
            aria-controls={`${id}-panel`}
            data-chosen={view === one || undefined}
            onClick={() => choose(one)}
            {...roving(one)}
            className={cn(
              "flex h-11 flex-1 items-center justify-center rounded-lg text-sm transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none lg:h-8.5 lg:flex-none lg:px-5",
              view === one
                ? "bg-accent font-semibold text-foreground"
                : "font-medium text-muted-foreground hover:text-foreground",
            )}
          >
            {t(one)}
          </button>
        ))}
      </SlidingTray>
      <div
        role="tabpanel"
        id={`${id}-panel`}
        aria-labelledby={`${id}-${view}`}
        className="flex flex-col gap-[26px]"
      >
        {view === "people" ? people : groups}
      </div>
    </>
  );
}
