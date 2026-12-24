"use client";

import {
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { fragmentParams } from "./drawer-fragment";

/**
 * The fragment of the URL the drawer is open at, as parameters — or null while
 * it is not yet known, which is for exactly the drawer's first render.
 *
 * The first render cannot be trusted with it. Next writes a soft navigation's
 * URL from an insertion effect, as the new screen commits, so a drawer that is
 * part of that commit renders while the address bar still names the screen the
 * reader is leaving. Whether it is part of it is a race: if the loading
 * skeleton commits first the URL is already right by the time the drawer
 * renders, and if the drawer's data got there first it is not. The form seeds
 * itself once, at mount, so reading the old fragment opened a repayment link
 * on a blank expense, and the correction a render later changed nothing.
 *
 * So the drawer holds its body back until it has committed. Insertion effects
 * all run before any layout effect, so by the layout effect below the URL is
 * this drawer's own; and React renders again from a layout effect before the
 * browser paints, so nobody sees the drawer without its form.
 *
 * It is null on the server and through hydration for a reason of its own: the
 * fragment never reaches the server, and React must render the same thing on
 * both sides until the client has the page.
 *
 * After that the snapshot is read again on every render and checked again on
 * every commit, which covers a navigation that leaves the drawer mounted. The
 * listeners cover the moves the browser makes on its own.
 */
export function useFragmentParams(): URLSearchParams | null {
  const [committed, setCommitted] = useState(false);
  // The second render is the point: only the one after the commit can read the
  // URL, and a layout effect is what gets it in before the paint.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useLayoutEffect(() => setCommitted(true), []);
  const hash = useSyncExternalStore(
    subscribe,
    () => window.location.hash,
    () => null,
  );
  return useMemo(
    () => (!committed || hash === null ? null : fragmentParams(hash)),
    [committed, hash],
  );
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener("hashchange", onChange);
  window.addEventListener("popstate", onChange);
  return () => {
    window.removeEventListener("hashchange", onChange);
    window.removeEventListener("popstate", onChange);
  };
}
