"use client";

import * as React from "react";

/**
 * Something to do once a surface has gone and has let go of the focus: open
 * the next one, or put the caret in a field on the page.
 *
 * Give `finalFocus` to the surface, and the action to `afterClosing` as it is
 * told to close. With no action the focus goes back where it came from, as
 * usual; with one, that is the action's to decide.
 *
 * It runs a moment after Base UI asks where the focus should go, and not then.
 * Base UI asks while React is taking the surface out of the document, and
 * React hears no event until that is done: a click made on a button there is
 * lost without a word.
 */
export function useAfterClosing() {
  const next = React.useRef<(() => void) | null>(null);

  const afterClosing = React.useCallback((action?: () => void) => {
    next.current = action ?? null;
  }, []);

  const finalFocus = React.useCallback(() => {
    const action = next.current;
    if (!action) return true;
    next.current = null;
    queueMicrotask(action);
    return false;
  }, []);

  return { afterClosing, finalFocus };
}
