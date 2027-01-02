"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2, TriangleAlert, WifiOff } from "lucide-react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  listElsewhere,
  listQueuedFor,
  subscribeToOutbox,
  type QueuedEntry,
} from "@/lib/offline/outbox";
import { useDeviceActor } from "./device-actor";
import { PendingRow } from "./pending-row";
import { useOnline } from "./use-online";

/**
 * The one piece of chrome this feature adds: a line above the group saying
 * what has not reached the server yet.
 *
 * It is the answer to the question the queue creates. Somebody who types four
 * expenses at dinner with no signal has, from the app's point of view, added
 * nothing to the group — the list is unchanged and the balances are unchanged,
 * and without this they would have no way to tell that from the app having
 * lost their evening. So the count is stated plainly, on the screen the
 * changes belong to, and tapping it shows exactly which ones, each of which can
 * be dropped.
 *
 * It renders nothing when the queue is empty, which is almost always. That the
 * numbers below are the ones from earlier is a line of its own, on every screen
 * of the app: see `FreshnessNotice`.
 *
 * The group on screen and the reader's own changes in it, both from
 * `useDeviceActor` — see `listQueuedFor` for why nobody else's are counted —
 * and, by default, their refused ones in other groups, which may have no
 * screen left of their own (`listElsewhere`). `elsewhere="all"` adds the
 * waiting ones, for Home; `"none"` leaves other groups out.
 */
export function PendingStrip({
  elsewhere = "held",
}: {
  elsewhere?: "held" | "all" | "none";
}) {
  const t = useTranslations("outbox");
  const online = useOnline();
  const actor = useDeviceActor();
  const [entries, setEntries] = useState<{
    here: QueuedEntry[];
    away: QueuedEntry[];
  }>({ here: [], away: [] });
  const [showing, setShowing] = useState(false);

  const reload = useCallback(() => {
    if (!actor) return;
    void Promise.all([
      listQueuedFor(actor),
      elsewhere === "none"
        ? []
        : listElsewhere(actor, { waitingToo: elsewhere === "all" }),
    ]).then(([here, away]) => setEntries({ here, away }));
  }, [actor, elsewhere]);

  useEffect(() => {
    reload();
    return subscribeToOutbox(reload);
  }, [reload]);

  const { here, away } = entries;
  const count = here.length + away.length;
  const blocked = [...here, ...away].filter(
    (entry) => entry.status === "blocked",
  ).length;
  if (count === 0) return null;

  return (
    <>
      <button
        type="button"
        onClick={() => setShowing(true)}
        className="flex w-full items-center gap-2.5 rounded-xl border bg-muted/50 px-3 py-2.5 text-left text-sm text-muted-foreground"
      >
        {blocked > 0 ? (
          <TriangleAlert
            aria-hidden="true"
            className="size-4 shrink-0 text-destructive"
          />
        ) : online ? (
          <Loader2
            aria-hidden="true"
            className="size-4 shrink-0 animate-spin"
          />
        ) : (
          <WifiOff aria-hidden="true" className="size-4 shrink-0" />
        )}
        <span className="text-pretty">
          {blocked > 0
            ? t("stripBlocked", { count: blocked })
            : online
              ? t("stripSyncing", { count })
              : t("stripWaiting", { count })}
        </span>
      </button>

      <Sheet open={showing} onOpenChange={setShowing}>
        <SheetContent
          side="bottom"
          // The queue as a list of rows: a short list on a desk.
          desk="md"
          className="overflow-y-auto max-lg:max-h-[80dvh]"
        >
          <SheetHeader>
            <SheetTitle>{t("sheetTitle")}</SheetTitle>
            <SheetDescription>{t("sheetBody")}</SheetDescription>
          </SheetHeader>
          <ul className="flex flex-col gap-2 px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
            {here.map((entry) => (
              <PendingRow key={entry.clientKey} entry={entry} />
            ))}
            {away.map((entry) => (
              <PendingRow
                key={entry.clientKey}
                entry={entry}
                groupName={entry.groupName}
              />
            ))}
          </ul>
        </SheetContent>
      </Sheet>
    </>
  );
}
