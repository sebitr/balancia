"use client";

import { useState, useSyncExternalStore, type ComponentProps } from "react";
import Link from "next/link";

/*
 * A link that is prefetched when somebody looks like following it, rather than
 * for being on the screen.
 *
 * A plain `Link` prefetches as soon as it is in view, which is right for the
 * four tabs of a group and wrong for a list of every group: each prefetch is
 * the server rendering that group's whole shell, its sidebar included, and the
 * sidebar is every group's balances. Fifteen groups in the sidebar made one
 * visit to a desktop screen fourteen readings of the whole account.
 *
 * So where there is a pointer that can hover, the prefetch waits for it — or
 * for the keyboard's focus, which is the same hint. That still leads the click
 * by long enough to be of use. A touch screen gives no such warning, so there
 * the link is prefetched in view exactly as a `Link` is. Waiting for the touch
 * was tried, and a group then took twice as long to open. What makes fetching
 * them all affordable is `app/groups/layout.tsx`, which holds what every
 * group's shell has in common, so that only the first one pays for it.
 */
const HOVER_QUERY = "(hover: hover)";

function subscribe(onChange: () => void): () => void {
  const media = window.matchMedia(HOVER_QUERY);
  media.addEventListener?.("change", onChange);
  return () => media.removeEventListener?.("change", onChange);
}

const canHover = () => window.matchMedia(HOVER_QUERY).matches;

/** Until the browser has said, nothing is asked for that may not be wanted. */
const assumeHover = () => true;

export function IntentLink({
  onMouseEnter,
  onFocus,
  ...props
}: Omit<ComponentProps<typeof Link>, "prefetch">) {
  const hovers = useSyncExternalStore(subscribe, canHover, assumeHover);
  const [meant, setMeant] = useState(false);

  return (
    <Link
      {...props}
      // `null` is Next's own default, not "no".
      prefetch={meant || !hovers ? null : false}
      onMouseEnter={(event) => {
        setMeant(true);
        onMouseEnter?.(event);
      }}
      onFocus={(event) => {
        setMeant(true);
        onFocus?.(event);
      }}
    />
  );
}
