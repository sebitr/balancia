import "server-only";
import { inArray } from "drizzle-orm";
import { getDb, type Database } from "@/lib/db/client";
import { groups } from "@/lib/db/schema";
import {
  focusGuestGroup,
  holdGuestSession,
  MAX_GUEST_SESSIONS,
  releaseGuestGroup,
} from "@/lib/security/guest-device";
import {
  resolveGuestSessions,
  type GuestSessionContext,
  type HeldGuestSessionContext,
} from "@/lib/security/guest-session";
import { authorizeGroup, type GuestActor } from "@/lib/security/authorization";
import {
  readGuestTokens,
  readGuestUndo,
  writeGuestSessions,
  writeGuestUndo,
} from "@/modules/auth/cookies";
import { loadGroupOverview } from "@/modules/groups/overview";
import {
  isGroupIcon,
  isGroupIconColor,
  type GroupIcon,
  type GroupIconColor,
} from "@/modules/groups/icons";

/**
 * The guest sessions this browser keeps, as the guest sees and changes them.
 *
 * Every change here is to the cookie and to nothing else. A seat is the same
 * seat in the same group whether one device holds its session or ten do, and
 * taking a group off this device leaves the seat, its link and every other
 * device that opened it exactly as they were — which is why none of it asks
 * first. The rules for the list are in `lib/security/guest-device.ts`.
 */

/** What changed on this device when a session was added to it. */
export interface KeptGuestSession {
  /** The other groups this device holds, newest first. */
  readonly others: readonly GuestSessionContext[];
  /** Groups taken off this device to stay under the cap; their links still work. */
  readonly dropped: readonly GuestSessionContext[];
}

/**
 * Adds a just-redeemed session to the ones this browser already holds.
 *
 * Called wherever a session used to be set as the whole cookie: a personal
 * link opened, a name picked on a group's link, a group started without an
 * account. Sessions that have died since — a link revoked, a seat removed or
 * claimed — are dropped from the list on the way, so it only ever names
 * groups the guest can still open.
 */
export async function keepGuestSession(redeemed: {
  readonly token: string;
  readonly expiresAt: Date;
  readonly context: GuestSessionContext;
}): Promise<KeptGuestSession> {
  const held = await resolveGuestSessions(await readGuestTokens());
  const added: HeldGuestSessionContext = {
    token: redeemed.token,
    groupId: redeemed.context.groupId,
    expiresAt: redeemed.expiresAt,
    context: redeemed.context,
  };
  const { held: next, dropped } = holdGuestSession(held, added);
  await writeGuestSessions(next);
  return {
    others: next.slice(1).map((session) => session.context),
    dropped: dropped.map((session) => session.context),
  };
}

/**
 * Takes one group off this device and parks its session for the Undo.
 *
 * Not a revocation: the session is still live on the server, so Undo can put
 * it back without the link, and it ends when it expires like any other. The
 * link is untouched, and opening it again — here or anywhere — brings the
 * group back. False when the device held nothing for the group.
 */
export async function takeGroupOffDevice(groupId: string): Promise<boolean> {
  const held = await resolveGuestSessions(await readGuestTokens());
  const { held: next, released } = releaseGuestGroup(held, groupId);
  if (!released) return false;

  await writeGuestSessions(next);
  const parked = await readGuestUndo();
  await writeGuestUndo(
    [released.token, ...parked.filter((token) => token !== released.token)]
      // The cap is the cookie's, and this is a cookie too.
      .slice(0, MAX_GUEST_SESSIONS),
  );
  return true;
}

/**
 * Puts back a group taken off this device a moment ago.
 *
 * Only a session parked by `takeGroupOffDevice`, and only while it is still
 * live: Undo is proof of nothing the cookie did not already hold. False when
 * there is nothing to put back — the minute has passed, or the seat has gone.
 */
export async function putGroupBackOnDevice(groupId: string): Promise<boolean> {
  const parked = await resolveGuestSessions(await readGuestUndo());
  const restored = parked.find((session) => session.groupId === groupId);
  if (!restored) return false;

  const held = await resolveGuestSessions(await readGuestTokens());
  const { held: next } = holdGuestSession(held, restored);
  await writeGuestSessions(next);
  await writeGuestUndo(
    parked
      .filter((session) => session !== restored)
      .map((session) => session.token),
  );
  return true;
}

