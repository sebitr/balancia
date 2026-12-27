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
 * visit to a desktop screen fourteen readings of the whole account, and on a
 * phone Home fetched forty kilobytes for each group in view.
 *
 * So the prefetch waits for the pointer to be over the link, for the
 * keyboard's focus, or for a finger to come down on it. The first two lead the
 * click by long enough to be of use. A finger does not: on a slow phone a
 * group that had not been fetched took 0.7s to open where one that had took
 * 0.3s. So a touch screen still prefetches in view the few links that are
 * `likely`, which the list says, and only the others wait to be touched.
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
  likely = false,
  onMouseEnter,
  onFocus,
  onTouchStart,
  ...props
}: Omit<ComponentProps<typeof Link>, "prefetch"> & {
  /** One of the few in its list that are worth fetching before a touch. */
  likely?: boolean;
}) {
  const hovers = useSyncExternalStore(subscribe, canHover, assumeHover);
  const [meant, setMeant] = useState(false);

  return (
    <Link
      {...props}
      // `null` is Next's own default, not "no".
      prefetch={meant || (likely && !hovers) ? null : false}
      onMouseEnter={(event) => {
        setMeant(true);
        onMouseEnter?.(event);
      }}
      onFocus={(event) => {
        setMeant(true);
        onFocus?.(event);
      }}
      onTouchStart={(event) => {
        setMeant(true);
        onTouchStart?.(event);
      }}
    />
  );
}
