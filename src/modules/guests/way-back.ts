import "server-only";
import { getTranslations } from "next-intl/server";
import { getDeviceGuestSessions } from "@/lib/security/actor";
import { loadDeviceGroupLinks } from "./device";

/** The way back to the groups this browser holds a guest seat in. */
export interface GuestWayBack {
  readonly href: string;
  /** "Continue to Trip", or to the groups when there are several. */
  readonly label: string;
  /** The sentence beside it, where there is room for one. */
  readonly note: string;
}

/**
 * How a guest gets back to their group from a page meant for somebody else.
 *
 * The sign-in page and the homepage were a wall to a guest: the installed app
 * opens on the first, and neither said that the seat this browser holds still
 * opens the group. Null for a browser that holds none.
 *
 * The address is `/groups` whether there is one group or several. That page
 * sends a guest with one straight into it, and both pages this appears on
 * carry the page counter, so neither is given a group's identifier.
 */
export async function guestWayBack(): Promise<GuestWayBack | null> {
  const held = await getDeviceGuestSessions();
  if (held.length === 0) return null;
  const [links, t] = await Promise.all([
    loadDeviceGroupLinks(held),
    getTranslations("guestDevice"),
  ]);
  const [first] = links;
  if (!first) return null;
  const values = { count: links.length, group: first.name };
  return {
    href: "/groups",
    label: t("continueTo", values),
    note: t("continueNote", values),
  };
}
