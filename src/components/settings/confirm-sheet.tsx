"use client";

import { useState, type ReactNode } from "react";
import { AlertDialog as AlertDialogPrimitive } from "@base-ui/react/alert-dialog";
import { BusyLabel } from "@/components/ui/busy-label";
import { Button } from "@/components/ui/button";
import { openOnCancel, useOpeningFocus } from "@/components/ui/opening-focus";
import { cn } from "@/lib/utils";

/**
 * The one thing in settings that asks twice.
 *
 * Everything else here writes the moment it is touched and offers Undo, which
 * works because everything else has a way back. Signing out and deleting an
 * account do not: the first ends the session the Undo button would live in,
 * and the second removes the account that would have to be restored. So those
 * two, and only those two, stop and ask — and they ask *before* acting rather
 * than offering to reverse it afterwards.
 *
 * A sheet from the bottom rather than a box in the middle: it arrives from the
 * edge the thumb is already at, and the two answers land where the thumb rests
 * rather than at the top of a phone held one-handed. `AlertDialog` underneath,
 * not `Dialog` — it takes focus, it traps it, and Escape leaves through the
 * cancel rather than dismissing an unanswered question.
 *
 * The confirm button holds its own pending state. These are slow actions with
 * a redirect at the end, and a sheet that sits inert after a tap is a sheet
 * somebody taps again.
 *
 * Both answers are named by the caller, the way out as much as the way on.
 * It used to be one "Keep it" under every question, which answered "Sign out
 * of Balancia?" with a riddle — keep what? Each sheet now says what staying
 * keeps: "Stay signed in", "Keep my account", "Keep this passkey".
 */
export function ConfirmSheet({
  open,
  onOpenChange,
  title,
  body,
  confirmLabel,
  cancelLabel,
  onConfirm,
  destructive = false,
  confirmDisabled = false,
  holdWhileBusy = false,
  children,
}: {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  title: string;
  body: string;
  confirmLabel: string;
  /** What answering no keeps, in the reader's words — never a bare "Cancel". */
  cancelLabel: string;
  /** May be async; the sheet stays put and busy until it settles. */
  onConfirm: () => unknown;
  destructive?: boolean;
  /**
   * Holds the confirm back while the question is still being worked out — a
   * figure it names that has not arrived yet, or an answer it needs (a name)
   * that has not been given. The way out stays open.
   */
  confirmDisabled?: boolean;
  /**
   * Keeps the sheet up, with no way out, until `onConfirm` settles. For an
   * action that goes on whether or not the sheet is there to see it, where
   * "no" would otherwise look like an answer and not be one. Its caller must
   * make sure it does settle.
   */
  holdWhileBusy?: boolean;
  /** Extra content between the body and the buttons — a confirmation field. */
  children?: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const { surfaceRef, initialFocus } = useOpeningFocus(openOnCancel);

  const held = holdWhileBusy && busy;

  const confirm = async () => {
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      setBusy(false);
    }
  };

  return (
    <AlertDialogPrimitive.Root
      open={open}
      // Every way out the dialog offers comes through here, Escape included.
      onOpenChange={(next, change) => {
        if (held) return change.cancel();
        onOpenChange?.(next);
      }}
    >
      <AlertDialogPrimitive.Portal>
        <AlertDialogPrimitive.Backdrop
          data-slot="alert-dialog-overlay"
          forceRender
          className={cn(
            "fixed inset-0 z-50 motion-backdrop bg-scrim data-closed:pointer-events-none!",
          )}
        />
        <AlertDialogPrimitive.Popup
          ref={surfaceRef}
          initialFocus={initialFocus}
          className={cn(
            "fixed inset-x-0 bottom-0 z-50 mx-auto flex w-full max-w-md flex-col gap-4",
            "rounded-t-[22px] bg-card p-4.5 text-card-foreground ring-1 ring-foreground/10",
            "motion-sheet pb-[calc(1.125rem+env(safe-area-inset-bottom))] outline-none",
          )}
        >
          <div className="space-y-1.5">
            <AlertDialogPrimitive.Title className="font-heading text-base font-semibold">
              {title}
            </AlertDialogPrimitive.Title>
            <AlertDialogPrimitive.Description className="text-xs leading-relaxed text-pretty text-muted-foreground">
              {body}
            </AlertDialogPrimitive.Description>
          </div>

          {children}

          {/* The way out is listed first in the DOM, so it is what a screen
              reader reaches first and what Escape maps onto — but it is drawn
              second, under the thumb, because the answer people came to give
              is usually the other one. */}
          <div className="flex flex-col-reverse gap-2">
            <AlertDialogPrimitive.Close
              data-slot="alert-dialog-cancel"
              disabled={held}
              render={
                <Button
                  variant="outline"
                  className="h-11 rounded-[14px] text-sm"
                />
              }
            >
              {cancelLabel}
            </AlertDialogPrimitive.Close>
            <Button
              variant={destructive ? "destructive" : "default"}
              disabled={busy || confirmDisabled}
              onClick={() => void confirm()}
              className="h-11 rounded-[14px] text-sm font-semibold"
            >
              <BusyLabel busy={busy}>{confirmLabel}</BusyLabel>
            </Button>
          </div>
        </AlertDialogPrimitive.Popup>
      </AlertDialogPrimitive.Portal>
    </AlertDialogPrimitive.Root>
  );
}
