"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { ChevronRight, UsersRound } from "lucide-react";
import { PUSH } from "@/components/motion/transitions";
import { PersonFigures } from "./person-figures";
import { personPath, type PersonTotalView } from "./person-view";
import { useGroupNames } from "./use-group-names";

/**
 * From a person inside one group to the same person in all of them, shown only
 * where there is another group to add. Drawn as `EntriesWithRow`, which it
 * stands above: both hand the reader on to a longer answer.
 */
export function InAllGroupsRow({
  handle,
  otherGroups,
  totals,
}: {
  handle: string;
  /** The open groups the two share besides this one. */
  otherGroups: readonly string[];
  totals: readonly PersonTotalView[];
}) {
  const t = useTranslations("people.member");
  const groupNames = useGroupNames();

  return (
    <Link
      href={personPath(handle)}
      transitionTypes={PUSH}
      className="flex min-h-12 items-center gap-2.5 rounded-xl bg-card px-4 py-2.5 ring-1 ring-border transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none"
    >
      <UsersRound
        aria-hidden="true"
        className="size-[17px] shrink-0 text-primary-ink"
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-xs font-medium">{t("title")}</span>{" "}
        <span className="text-xs text-pretty text-muted-foreground">
          {t("alsoIn", { groups: groupNames(otherGroups) })}
        </span>
      </span>{" "}
      {totals.length > 0 ? (
        <PersonFigures totals={totals} exact className="max-w-[60%]" />
      ) : (
        <span className="shrink-0 text-xs text-neutral-balance-ink">
          {t("nothing")}
        </span>
      )}
      <ChevronRight
        aria-hidden="true"
        className="size-4 shrink-0 text-muted-foreground"
      />
    </Link>
  );
}
