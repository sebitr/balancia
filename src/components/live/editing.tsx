"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import type { LivePerson } from "@/modules/live/entry-shape";
import { useLiveEntries } from "./live-group";
import { LiveDots, LiveFace } from "./live-face";
import { peopleIn, useNames } from "./names";

/**
 * Who has which saved entry open to change it.
 *
 * Only that, never what they are changing: every figure on the page is the
 * saved one, and stays it until they save.
 */

type Entity = "expense" | "settlement";
const NOBODY: readonly LivePerson[] = [];

export function useEditors(): (
  entity: Entity,
  id: string,
) => readonly LivePerson[] {
  const entries = useLiveEntries();
  return useMemo(() => {
    // Almost always nobody, and asked for every row of the list.
    const editing = entries.filter((entry) => entry.state === "editing");
    return (entity, id) => {
      const found = editing.filter(
        (entry) => entry.entity === entity && entry.entityId === id,
      );
      return found.length > 0 ? peopleIn(found) : NOBODY;
    };
  }, [entries]);
}

/** "Grace is editing", where a row says who paid. */
export function RowEditors({
  editors,
  className,
}: {
  editors: readonly LivePerson[];
  className?: string;
}) {
  const t = useTranslations("group.live");
  const names = useNames();
  return (
    <span
      className={cn(
        "inline-flex max-w-full live-arrive items-center gap-1.5 font-medium text-foreground",
        className,
      )}
    >
      <span className="min-w-0 truncate">
        {t("editing", { names: names(editors), count: editors.length })}
      </span>
      {/* The narrowest phones have room for the words or for these. */}
      <LiveDots className="max-[359px]:hidden" />
    </span>
  );
}

/** The first editor's face, small, on the corner of the row's icon. */
export function EditorOnIcon({ who }: { who: LivePerson }) {
  return (
    <span className="absolute -right-1.5 -bottom-1.5 live-lean rounded-full ring-2 ring-card">
      <LiveFace
        who={who}
        doing="writing"
        className="size-6"
        // The words beside it say what; a pencil this small would only sit on them.
        badgeClassName="hidden"
      />
    </span>
  );
}

/**
 * What the line below takes from the foot of a phone's page while it is in the
 * docked bar, given back so that the last card can still be read.
 */
export function EditorsClearance({
  entity,
  id,
}: {
  entity: Entity;
  id: string;
}) {
  return useEditors()(entity, id).length > 0 ? (
    <div aria-hidden="true" className="h-12 lg:hidden" />
  ) : null;
}

/** The same on the entry's own screen, above what would open it to edit. */
export function EntryEditors({
  entity,
  id,
  className,
}: {
  entity: Entity;
  id: string;
  className?: string;
}) {
  const t = useTranslations("group.live");
  const names = useNames();
  const editors = useEditors()(entity, id);
  return (
    <div role="status" className={cn("empty:hidden", className)}>
      {editors.length > 0 && (
        <div className="flex min-h-11 live-arrive items-center gap-3">
          <LiveFace who={editors[0]!} doing="writing" className="size-[30px]" />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex items-center gap-2 text-sm font-medium">
              <span className="min-w-0 truncate">
                {t("editingThis", {
                  names: names(editors),
                  count: editors.length,
                })}
              </span>
              <LiveDots />
            </span>
            <span className="text-xs text-muted-foreground">
              {t("editingThisHint")}
            </span>
          </span>
        </div>
      )}
    </div>
  );
}
