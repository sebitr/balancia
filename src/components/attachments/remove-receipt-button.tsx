"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Loader2, Trash2 } from "lucide-react";
import { BusyLabel } from "@/components/ui/busy-label";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { removeReceiptAction } from "@/modules/attachments/actions";

/**
 * Taking a file off the entry it is attached to.
 *
 * It asks first, and names the file, because the bin beside a row cannot say
 * which row it belongs to once the dialog is up. And there is no Undo after it,
 * on purpose: the doctrine gives something that has left the screen an Undo
 * only where Undo can *do* the reverse, and the server removes the stored
 * object with the row — a photograph of a receipt a person has just deleted is
 * owed to them gone, not parked for a week. So the dialog says it cannot be
 * put back, and the toast that follows is a plain confirmation.
 */
export function RemoveReceiptButton({
  groupId,
  expenseId,
  attachmentId,
  name,
}: {
  groupId: string;
  expenseId: string;
  attachmentId: string;
  /** What the confirmation names. */
  name: string;
}) {
  const router = useRouter();
  const t = useTranslations("transactionDetail.removeFile");
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);

  const onConfirm = async () => {
    setPending(true);
    try {
      const result = await removeReceiptAction(
        groupId,
        expenseId,
        attachmentId,
      );
      if (!result.ok) {
        // Stays open on a refusal, so it can be tried again or cancelled.
        toast.error(result.error ?? t("failed"));
        return;
      }
      // Closed before the toast, so the toaster is not under a modal's
      // `pointer-events: none` — see `DeleteEntryButton`.
      setOpen(false);
      toast.success(t("removed"));
      // The server revalidated the screen; this brings the row's absence in
      // without leaving the reader's scroll position.
      router.refresh();
    } finally {
      setPending(false);
    }
  };

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger
        render={
          <button
            type="button"
            disabled={pending}
            aria-label={t("trigger", { name })}
            className="grid w-12 shrink-0 place-items-center pr-1.5 text-muted-foreground transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset active:bg-accent disabled:opacity-50"
          />
        }
      >
        {pending ? (
          <Loader2 aria-hidden="true" className="size-[18px] animate-spin" />
        ) : (
          <Trash2 aria-hidden="true" className="size-[18px]" />
        )}
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("title")}</AlertDialogTitle>
          <AlertDialogDescription>{t("body", { name })}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{t("keep")}</AlertDialogCancel>
          <AlertDialogAction
            onClick={(event) => {
              event.preventDefault();
              void onConfirm();
            }}
            disabled={pending}
          >
            <BusyLabel busy={pending}>{t("confirm")}</BusyLabel>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
