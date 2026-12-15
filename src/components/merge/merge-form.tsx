"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { toastUndoable } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";
import type { ActionResult } from "@/lib/actions";
import type { MergeOutcome } from "@/modules/groups/merge";
import {
  acceptMergeAction,
  confirmMergeAction,
  declineMergeAction,
  startMergeAsOwnerAction,
  startMergeFromDeviceAction,
  undoDeclineMergeAction,
  undoMergeAction,
} from "@/modules/groups/merge-actions";

/**
 * What one press does, and where it was pressed: F2's page or an F3 card.
 *
 *  - `device`: "This is also me" — the guest place is the one this browser's
 *    cookie holds, read on the server, so nothing names it here.
 *  - `owner`: an owner's "Merge with…", the two places they picked.
 *  - `confirm`: an owner's answer to a merge with a conflict.
 *  - `accept`: the account holder's answer to a merge an owner started.
 */
export type MergeMode =
  | { readonly kind: "device"; readonly groupId: string }
  | {
      readonly kind: "owner";
      readonly groupId: string;
      readonly placeId: string;
      readonly otherId: string;
    }
  | {
      readonly kind: "confirm" | "accept";
      readonly groupId: string;
      readonly mergeId: string;
    };

/** Every word the form says, in the reader's language, from the server. */
export interface MergeFormWords {
  /** The press: "Merge them", "Ask Ada to confirm", "Accept"… */
  readonly primary: string;
  /** "Cancel" on the page, "Keep both" on a card. */
  readonly secondary: string;
  /** The line under the buttons, when the press only asks. */
  readonly note?: string;
  /** F4's toast: "Benji merged into Ben". */
  readonly done: string;
  /** Said once the press has asked somebody, and nothing moved yet. */
  readonly asked?: string;
  /** Keep both's toast: "Benji and Ben stay two places". */
  readonly keptBoth?: string;
  readonly undo: string;
  readonly failed: string;
}

function press(
  mode: MergeMode,
  keptName: string | undefined,
): Promise<ActionResult<MergeOutcome>> {
  switch (mode.kind) {
    case "device":
      return startMergeFromDeviceAction(mode.groupId, keptName);
    case "owner":
      return startMergeAsOwnerAction(
        mode.groupId,
        mode.placeId,
        mode.otherId,
        keptName,
      );
    case "confirm":
      return confirmMergeAction(mode.groupId, mode.mergeId);
    case "accept":
      return acceptMergeAction(mode.groupId, mode.mergeId, keptName);
  }
}

/**
 * The two buttons under a merge's preview, and the form the preview sits in.
 *
 * The preview itself is drawn on the server and handed in as `children`;
 * the one choice inside it, the name that stays, is a field of this form.
 *
 * A finished merge goes to the group's People page, where there is one place
 * now, with a toast carrying Undo (F4): the folded place has left the screen,
 * so nothing on it can be pressed again. Undo stays on the activity line for
 * thirty days, for the two who agreed. A press that only asks says who was
 * asked and goes there too. Keep both takes the card away with an Undo of its
 * own, since the question has left the screen as well.
 *
 * `secondaryHref` makes the second button a way back (Cancel on the page);
 * without it, the second button is Keep both.
 */
export function MergeForm({
  mode,
  words,
  secondaryHref,
  children,
  className,
}: {
  mode: MergeMode;
  words: MergeFormWords;
  secondaryHref?: string;
  children: ReactNode;
  className?: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<"primary" | "secondary" | null>(null);
  const members = `/groups/${mode.groupId}/members`;

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const field = new FormData(event.currentTarget).get("keptName");
    const keptName = typeof field === "string" && field ? field : undefined;
    setBusy("primary");
    try {
      const result = await press(mode, keptName);
      if (!result.ok || !result.data) {
        toast.error(result.error ?? words.failed);
        router.refresh();
        return;
      }
      const outcome = result.data;
      if (outcome.status === "done") {
        toastUndoable(words.done, {
          label: words.undo,
          onUndo: async () => {
            const undone = await undoMergeAction(mode.groupId, outcome.mergeId);
            if (!undone.ok) toast.error(undone.error ?? words.failed);
            router.refresh();
          },
        });
      } else if (words.asked) {
        toast.success(words.asked);
      }
      router.push(members);
    } finally {
      setBusy(null);
    }
  };

  const onKeepBoth = async () => {
    if (busy || mode.kind === "device" || mode.kind === "owner") return;
    const mergeId = mode.mergeId;
    setBusy("secondary");
    try {
      const result = await declineMergeAction(mode.groupId, mergeId);
      router.refresh();
      if (!result.ok) {
        toast.error(result.error ?? words.failed);
        return;
      }
      toastUndoable(words.keptBoth ?? words.secondary, {
        label: words.undo,
        onUndo: async () => {
          const undone = await undoDeclineMergeAction(mergeId);
          if (!undone.ok) toast.error(undone.error ?? words.failed);
          router.refresh();
        },
      });
    } finally {
      setBusy(null);
    }
  };

  return (
    <form
      onSubmit={(event) => void onSubmit(event)}
      className={cn("flex flex-col gap-4", className)}
    >
      {children}
      <div className="flex flex-col gap-2">
        <div className="grid grid-cols-[1fr_auto] gap-2">
          <Button
            type="submit"
            className="h-11 font-semibold"
            disabled={busy !== null}
          >
            {busy === "primary" && (
              <Loader2 aria-hidden="true" className="animate-spin" />
            )}
            {words.primary}
          </Button>
          {secondaryHref ? (
            <Button asChild variant="outline" className="h-11 font-semibold">
              <Link href={secondaryHref}>{words.secondary}</Link>
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              className="h-11 font-semibold"
              disabled={busy !== null}
              onClick={() => void onKeepBoth()}
            >
              {busy === "secondary" && (
                <Loader2 aria-hidden="true" className="animate-spin" />
              )}
              {words.secondary}
            </Button>
          )}
        </div>
        {words.note && (
          <p className="text-xs text-pretty text-muted-foreground">
            {words.note}
          </p>
        )}
      </div>
    </form>
  );
}
