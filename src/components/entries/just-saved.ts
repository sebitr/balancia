"use client";

import { useEffect, useSyncExternalStore } from "react";

/**
 * The entry that was just saved, until a list has shown it.
 *
 * The form that saves an entry and the list it lands in never meet: the form is
 * a drawer of its own that closes, and the list hears about the entry from the
 * server. So the id waits here, between the two, and the list draws a line
 * beside the row when it has one (`[data-saved]` in `globals.css`).
 *
 * In memory and one at a time. It is about the last thing somebody did, a
 * moment ago, on this screen: nothing worth storing, and nothing a reload or
 * another tab should bring back.
 */

/** Long enough for the line to be drawn, read and faded: see `[data-saved]`. */
const SHOWN_FOR = 1800;
/** Past this it is no longer news, whether a list was opened or not. */
const WAITS_FOR = 60_000;

let saved: string | null = null;
let expiry: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function set(next: string | null): void {
  clearTimeout(expiry);
  saved = next;
  if (next !== null) expiry = setTimeout(() => set(null), WAITS_FOR);
  for (const listener of listeners) listener();
}

/** Say which entry was saved: new, changed, or put back by an Undo. */
export function markSaved(id: string): void {
  set(id);
}

/** Forget it, if it is still the one: a newer save is not this one's to end. */
function forget(id: string): void {
  if (saved === id) set(null);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * The saved entry, when it is one of the rows on screen, and null when it is
 * not. Shown once: the mark is spent a moment after a list first has the row.
 */
export function useJustSaved(
  rows: readonly { readonly id: string }[],
): string | null {
  const id = useSyncExternalStore(
    subscribe,
    () => saved,
    () => null,
  );
  const shown = id !== null && rows.some((row) => row.id === id) ? id : null;

  useEffect(() => {
    if (shown === null) return;
    const timer = setTimeout(() => forget(shown), SHOWN_FOR);
    return () => clearTimeout(timer);
  }, [shown]);

  return shown;
}
