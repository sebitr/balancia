"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronRight } from "lucide-react";
import type { LiveEntry } from "@/modules/live/entry-shape";
import { useJustAdded, useLiveEntries } from "./live-group";
import { LiveDots, LiveFace } from "./live-face";
import { LiveSheet } from "./live-sheet";
import { peopleIn, useNames } from "./names";
import { useLinger } from "./use-linger";
import { useSummary } from "./words";

/** As long as `live-shrink` in `globals.css`. */
const LEAVE_MS = 180;

/**
 * "Grace is adding an expense": what is about to be in the group and is not
 * yet, so that nobody else adds it too.
 *
 * Over the page and never in it, dashed where everything saved is solid, and
 * with its amount in ordinary ink: it is nobody's money until it is saved.
 */
export function LivePill({ hidden }: { hidden: boolean }) {
  const t = useTranslations("group.live");
  const summary = useSummary();
  const names = useNames();
  const entries = useLiveEntries();
  const added = useJustAdded();
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(0);

  const adding = useMemo(
    () => entries.filter((entry) => entry.state === "adding"),
    [entries],
  );
  const news = useMemo(
    () =>
      hidden
        ? null
        : adding.length > 0
          ? { saved: false, entries: adding }
          : added
            ? { saved: true, entries: [added] }
            : null,
    [hidden, adding, added],
  );
  const { shown, leaving } = useLinger(news, LEAVE_MS);

  const title = (what: { saved: boolean; entries: readonly LiveEntry[] }) => {
    const people = peopleIn(what.entries);
    if (what.saved) return t("added", { name: people[0]!.name });
    return people.length === 1
      ? t("adding", {
          name: people[0]!.name,
          type: what.entries[0]!.details?.type ?? "expense",
        })
      : t("addingMany", { names: names(people) });
  };
  const words =
    shown?.entries.map(({ details }) => summary(details)).filter(Boolean) ?? [];
  // Alone, the whole of it; among several, what each is called.
  const line =
    shown && shown.entries.length > 1
      ? shown.entries
          .map(({ details }) => details?.description)
          .filter(Boolean)
          .join(" · ")
      : words[0];

  return (
    <>
      {/* Who, and not what: said again for every word typed it would never
          stop talking. The sheet has the rest. */}
      <span aria-live="polite" className="sr-only">
        {news && title(news)}
      </span>
      {shown && (
        <button
          type="button"
          data-state={leaving ? "closed" : "open"}
          inert={leaving || undefined}
          onClick={() => {
            setOpened((times) => times + 1);
            setOpen(true);
          }}
          className="pointer-events-auto flex min-h-14 max-w-full live-pill items-center gap-3 rounded-full border-[1.5px] border-dashed border-muted-foreground/45 bg-card py-2 pr-4 pl-3 text-left text-card-foreground shadow-lg transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none"
        >
          <span className="flex shrink-0 -space-x-2.5">
            {peopleIn(shown.entries)
              .slice(0, 3)
              .map((who, index, { length }) => (
                <LiveFace
                  key={who.id}
                  who={who}
                  doing={shown.saved ? "saved" : "writing"}
                  // The next face would cover any but the last one's.
                  badgeClassName={index < length - 1 ? "hidden" : undefined}
                  beat={shown.entries
                    .filter((entry) => entry.who.id === who.id)
                    .map((entry) => summary(entry.details))
                    .join()}
                />
              ))}
          </span>
          <span className="flex min-w-0 flex-col">
            <span className="flex items-center gap-2 text-sm font-medium">
              <span className="line-clamp-2">{title(shown)}</span>
              {!shown.saved && <LiveDots />}
            </span>
            {line && (
              <span
                key={line}
                className="motion-swap truncate text-xs text-muted-foreground tabular-nums"
              >
                {line}
              </span>
            )}
          </span>
          <ChevronRight
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground"
          />
        </button>
      )}
      <LiveSheet
        key={opened}
        open={open}
        onOpenChange={setOpen}
        entries={shown?.entries}
      />
    </>
  );
}
