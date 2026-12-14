"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { toastUndoable } from "@/components/ui/sonner";
import { KnownFace } from "@/components/members/known-people";
import { useDateFormatter } from "@/i18n/format-context";
import {
  acceptSeatRequestAction,
  declineSeatRequestAction,
  undoDeclineSeatRequestAction,
} from "@/modules/join/actions";
import { Age } from "./inbox-rows";

/** One request, as the inbox draws it. No account id: see `SeatRequest`. */
export interface SeatRequestView {
  readonly id: string;
  readonly groupName: string;
  readonly seatName: string;
  /** A guest seat already in the group, asked about by its owner (D3). */
  readonly existingSeat: boolean;
  /**
   * The seat is in a copy made from an earlier version of a group the reader
   * is in (frame S5): the original's name, and the day, `YYYY-MM-DD`.
   */
  readonly copyOf?: { readonly name: string; readonly asOf: string } | null;
  /** Who sent it, already in words: "Someone" when that account is gone. */
  readonly inviter: string;
  readonly inviterHue: number;
  readonly createdAt: string;
}

/**
 * "Waiting for your answer": requests sent by picking the reader from a group
 * they share (board C3), above the inbox's own rows.
 *
 * Each says the group, who asked and the name the seat carries — and no money
 * (§8, answer 7): a request can reach the wrong account, and the group's
 * balances are not a stranger's to read. The balance is on the group's own
 * screens, after Accept.
 *
 * A request about a guest seat that was already in the group (board D3)
 * says so — "Ada asks if you are Ben in Flat" — and is otherwise the same
 * card: no balance before Accept, though that seat may carry a history. Its
 * figures are on the group's screens once it is the reader's.
 *
 * A request into a copy made from an earlier version of a group the reader
 * is in (frame S5) says that instead — "Ada made a copy of Ski trip as on 3
 * March. Take your place as Ben?" — because the copy has the original's name
 * with a date after it, and "asks if you are Ben" would read as a stranger's
 * question about a group the reader already knows.
 *
 * Accept goes Home, where the group now is (C4). Not me takes the card away
 * and says who will be told, with Undo, since nothing is left on screen to
 * press again (C5).
 */
export function SeatRequests({
  requests,
  now,
}: {
  requests: readonly SeatRequestView[];
  now: string;
}) {
  const t = useTranslations("notificationsPage");
  const tCommon = useTranslations("common");
  const dates = useDateFormatter();
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);

  if (requests.length === 0) return null;

  const accept = async (request: SeatRequestView) => {
    setBusy(request.id);
    try {
      const result = await acceptSeatRequestAction(request.id);
      if (!result.ok || !result.data) {
        toast.error(result.error ?? t("requestFailed"));
        router.refresh();
        return;
      }
      toast.success(t("accepted", { group: result.data.groupName }), {
        description: t("acceptedEntries", { count: result.data.entryCount }),
      });
      router.push("/dashboard");
    } finally {
      setBusy(null);
    }
  };

  const decline = async (request: SeatRequestView) => {
    setBusy(request.id);
    try {
      const result = await declineSeatRequestAction(request.id);
      router.refresh();
      if (!result.ok) {
        toast.error(result.error ?? t("requestFailed"));
        return;
      }
      toastUndoable(
        t("declined", { actor: request.inviter }),
        {
          label: tCommon("undo"),
          onUndo: async () => {
            const undone = await undoDeclineSeatRequestAction(request.id);
            if (!undone.ok) toast.error(undone.error ?? t("requestFailed"));
            router.refresh();
          },
        },
        { description: t("declinedBody", { group: request.groupName }) },
      );
    } finally {
      setBusy(null);
    }
  };

  return (
    <section
      aria-labelledby="seat-requests-heading"
      className="flex flex-col gap-2 pb-4"
    >
      <h2
        id="seat-requests-heading"
        className="text-2xs font-semibold tracking-wide text-muted-foreground uppercase"
      >
        {t("waitingForYou")}
      </h2>
      {requests.map((request) => {
        const actor = request.inviter;
        return (
          <article
            key={request.id}
            className="flex flex-col gap-3.5 rounded-2xl border border-border bg-card p-4"
          >
            <div className="flex items-start gap-3">
              <KnownFace
                person={{ name: actor, hue: request.inviterHue }}
                className="size-9"
              />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-base font-semibold">
                  {request.copyOf
                    ? t("requestCopy", {
                        actor,
                        name: request.seatName,
                        group: request.copyOf.name,
                        date: dates.plain(request.copyOf.asOf, "long"),
                      })
                    : request.existingSeat
                      ? t("requestAsksSeat", {
                          actor,
                          name: request.seatName,
                          group: request.groupName,
                        })
                      : t("requestTitle", { actor, group: request.groupName })}
                </span>
                <span className="text-xs text-muted-foreground">
                  {request.groupName} ·{" "}
                  <Age
                    value={request.createdAt}
                    now={now}
                    className="text-xs"
                  />
                </span>
              </span>
            </div>
            <div className="flex flex-col rounded-xl bg-muted px-3.5 py-3">
              <span className="font-medium">{request.groupName}</span>
              <span className="text-xs text-muted-foreground">
                {t("requestSentBy", { actor, name: request.seatName })}
              </span>
            </div>
            <p className="text-sm text-pretty text-muted-foreground">
              {t("requestBody", { group: request.groupName })}
            </p>
            <div className="grid grid-cols-2 gap-2">
              <Button
                className="h-11 font-semibold"
                disabled={busy !== null}
                onClick={() => void accept(request)}
              >
                {t("accept")}
              </Button>
              <Button
                variant="outline"
                className="h-11 font-semibold"
                disabled={busy !== null}
                onClick={() => void decline(request)}
              >
                {t("notMe")}
              </Button>
            </div>
          </article>
        );
      })}
    </section>
  );
}
