"use client";

import { useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import { useNumberLocale } from "@/i18n/format-context";
import type { LiveEntry, LivePerson } from "@/modules/live/entry-shape";
import { useLiveEntries, useLiveGroup } from "./live-group";
import { LiveDots, LiveFace } from "./live-face";
import { peopleIn } from "./names";
import { amountOf } from "./words";

/**
 * What somebody has typed so far, read and not touched.
 *
 * It keeps up while it is open. When the entry is saved, or its form closed,
 * the sheet says so and stays: taking it away would leave the reader guessing
 * which of the two it was, and that is the whole question.
 */
export function LiveSheet({
  open,
  onOpenChange,
  entries: offered,
}: {
  /** Mounted anew each time it opens, on whoever is adding then. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What the pill it was opened from is showing. */
  entries: readonly LiveEntry[] | undefined;
}) {
  const t = useTranslations("group.live");
  const group = useLiveGroup();
  const now = useLiveEntries();
  // What it was opened on, each as it last was.
  const [kept, setKept] = useState<readonly LiveEntry[]>([]);
  const wanted = open ? merge(kept, offered ?? [], now) : kept;
  if (!same(kept, wanted)) setKept(wanted);

  const live = new Map(now.map((entry) => [entry.id, entry]));
  const people = peopleIn(wanted);
  const only = people.length === 1 ? people[0]! : null;
  const waiting = wanted.filter(({ id }) => live.get(id)?.state === "adding");

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        desk="sm"
        className="max-h-[85dvh] gap-0 px-4 pb-[max(1.25rem,env(safe-area-inset-bottom))]"
      >
        <SheetTitle className="flex min-h-11 items-center gap-2 pr-10 text-xl font-semibold tracking-[-0.02em]">
          <span className="min-w-0 truncate">
            {only ? t("sheetTitle", { name: only.name }) : t("sheetTitleMany")}
          </span>
          {waiting.length > 0 && <LiveDots />}
        </SheetTitle>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto pt-2">
          {wanted.map((entry) => (
            <Entry
              key={entry.id}
              entry={entry}
              // A save is said for a minute and is true for good.
              state={
                live.get(entry.id)?.state ??
                (entry.state === "saved" ? "saved" : "gone")
              }
              named={only === null}
              groupId={group?.groupId ?? ""}
            />
          ))}
        </div>
        <SheetDescription
          className={
            waiting.length > 0
              ? "px-1 pt-3 text-xs text-muted-foreground"
              : "sr-only"
          }
        >
          {only ? t("unsaved", { name: only.name }) : t("unsavedMany")}
        </SheetDescription>
      </SheetContent>
    </Sheet>
  );
}

function merge(
  kept: readonly LiveEntry[],
  offered: readonly LiveEntry[],
  now: readonly LiveEntry[],
): readonly LiveEntry[] {
  const all = new Map(kept.map((entry) => [entry.id, entry]));
  if (kept.length === 0) for (const entry of offered) all.set(entry.id, entry);
  for (const entry of now) {
    if (entry.state === "adding" || all.has(entry.id)) {
      // A save says which entry it became and may not say what it was.
      all.set(entry.id, {
        ...entry,
        details: entry.details ?? all.get(entry.id)?.details ?? null,
      });
    }
  }
  return [...all.values()];
}

const same = (a: readonly LiveEntry[], b: readonly LiveEntry[]) =>
  a === b || JSON.stringify(a) === JSON.stringify(b);

function Entry({
  entry,
  state,
  named,
  groupId,
}: {
  entry: LiveEntry;
  state: LiveEntry["state"] | "gone";
  /** Among several people, each one's entry says whose it is. */
  named: boolean;
  groupId: string;
}) {
  const t = useTranslations("group.live");
  const locale = useNumberLocale();
  const { details, who } = entry;
  const settling = details?.type === "settle";
  const list = (people: readonly LivePerson[] | undefined) =>
    people?.map(({ name }) => name).join(", ") || null;

  const lines: [string, string | null][] = [
    [t("description"), details?.description || null],
    [t("amount"), details && amountOf(details, locale)],
    [
      t(details?.type === "income" ? "receivedBy" : "paidBy"),
      list(details?.payers),
    ],
    settling
      ? [t("paidTo"), details.to?.name ?? null]
      : [
          t("splitBetween"),
          details?.everyone ? t("everyone") : list(details?.included),
        ],
  ];

  return (
    <section className="flex flex-col gap-3">
      {(named || state !== "adding") && (
        <div className="flex min-h-11 items-center gap-3 px-1">
          <LiveFace
            who={who}
            doing={state === "saved" ? "saved" : "writing"}
            badgeClassName={state === "gone" ? "hidden" : undefined}
          />
          <p role="status" className="min-w-0 flex-1 text-sm font-medium">
            {state === "saved"
              ? t("added", { name: who.name })
              : state === "gone"
                ? t("gone", { name: who.name })
                : who.name}
          </p>
          {state === "saved" && entry.entityId && (
            <Button
              render={
                <Link
                  href={`/groups/${groupId}/${entry.entity === "settlement" ? "settlements" : "expenses"}/${entry.entityId}`}
                />
              }
              variant="outline"
            >
              {t("view")}
            </Button>
          )}
        </div>
      )}
      <dl className="divide-y divide-border rounded-2xl border-[1.5px] border-dashed border-muted-foreground/45 bg-card">
        {lines.map(([label, value]) =>
          // A repayment is not described, so there is no blank to fill in.
          settling && value === null && label === t("description") ? null : (
            <div
              key={label}
              className="flex items-baseline gap-4 px-4 py-3 text-sm"
            >
              <dt className="shrink-0 text-muted-foreground">{label}</dt>
              <dd
                key={value}
                className={
                  value === null
                    ? "min-w-0 flex-1 text-right text-muted-foreground"
                    : "min-w-0 flex-1 motion-swap text-right font-medium break-words tabular-nums"
                }
              >
                {value ?? t("blank")}
              </dd>
            </div>
          ),
        )}
      </dl>
    </section>
  );
}
