"use client";

import { useTranslations } from "next-intl";
import { Ban, Clock, Link2, UserRound, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { accessStateOf, type AccessState } from "./access";
import type { PersonView } from "./people-card";

const ICON: Record<AccessState, LucideIcon> = {
  account: UserRound,
  joined: Link2,
  asked: Clock,
  unopened: Link2,
  lapsed: Link2,
  none: Ban,
};

/**
 * How somebody gets into the group, or how far they have got, in one sentence.
 *
 * The one wording of it, for the People screen at both widths and for "Merge
 * with…", so the same person never has two descriptions a tap apart. For
 * somebody with an account it is the address they sign in with, which names
 * them better than the word "account" does; a guest reader is not given
 * addresses, and gets the word.
 */
export function useAccessText(): (
  person: PersonView,
  isSelf?: boolean,
) => string {
  const t = useTranslations("membersPage.accessLine");
  return (person, isSelf = false) => {
    if (isSelf) return t(person.isOwner ? "youOwner" : "you");
    const state = accessStateOf(person);
    if (state !== "account") return t(state);
    if (person.isOwner) {
      return person.email
        ? t("ownerEmail", { email: person.email })
        : t("owner");
    }
    return person.email || t("account");
  };
}

/** The same sentence under a name, with the icon that says it at a glance. */
export function AccessLine({
  person,
  isSelf,
  className,
}: {
  person: PersonView;
  isSelf: boolean;
  className?: string;
}) {
  const text = useAccessText();
  const state = accessStateOf(person);
  const Icon = ICON[state];
  return (
    <span
      className={cn(
        "flex min-w-0 items-start gap-1.5 text-xs text-muted-foreground",
        className,
      )}
    >
      <Icon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 lg:mt-px" />
      {/* An address is cut short; a sentence about getting in never is. */}
      <span
        className={cn(
          "min-w-0",
          state === "account" && !isSelf ? "truncate" : "text-pretty",
        )}
      >
        {text(person, isSelf)}
      </span>
    </span>
  );
}
