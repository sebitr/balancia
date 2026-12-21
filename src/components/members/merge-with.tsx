"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Combine, Users } from "lucide-react";
import { RowCard } from "@/components/entries/row-card";
import { Button } from "@/components/ui/button";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { cn } from "@/lib/utils";
import type { PersonView } from "./people-card";

/**
 * "Merge with…" on a place that has an account: F1 of board F, the owner's
 * way in (§10 of `docs/design/people-across-groups.md`).
 *
 * The owner picks which other place in the group is also this person, and
 * "Show what moves" opens the preview (F2) — nothing is merged from here, and
 * nothing is asked yet. Every other place is listed; one that has an account
 * of its own is shown and held shut with the reason (rule 7: two accounts are
 * two people). Nothing is picked to begin with, and picking says nothing: the
 * radio that moved is the answer.
 *
 * Mounted on the row of a place with an account only, so the person the help
 * line names is always the one who will be asked.
 */
export function MergeWith({
  groupId,
  groupName,
  person,
  others,
  viewerId,
}: {
  groupId: string;
  groupName: string;
  /** The place with an account, the one kept. */
  person: PersonView;
  /** Everybody else in the group, in the screen's reading order. */
  others: readonly PersonView[];
  viewerId: string | null;
}) {
  const t = useTranslations("membersPage");
  const router = useRouter();
  const labelId = useId();
  const [picked, setPicked] = useState<string | null>(null);

  // The places that can be folded in first, then the ones held shut.
  const listed = [
    ...others.filter((other) => other.access !== "account"),
    ...others.filter((other) => other.access === "account"),
  ];

  return (
    <div className="flex flex-col gap-2 border-t border-border pt-3.5">
      <span
        id={labelId}
        className="px-1.5 text-2xs font-semibold tracking-[0.08em] text-muted-foreground uppercase"
      >
        {t("mergeWith")}
      </span>
      <p className="px-1.5 text-sm text-pretty text-muted-foreground">
        {t("mergeWithHelp", { group: groupName, name: person.name })}
      </p>
      <RowCard>
        <RadioGroup
          aria-labelledby={labelId}
          value={picked ?? ""}
          onValueChange={setPicked}
          className="flex max-h-72 flex-col gap-0 overflow-y-auto"
        >
          {listed.map((other) => {
            const id = `${labelId}-${other.id}`;
            const shut = other.access === "account";
            const reasonId = `${id}-why`;
            return (
              <label
                key={other.id}
                htmlFor={id}
                className={cn(
                  "flex min-h-14 items-center gap-3 border-b px-3 py-2 last:border-b-0",
                  shut
                    ? "cursor-not-allowed bg-muted/50"
                    : "cursor-pointer hover:bg-wash-1",
                  picked === other.id &&
                    "bg-[color-mix(in_oklch,var(--primary)_10%,transparent)]",
                )}
              >
                <RadioGroupItem
                  id={id}
                  value={other.id}
                  disabled={shut}
                  aria-describedby={shut ? reasonId : undefined}
                  className="size-5"
                />
                <span
                  aria-hidden="true"
                  className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-accent text-xs font-semibold text-accent-foreground"
                >
                  {[...other.name][0]?.toUpperCase() ?? "?"}
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span
                    className={cn(
                      "truncate text-sm font-medium",
                      shut && "text-muted-foreground",
                    )}
                  >
                    {other.name}
                    {other.id === viewerId && (
                      <span className="font-normal text-muted-foreground">
                        {" "}
                        {t("mergeYou")}
                      </span>
                    )}
                  </span>
                  {shut ? (
                    <span
                      id={reasonId}
                      className="flex items-center gap-1 text-xs"
                    >
                      <Users aria-hidden="true" className="size-3.5 shrink-0" />
                      {t("mergeAlsoAccount")}
                    </span>
                  ) : (
                    <span className="truncate text-xs text-muted-foreground">
                      {other.link?.lastUsedAt
                        ? t("metaNoAccountJoined")
                        : other.access === "link"
                          ? t("metaNoAccountInvited")
                          : t("metaNoAccount")}
                    </span>
                  )}
                </span>
              </label>
            );
          })}
        </RadioGroup>
      </RowCard>
      <Button
        className="h-11 font-semibold"
        disabled={picked === null}
        onClick={() =>
          picked &&
          router.push(
            `/groups/${groupId}/merge?place=${person.id}&with=${picked}`,
          )
        }
      >
        <Combine aria-hidden="true" />
        {t("showWhatMoves")}
      </Button>
    </div>
  );
}