/**
 * Makes `groupId` the session a request that names no group acts as.
 *
 * Pressed inside a group, "Create your account" goes through here first, so
 * that the registration screen shows that group and the checklist that
 * follows the sign-in lists that seat first (`listBringableSeats`) — rather
 * than whichever link was opened last. False when the device holds no
 * session for the group.
 */
export async function focusGroupOnDevice(groupId: string): Promise<boolean> {
  const held = await resolveGuestSessions(await readGuestTokens());
  const focused = focusGuestGroup(held, groupId);
  if (!focused) return false;
  await writeGuestSessions(focused);
  return true;
}

/** A group a device holds a seat in, as far as a link to it needs. */
export interface DeviceGroupLink {
  readonly id: string;
  readonly name: string;
  readonly icon: GroupIcon | null;
  readonly iconColor: GroupIconColor | null;
}

/**
 * The groups a device's sessions open, in the device's order, leaving out
 * `except` when given.
 *
 * Read for the arrival toast, which names the groups already on the device,
 * and for the desktop rail and the phone's back chevron inside a group. The
 * name and the tile and nothing else: what one session may read of another
 * session's group is what the browser that holds both already knows.
 */
export async function loadDeviceGroupLinks(
  held: readonly HeldGuestSessionContext[],
  options: { except?: string; db?: Database } = {},
): Promise<DeviceGroupLink[]> {
  const ids = held
    .map((session) => session.groupId)
    .filter((groupId) => groupId !== options.except);
  if (ids.length === 0) return [];
  const db = options.db ?? getDb();
  const rows = await db
    .select({
      id: groups.id,
      name: groups.name,
      icon: groups.icon,
      iconColor: groups.iconColor,
    })
    .from(groups)
    .where(inArray(groups.id, ids));
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((groupId) => {
    const row = byId.get(groupId);
    if (!row) return [];
    return [
      {
        id: row.id,
        name: row.name,
        // Narrowed rather than trusted, for the reason `resolveJoinLink` gives.
        icon: isGroupIcon(row.icon) ? row.icon : null,
        iconColor: isGroupIconColor(row.iconColor) ? row.iconColor : null,
      },
    ];
  });
}

/**
 * One row of "Your groups on this device".
 *
 * The seat's own name, the group's, and the guest's balance in each currency
 * — never a total across them. Nobody's account id is in it, the guest's
 * included: a guest has none, and the other people in the group are only a
 * count.
 */
export interface DeviceGroupView {
  readonly groupId: string;
  readonly name: string;
  readonly icon: GroupIcon | null;
  readonly iconColor: GroupIconColor | null;
  /** The name this device's seat has in the group. */
  readonly seatName: string;
  readonly participantCount: number;
  /** Signed minor units per currency, positive when the guest is owed. */
  readonly positions: readonly {
    readonly currency: string;
    readonly minorUnits: string;
  }[];
}

/**
 * Every group a device's sessions open, in the device's order.
 *
 * Each is authorized as its own session — the same `authorizeGroup` any of
 * the group's screens goes through — so a row is only ever what that one
 * seat may see of its one group.
 */
export async function listDeviceGroups(
  held: readonly HeldGuestSessionContext[],
  options: { db?: Database } = {},
): Promise<DeviceGroupView[]> {
  if (held.length === 0) return [];
  const db = options.db ?? getDb();

  const icons = new Map(
    (
      await db
        .select({
          id: groups.id,
          icon: groups.icon,
          iconColor: groups.iconColor,
        })
        .from(groups)
        .where(
          inArray(
            groups.id,
            held.map((session) => session.groupId),
          ),
        )
    ).map((row) => [row.id, row]),
  );

  return Promise.all(
    held.map(async ({ context }) => {
      const actor: GuestActor = {
        kind: "guest",
        groupId: context.groupId,
        participantId: context.participantId,
        displayName: context.displayName,
        sessionId: context.sessionId,
      };
      const access = await authorizeGroup(actor, context.groupId, { db });
      const overview = await loadGroupOverview(access, { db });
      const icon = icons.get(context.groupId);
      return {
        groupId: access.groupId,
        name: access.group.name,
        // Narrowed rather than trusted, for the reason `resolveJoinLink` gives.
        icon: isGroupIcon(icon?.icon) ? icon.icon : null,
        iconColor: isGroupIconColor(icon?.iconColor) ? icon.iconColor : null,
        seatName: context.displayName,
        participantCount: overview.participantCount,
        positions: overview.positions
          .filter((position) => position.amount !== 0n)
          .map((position) => ({
            currency: position.currency,
            minorUnits: position.amount.toString(),
          })),
      };
    }),
  );
}
