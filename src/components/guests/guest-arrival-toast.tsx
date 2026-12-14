"use client";

import { useEffect } from "react";
import { toast } from "sonner";

/**
 * Board A2: a second guest link opened on a device that already holds one.
 *
 * The new group is added beside the others without a question (§8 of
 * `docs/design/people-across-groups.md`), and this is how the reader learns
 * that nothing was replaced — the groups already here are named, so somebody
 * who remembers the old behaviour does not go looking for what they lost.
 *
 * Said once, when the arrival screen mounts. The screen re-renders after
 * every step of its flow, and the toast's id is the group's, so those renders
 * replace it rather than stack copies of it.
 */
export function GuestArrivalToast({
  groupId,
  message,
  description,
}: {
  groupId: string;
  message: string;
  description: string;
}) {
  useEffect(() => {
    toast.success(message, { id: `guest-arrived-${groupId}`, description });
    // Once per arrival: the strings do not change while the screen is up.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupId]);

  return null;
}
