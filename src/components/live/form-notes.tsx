"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { findDuplicate } from "@/components/entries/duplicate-note";
import type { LiveEntry, LivePerson } from "@/modules/live/entry-shape";
import { useLiveEntries } from "./live-group";
import { LiveDots, LiveFace } from "./live-face";
import { useSummary } from "./words";

/**
 * What an open form says about somebody else's: that they are adding the same
 * thing, or have the same entry open.
 *
 * Like "similar entry just now" beside it, this is a remark and not a
 * warning. Two people do buy two coffees, and nothing here stops a save.
 */

/** What this form has in it, once the typing has settled. */
export interface Mine {
  readonly type: "expense" | "income" | "settle";
  readonly amountMinor: bigint | null;
  readonly currency: string;
  readonly description: string;
  readonly category: string;
  readonly fromId: string | null;
  readonly toId: string | null;
}

/** The entry somebody else is adding, or just added, that looks like mine. */
export function useLiveMatch(mine: Mine | null): LiveEntry | null {
  const entries = useLiveEntries();
  // Said to be saved for a minute, and still worth knowing after that.
  const [saved, setSaved] = useState<readonly LiveEntry[]>([]);
  const news = entries.filter(
    (entry) =>
      entry.state === "saved" &&
      entry.details !== null &&
      !saved.some(({ id }) => id === entry.id),
  );
  if (news.length > 0) setSaved([...saved, ...news]);
  if (mine === null) return null;

  const known = new Set(saved.map(({ id }) => id));
  const others = [
    // First, so that what is in the group already is what gets mentioned.
    ...saved,
    ...entries.filter(({ id, state }) => state === "adding" && !known.has(id)),
  ].filter(({ details }) => details?.type === mine.type);

  if (mine.type === "settle") {
    // One debt between the same two people is the same debt, whatever part of
    // it either of them typed.
    return (
      others.find(
        ({ details }) =>
          mine.fromId !== null &&
          mine.toId !== null &&
          details!.currency === mine.currency &&
          details!.payers[0]?.id === mine.fromId &&
          details!.to?.id === mine.toId,
      ) ?? null
    );
  }
  const found =
    mine.amountMinor === null
      ? null
      : findDuplicate({
          amountMinor: mine.amountMinor,
          currency: mine.currency,
          description: mine.description,
          category: mine.category,
          recent: others.map(({ id, details, who }) => ({
            id,
            description: details!.description,
            amountMinor: details!.amount ?? "0",
            currency: details!.currency,
            amountFormatted: "",
            payerName: who.name,
            category: details!.category,
            hoursAgo: 0,
          })),
        });
  return others.find(({ id }) => id === found?.id) ?? null;
}

export function MatchNote({
  groupId,
  match,
}: {
  groupId: string;
  match: LiveEntry | null;
}) {
  const t = useTranslations("addEntry");
  const summary = useSummary();
  if (!match) return null;
  const saved = match.state === "saved";
  return (
    <Note
      who={match.who}
      saved={saved}
      title={t(saved ? "live.added" : "live.adding", { name: match.who.name })}
      detail={summary(match.details)}
    >
      {saved && match.entityId && (
        <Link
          href={`/groups/${groupId}/${match.entity === "settlement" ? "settlements" : "expenses"}/${match.entityId}`}
          className="flex min-h-11 shrink-0 items-center px-2 text-sm font-medium text-primary-ink underline-offset-2 hover:underline"
        >
          {t("duplicate.view")}
        </Link>
      )}
    </Note>
  );
}

/**
 * Somebody else has the entry in this form open too, or had it and saved.
 *
 * Only a save this form saw being written counts: one from before it opened
 * is what it opened on.
 */
export function EditingNote({
  entity,
  entityId,
}: {
  entity: "expense" | "settlement";
  entityId: string;
}) {
  const t = useTranslations("addEntry.live");
  const about = useLiveEntries().filter(
    (entry) => entry.entity === entity && entry.entityId === entityId,
  );
  const [seen, setSeen] = useState<readonly string[]>([]);
  const [changedBy, setChangedBy] = useState<LivePerson | null>(null);

  const editing = about.filter((entry) => entry.state === "editing");
  const unseen = editing.filter(({ id }) => !seen.includes(id));
  if (unseen.length > 0) setSeen([...seen, ...unseen.map(({ id }) => id)]);
  const change = about.find(
    ({ id, state }) => state === "saved" && seen.includes(id),
  );
  if (change && change.who.id !== changedBy?.id) setChangedBy(change.who);

  const who = changedBy ?? editing[0]?.who;
  if (!who) return null;
  return (
    <Note
      who={who}
      saved={changedBy !== null}
      title={t(changedBy ? "edited" : "editing", { name: who.name })}
      detail={t(changedBy ? "editedHint" : "editingHint", { name: who.name })}
      wrap
    />
  );
}

function Note({
  who,
  saved,
  title,
  detail,
  wrap = false,
  children,
}: {
  who: LivePerson;
  saved: boolean;
  title: string;
  detail: string;
  /** A sentence is read to its end; an entry is recognised by its start. */
  wrap?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="flex min-h-11 live-arrive items-center gap-3 px-1">
      <span className="flex live-lean">
        <LiveFace
          who={who}
          doing={saved ? "saved" : "writing"}
          beat={detail}
          className="size-[30px]"
        />
      </span>
      {/* The title is what is announced: read out for every word the other
          person types, the rest would talk over the form. */}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-center gap-2 text-sm font-medium">
          <span role="status" className="min-w-0 truncate">
            {title}
          </span>
          {!saved && <LiveDots />}
        </span>
        <span
          key={detail}
          className={
            wrap
              ? "text-xs text-pretty text-muted-foreground"
              : "motion-swap truncate text-xs text-muted-foreground tabular-nums"
          }
        >
          {detail}
        </span>
      </span>
      {children}
    </div>
  );
}
