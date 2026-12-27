"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { BusyLabel } from "@/components/ui/busy-label";
import { toast } from "sonner";
import { RowCard } from "@/components/entries/row-card";
import { Button } from "@/components/ui/button";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { toastUndoable } from "@/components/ui/sonner";
import {
  askToLinkSeatAction,
  withdrawSeatLinkRequestAction,
} from "@/modules/groups/actions";
import { cn } from "@/lib/utils";
import { KnownFace, useKnownPeople } from "./known-people";
import type { PersonView } from "./people-card";

/**
 * "Link to an account" on a guest seat's open row: board D2.
 *
 * Offered to the owner only — `PersonPanel` mounts it inside the access
 * block, which is `manageInvitations` — because a request is a way into the
 * group and who is let in is the owner's alone (§9 of the brief).
 *
 * The owner chooses whose account to ask from the same "From your groups"
 * list as C1, which already holds only account holders they share an open
 * group with now and leaves out anybody already in this group or already
 * asked. Nothing is guessed from the seat's name or address, and nothing is
 * linked here: the asked account answers from its own inbox (D3), where it
 * sees the group and who asked, and the balance only once it accepts (§8,
 * answer 7 — so the line under the button says that, not the board's "they
 * see this balance").
 *
 * Choosing is two steps, a radio then the button, where C1's row is one
 * press: this seat already has a history, and the button names who it is
 * about to ask. Undo on the toast withdraws the request, and only it — the
 * guest's link is untouched either way.
 */
export function AskToLink({
  groupId,
  groupName,
  person,
}: {
  groupId: string;
  groupName: string;
  person: PersonView;
}) {
  const t = useTranslations("membersPage");
  const tCommon = useTranslations("common");
  const tKnown = useTranslations("knownPeople");
  const router = useRouter();
  const labelId = useId();
  // A guest is somebody to add, not somebody to ask: there is no account.
  const people = useKnownPeople(groupId, !person.awaitingAnswer).filter(
    (candidate) => !candidate.guest,
  );
  const [picked, setPicked] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const chosen = people.find((candidate) => candidate.handle === picked);

  const withdraw = async () => {
    const result = await withdrawSeatLinkRequestAction(groupId, person.id);
    router.refresh();
    return result;
  };

  const ask = async () => {
    if (!chosen) return;
    setPending(true);
    try {
      const result = await askToLinkSeatAction(
        groupId,
        person.id,
        chosen.handle,
      );
      if (!result.ok || !result.data) {
        toast.error(result.error ?? t("linkFailed"));
        return;
      }
      setPicked(null);
      router.refresh();
      toastUndoable(
        t("linkAsked", { name: result.data.askedName }),
        {
          label: tCommon("undo"),
          onUndo: async () => {
            const undone = await withdraw();
            if (!undone.ok) toast.error(undone.error ?? t("linkFailed"));
          },
        },
        { id: `link-${person.id}` },
      );
    } finally {
      setPending(false);
    }
  };

  const onWithdraw = async () => {
    setPending(true);
    try {
      const result = await withdraw();
      if (!result.ok) {
        toast.error(result.error ?? t("linkFailed"));
        return;
      }
      // The request has left the screen, and asking again is the picker.
      toast.success(t("linkWithdrawn"));
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <span className="px-1.5 text-2xs font-semibold tracking-[0.08em] text-muted-foreground uppercase">
        {t("linkToAccount")}
      </span>
      <RowCard>
        {person.awaitingAnswer ? (
          <div className="flex flex-col gap-3 px-4 py-3.5">
            <p className="text-pretty text-muted-foreground">
              {t("linkPending", { name: person.name })}
            </p>
            <Button
              variant="outline"
              className="h-[38px] self-start px-3"
              disabled={pending}
              onClick={() => void onWithdraw()}
            >
              <BusyLabel busy={pending}>{t("linkWithdraw")}</BusyLabel>
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-3 px-4 py-3.5">
            <p className="text-pretty text-muted-foreground">
              {t("linkBlurb", { name: person.name })}
            </p>
            {people.length === 0 ? (
              <p className="text-xs text-muted-foreground">{t("linkNobody")}</p>
            ) : (
              <>
                <span id={labelId} className="text-xs font-medium">
                  {t("linkWho")}
                </span>
                <RadioGroup
                  aria-labelledby={labelId}
                  value={picked ?? ""}
                  onValueChange={setPicked}
                  disabled={pending}
                  className="flex max-h-72 flex-col gap-0 overflow-y-auto rounded-xl border border-border bg-card"
                >
                  {people.map((candidate) => {
                    const id = `${labelId}-${candidate.handle}`;
                    return (
                      <label
                        key={candidate.handle}
                        htmlFor={id}
                        className={cn(
                          "flex min-h-14 cursor-pointer items-center gap-3 border-b px-3 py-2 last:border-b-0 hover:bg-wash-1",
                          picked === candidate.handle &&
                            "bg-[color-mix(in_oklch,var(--primary)_10%,transparent)]",
                        )}
                      >
                        <RadioGroupItem
                          id={id}
                          value={candidate.handle}
                          className="size-5"
                        />
                        <KnownFace person={candidate} />
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate text-sm font-medium">
                            {candidate.name}
                          </span>
                          <span className="truncate text-xs text-muted-foreground">
                            {tKnown("inGroups", {
                              groups: candidate.groups.join(", "),
                            })}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </RadioGroup>
                <Button
                  className="h-11 font-semibold"
                  disabled={pending || !chosen}
                  onClick={() => void ask()}
                >
                  <BusyLabel busy={pending}>
                    {chosen
                      ? t("linkAsk", { name: chosen.name })
                      : t("linkAsk", { name: person.name })}
                  </BusyLabel>
                </Button>
                <p className="text-xs text-pretty text-muted-foreground">
                  {t("linkAskNote", { group: groupName })}
                </p>
              </>
            )}
          </div>
        )}
      </RowCard>
    </div>
  );
}
