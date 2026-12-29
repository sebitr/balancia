"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Plus } from "lucide-react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";
import { listKnownPeopleAction } from "@/modules/groups/actions";
import type { KnownPerson } from "@/modules/groups/known-people";
import { LABEL } from "@/components/ui/section-heading";

/**
 * "From your groups": the people a reader may pick instead of typing a name,
 * under the add-person field on the People screen, in an entry's split and on
 * the new-group sheet (boards C1, C6).
 *
 * What arrives here is already the whole rule — people the reader shares an
 * open group with today — and carries no account id: a `handle` the
 * server resolves, a name the reader already uses for them, a hue and the
 * names of the groups that are the reason they are offered. This file only
 * narrows the list as the reader types.
 */

export type { KnownPerson };

/** Case- and accent-blind, so "zoe" finds Zoé. */
function fold(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase()
    .trim();
}

/**
 * The people whose name contains what has been typed; everybody while nothing
 * has. Names only — never the group names beside them, which would offer
 * somebody for a word that is not what they are called.
 */
export function matchKnownPeople<Person extends { readonly name: string }>(
  people: readonly Person[],
  query: string,
): Person[] {
  const needle = fold(query);
  if (needle === "") return [...people];
  return people.filter((person) => fold(person.name).includes(needle));
}

/**
 * Who may be picked, asked once when a surface first needs it.
 *
 * Lazy because most openings of these surfaces type a new name, and a query
 * across every group the reader is in is not worth running for a field
 * nobody looks under. `groupId` null asks for a group not made yet.
 */
export function useKnownPeople(
  groupId: string | null,
  enabled: boolean,
): readonly KnownPerson[] {
  const [people, setPeople] = useState<readonly KnownPerson[]>([]);
  // A ref rather than state: asking is not something to re-render over, and
  // an effect that set state to remember it would run again and cancel itself.
  const asked = useRef(false);

  useEffect(() => {
    if (!enabled || asked.current) return;
    asked.current = true;
    // Offline, or refused: the field still takes a typed name, which is all
    // it did before anybody could be offered.
    listKnownPeopleAction(groupId)
      .then((result) => {
        if (result.ok && result.data) setPeople(result.data.people);
      })
      .catch(() => {
        asked.current = false;
      });
  }, [enabled, groupId]);

  return people;
}

/** Why somebody is offered, and that they are a guest when they are one. */
export function useKnownFrom(): (
  person: Pick<KnownPerson, "guest" | "groups">,
) => string {
  const t = useTranslations("knownPeople");
  return ({ guest, groups }) =>
    t(guest ? "guestInGroups" : "inGroups", { groups: groups.join(", ") });
}

/** One face, in the hue the server worked out from the account. */
export function KnownFace({
  person,
  className,
}: {
  person: Pick<KnownPerson, "name" | "hue">;
  className?: string;
}) {
  return (
    <Avatar className={cn("size-8", className)}>
      <AvatarFallback
        hue={person.hue}
        className="bg-accent text-xs font-semibold text-accent-foreground"
      >
        {[...person.name][0]?.toUpperCase() ?? "?"}
      </AvatarFallback>
    </Avatar>
  );
}

/**
 * The list itself: a label, one row per person, and — once something has been
 * typed — the way to add it as somebody new instead.
 *
 * A row is a button, and pressing it is the whole gesture: the seat is made
 * at once, so there is no second confirmation to look for.
 */
export function KnownPeopleList({
  people,
  query,
  onPick,
  onAddNew,
  disabled = false,
  showHint = false,
  className,
}: {
  people: readonly KnownPerson[];
  /** What has been typed so far; names the "as someone new" row. */
  query: string;
  onPick: (person: KnownPerson) => void;
  /** Left out where adding a new name is the field's own button. */
  onAddNew?: () => void;
  disabled?: boolean;
  /** The line saying where these people come from, under the list. */
  showHint?: boolean;
  className?: string;
}) {
  const t = useTranslations("knownPeople");
  const from = useKnownFrom();
  const labelId = useId();
  const typed = query.trim();

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <span id={labelId} className={LABEL}>
        {t("fromYourGroups")}
      </span>
      {people.length > 0 && (
        <ul
          aria-labelledby={labelId}
          className="flex max-h-72 flex-col overflow-y-auto rounded-xl border border-border bg-card"
        >
          {people.map((person) => (
            <li key={person.handle} className="border-b last:border-b-0">
              <button
                type="button"
                disabled={disabled}
                onClick={() => onPick(person)}
                className="flex min-h-14 w-full items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-wash-1 focus-visible:ring-2 focus-visible:ring-ring focus-visible:-outline-offset-2 focus-visible:outline-none disabled:opacity-50"
              >
                <KnownFace person={person} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm font-medium">
                    {person.name}
                  </span>
                  <span className="truncate text-xs text-muted-foreground">
                    {from(person)}
                  </span>
                </span>
                <Plus
                  aria-hidden="true"
                  className="size-[18px] shrink-0 text-primary-ink"
                />
              </button>
            </li>
          ))}
        </ul>
      )}
      {onAddNew && typed !== "" && (
        <button
          type="button"
          disabled={disabled}
          onClick={onAddNew}
          className="flex min-h-12 w-full items-center gap-3 rounded-xl border border-dashed border-[color-mix(in_oklch,var(--primary)_45%,transparent)] px-3 py-2 text-left text-sm font-semibold text-primary-ink transition-colors hover:bg-wash-1 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50"
        >
          <span className="inline-flex size-8 shrink-0 items-center justify-center">
            <Plus aria-hidden="true" className="size-[18px]" />
          </span>
          <span className="min-w-0 flex-1 truncate">
            {t("addAsNew", { name: typed })}
          </span>
        </button>
      )}
      {showHint && <p className="text-xs text-muted-foreground">{t("hint")}</p>}
    </div>
  );
}
