"use client";

import { useCallback, useEffect, useRef } from "react";
import {
  shareEntry,
  type EntryShare,
  type Speech,
} from "@/lib/live/share-entry";
import { useLiveGroup } from "./live-group";

/**
 * Lets the group know what this form is about, for as long as it is open.
 *
 * `speech` is null while there is nothing to say: a form that is not about an
 * entry, or one opened and not touched where opening it means nothing.
 * `activity` is anything that changes when somebody does something in the
 * form, said or not, so that a form being worked on is not taken for one that
 * was left lying open.
 *
 * What it answers is for a save that worked. Everything else that ends a form
 * ends with it leaving the screen, and that is seen here.
 */
export function useShareEntry(
  speech: Speech | null,
  activity: string,
): EntryShare["end"] {
  const group = useLiveGroup();
  const groupId = group?.sharing ? group.groupId : null;
  const speaking = speech !== null && groupId !== null;
  const share = useRef<EntryShare | null>(null);

  useEffect(() => {
    if (!speaking || groupId === null) return;
    const mine = shareEntry(groupId);
    share.current = mine;
    return () => {
      share.current = null;
      mine.end();
    };
  }, [speaking, groupId]);

  // After the one above, so that a form that has just begun to speak is heard.
  const words = JSON.stringify(speech);
  useEffect(() => {
    const said = JSON.parse(words) as Speech | null;
    if (said) share.current?.tell(said);
  }, [words, activity, speaking, groupId]);

  return useCallback((saved) => share.current?.end(saved), []);
}
