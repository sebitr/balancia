"use client";

import * as React from "react";

/**
 * Where a surface puts the focus as it opens. Given the surface, it answers
 * with an element inside it, the surface itself, or `null` for the usual place.
 */
export type OpenOn = (surface: HTMLElement) => HTMLElement | null;

/**
 * Opens a surface on its first control, whatever opened it.
 *
 * Left alone, Base UI does this for a mouse and a keyboard and not for a
 * finger: a surface opened by touch takes the focus itself, so that no
 * keyboard comes up uninvited. Here that is decided per surface instead. The
 * ones that lead with a list say `openOnContent`; the ones that are left are
 * a name to type or an amount to correct, where the field is what the reader
 * came for and a second tap to reach it is one too many.
 *
 * What is already in a field is selected, so that typing replaces it. Links
 * are passed over: a surface that starts with one was not opened to leave.
 *
 * The focus is moved here rather than handed back as an element, which Base UI
 * would focus a frame later and scroll to. A sheet is still below the screen
 * then, and scrolling to a field in it moves the page. `false` tells it that
 * there is nothing left to do.
 */
export function useOpeningFocus(openOn?: OpenOn) {
  const surfaceRef = React.useRef<HTMLDivElement>(null);

  const initialFocus = () => {
    const element = surfaceRef.current;
    if (!element) return true;
    // Something in it asked for the focus as it mounted, and has it.
    if (element.contains(element.ownerDocument.activeElement)) return false;

    const asked = openOn?.(element);
    if (asked) {
      asked.focus({ preventScroll: true });
      return false;
    }
    // The first that will take it: one that is not drawn refuses.
    for (const control of element.querySelectorAll<HTMLElement>("*")) {
      if (!isControl(control)) continue;
      control.focus({ preventScroll: true });
      if (control.ownerDocument.activeElement !== control) continue;
      if (control instanceof HTMLInputElement) control.select();
      return false;
    }
    element.focus({ preventScroll: true });
    return false;
  };

  return { surfaceRef, initialFocus };
}

function isControl(element: HTMLElement): boolean {
  return (
    element.tabIndex >= 0 &&
    element.tagName !== "A" &&
    !element.matches(":disabled, [hidden], input[type=hidden]") &&
    // The guards Base UI puts at either end to keep Tab inside.
    !element.hasAttribute("data-base-ui-focus-guard")
  );
}

/**
 * Opens a surface on its content rather than inside its first field.
 *
 * For a sheet that leads with a search field, opening on it means the keyboard
 * arrives on top of the very list the sheet was opened to show, and the tap
 * the sheet was built around costs a dismissal first. Searching is how you
 * find one row among many; it is not how you pick from six.
 *
 * Focus is moved rather than merely withheld. Left on whatever opened the
 * sheet, it would be outside an open dialog, which then cannot be tabbed
 * through. Base UI gives the surface `tabIndex={-1}` for exactly this.
 *
 * Pass as `openOn`.
 */
export const openOnContent: OpenOn = (surface) => surface;

/**
 * Opens a question on the answer that changes nothing, so that Enter pressed a
 * moment too soon does not delete anything. The one marked with the slot
 * `AlertDialogCancel` carries.
 */
export const openOnCancel: OpenOn = (surface) =>
  surface.querySelector<HTMLElement>("[data-slot=alert-dialog-cancel]");
