"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { undoMergeAction } from "@/modules/groups/merge-actions";

/**
 * Undo on a merge's activity line (F5, F6 of board F): the same Undo F4's
 * toast carries, there for the thirty days the toast is not.
 *
 * The feed mounts it only for the two who agreed to the merge, so nobody else
 * ever sees the button. It says nothing when it works, as Restore beside it
 * does: the line changes under the finger to say so, and a new line above
 * says the merge was undone. A refusal is said in a toast, in the server's
 * words, because nothing on the line can say it — F5: "Dinner was changed on
 * 3 March, so this can't be put back as it was".
 *
 * The words come from the server, which renders the feed.
 */
export function UndoMerge({
  groupId,
  mergeId,
  words,
}: {
  groupId: string;
  mergeId: string;
  words: { undo: string; undone: string; failed: string };
}) {
  const router = useRouter();
  const [state, setState] = useState<"idle" | "pending" | "done">("idle");
  const done = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (state === "done") done.current?.focus();
  }, [state]);

  if (state === "done") {
    return (
      <span
        ref={done}
        tabIndex={-1}
        className="shrink-0 self-center text-xs text-muted-foreground outline-none"
      >
        {words.undone}
      </span>
    );
  }

  const onUndo = async () => {
    if (state === "pending") return;
    setState("pending");
    const result = await undoMergeAction(groupId, mergeId);
    if (!result.ok) {
      setState("idle");
      toast.error(result.error ?? words.failed);
      router.refresh();
      return;
    }
    setState("done");
    router.refresh();
  };

  const pending = state === "pending";
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      // Not `disabled`: a disabled button drops the focus it holds.
      aria-disabled={pending || undefined}
      onClick={() => void onUndo()}
      className="shrink-0 self-center aria-disabled:opacity-50"
    >
      {pending ? (
        <Loader2 aria-hidden="true" className="animate-spin" />
      ) : (
        <RotateCcw aria-hidden="true" />
      )}
      {words.undo}
    </Button>
  );
}
