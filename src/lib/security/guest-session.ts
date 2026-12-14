import "server-only";
import { and, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { getDb, onlyRow, rowsAffected, type Database } from "@/lib/db/client";
import {
  groups,
  guestInvitations,
  guestSessions,
  participants,
} from "@/lib/db/schema";
import {
  isGroupIcon,
  isGroupIconColor,
  type GroupIcon,
  type GroupIconColor,
} from "@/modules/groups/icons";
import { telemetry } from "@/lib/telemetry";
import { generateToken, hashToken, isWellFormedToken } from "./tokens";

/**
 * Guest sessions.
 *
 * Redeeming an invitation link exchanges the (single-use-looking, actually
 * reusable) invitation token for a *separate* session token stored in an
 * HttpOnly cookie. Two reasons this indirection matters:
 *
 *  1. The invitation token leaves the URL immediately after redemption, so it
 *     does not linger in browser history, referrer headers or proxy logs.
 *  2. Sessions can be expired and revoked independently of the link, and
 *     revoking the link cascades to every session derived from it.
 *
 * A guest session grants exactly one participant identity in exactly one
 * group. There is no path from a guest session to any other group.
 *
 * A *device* may hold several — one per group whose personal link it opened —
 * and the cookie carries them as a short list (`guest-device.ts`). That is
 * several sessions side by side, never one session reaching further: each
 * request acts as the one session that belongs to the group it names, and
 * `authorizeGroup` pins it there exactly as before.
 */

export const GUEST_COOKIE_NAME = "balancia_guest";

/** Guest sessions live 30 days; the link can always mint a new one. */
const GUEST_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface GuestSessionContext {
  readonly sessionId: string;
  readonly groupId: string;
  readonly participantId: string;
  readonly invitationId: string;
  readonly displayName: string;
}

/**
 * Why a link is not a way in.
 *
 * `claimed` is the one worth telling apart: the person it was sent to made
 * an account, which retired the link on purpose. Whoever opens it now is
 * most likely that person, on another device, and "sign in" is the answer —
 * where "ask for a fresh one" is wrong and sends them back to the organiser.
 */
export type InvitationRefusal = "invalid" | "claimed";

export class InvalidInvitationError extends Error {
  constructor(
    readonly reason: InvitationRefusal = "invalid",
    message = "This invitation link is not valid.",
  ) {
    super(message);
    this.name = "InvalidInvitationError";
  }
}

export interface InvitationPreview {
  readonly groupName: string;
  readonly groupIcon: GroupIcon | null;
  readonly groupIconColor: GroupIconColor | null;
  /** The name the group already has for whoever the link was sent to. */
  readonly displayName: string;
}

/**
 * The invitation, read and not spent.
 *
 * `redeemInvitation` below is the only way in, and it is emphatically not a
 * read: it writes a session row and its caller records a join in the group's
 * history. That is the right thing to do for a person and the wrong thing to
 * do for a crawler drawing a chat bubble, which would otherwise put a stranger
 * in the activity feed every time the link was pasted somewhere.
 *
 * So this refuses on exactly the conditions redemption refuses on — the two
 * are checked side by side in `guest-invite-preview.test.ts` — and returns
 * only what a bubble shows. Anything past that is the redemption's to hand
 * out.
 */
export async function describeInvitation(
  rawInvitationToken: string,
  options: { now?: Date; db?: Database } = {},
): Promise<InvitationPreview> {
  if (!isWellFormedToken(rawInvitationToken)) {
    throw new InvalidInvitationError();
  }
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();

  const [invitation] = await db
    .select({
      expiresAt: guestInvitations.expiresAt,
      revokedAt: guestInvitations.revokedAt,
      displayName: participants.displayName,
      participantRemovedAt: participants.removedAt,
      participantUserId: participants.userId,
      groupName: groups.name,
      groupIcon: groups.icon,
      groupIconColor: groups.iconColor,
    })
    .from(guestInvitations)
    .innerJoin(
      participants,
      eq(participants.id, guestInvitations.participantId),
    )
    .innerJoin(groups, eq(groups.id, guestInvitations.groupId))
    .where(eq(guestInvitations.tokenHash, hashToken(rawInvitationToken)))
    .limit(1);

  if (
    !invitation ||
    invitation.revokedAt !== null ||
    invitation.participantUserId !== null ||
    invitation.participantRemovedAt !== null ||
    (invitation.expiresAt !== null && invitation.expiresAt <= now)
  ) {
    throw new InvalidInvitationError(
      invitation?.participantUserId ? "claimed" : "invalid",
    );
  }

  return {
    groupName: invitation.groupName,
    // Narrowed rather than trusted, for the reason `resolveJoinLink` gives.
    groupIcon: isGroupIcon(invitation.groupIcon) ? invitation.groupIcon : null,
    groupIconColor: isGroupIconColor(invitation.groupIconColor)
      ? invitation.groupIconColor
      : null,
    displayName: invitation.displayName,
  };
}

/**
 * Redeems an invitation token, creating a guest session.
 *
 * Returns the raw session token, which the caller sets as a cookie before
 * redirecting to a URL without the invitation token.
 */
export async function redeemInvitation(
  rawInvitationToken: string,
  options: { now?: Date; db?: Database } = {},
): Promise<{ token: string; context: GuestSessionContext; expiresAt: Date }> {
  if (!isWellFormedToken(rawInvitationToken)) {
    throw new InvalidInvitationError();
  }
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const invitationHash = hashToken(rawInvitationToken);

  const [invitation] = await db
    .select({
      id: guestInvitations.id,
      groupId: guestInvitations.groupId,
      participantId: guestInvitations.participantId,
      expiresAt: guestInvitations.expiresAt,
      revokedAt: guestInvitations.revokedAt,
      displayName: participants.displayName,
      participantRemovedAt: participants.removedAt,
      participantUserId: participants.userId,
    })
    .from(guestInvitations)
    .innerJoin(
      participants,
      eq(participants.id, guestInvitations.participantId),
    )
    .where(eq(guestInvitations.tokenHash, invitationHash))
    .limit(1);

  /*
   * A seat with an account on it is not a guest's to open, whatever the link
   * row says. Both claims retire the seat's links as they link it, so this is
   * the belt to their braces: a link that somehow outlived its claim — one
   * left live before the join link's claim began retiring them — would
   * otherwise mint sessions acting as somebody's account.
   */
  if (
    !invitation ||
    invitation.revokedAt !== null ||
    invitation.participantUserId !== null ||
    invitation.participantRemovedAt !== null ||
    (invitation.expiresAt !== null && invitation.expiresAt <= now)
  ) {
    // A link whose participant has an account was retired by the claim
    // itself. Saying so costs nothing: the account is already known to
    // whoever holds the link, and the link no longer opens anything.
    throw new InvalidInvitationError(
      invitation?.participantUserId ? "claimed" : "invalid",
    );
  }

  const sessionToken = generateToken();
  const expiresAt = new Date(now.getTime() + GUEST_SESSION_TTL_MS);

  const createdRows = await db
    .insert(guestSessions)
    .values({
      invitationId: invitation.id,
      groupId: invitation.groupId,
      participantId: invitation.participantId,
      tokenHash: sessionToken.hash,
      createdAt: now,
      expiresAt,
      lastSeenAt: now,
    })
    .returning({ id: guestSessions.id });
  const created = onlyRow(createdRows, "the guest session insert");

  await db
    .update(guestInvitations)
    .set({ lastUsedAt: now })
    .where(eq(guestInvitations.id, invitation.id));

  // That somebody opened a guest link. Not which link, not which group, not
  // the name on the participant it belongs to.
  await telemetry.guestJoined();

  return {
    token: sessionToken.raw,
    expiresAt,
    context: {
      sessionId: created.id,
      groupId: invitation.groupId,
      participantId: invitation.participantId,
      invitationId: invitation.id,
      displayName: invitation.displayName,
    },
  };
}

/** Resolves a guest cookie value into a live session, or null. */
export async function resolveGuestSession(
  rawSessionToken: string | undefined,
  options: { now?: Date; db?: Database } = {},
): Promise<GuestSessionContext | null> {
  if (!rawSessionToken || !isWellFormedToken(rawSessionToken)) {
    return null;
  }
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();

  const [session] = await db
    .select({
      id: guestSessions.id,
      groupId: guestSessions.groupId,
      participantId: guestSessions.participantId,
      invitationId: guestSessions.invitationId,
      displayName: participants.displayName,
      invitationRevokedAt: guestInvitations.revokedAt,
      participantRemovedAt: participants.removedAt,
      participantUserId: participants.userId,
    })
    .from(guestSessions)
    .innerJoin(participants, eq(participants.id, guestSessions.participantId))
    .innerJoin(
      guestInvitations,
      eq(guestInvitations.id, guestSessions.invitationId),
    )
    .where(
      and(
        eq(guestSessions.tokenHash, hashToken(rawSessionToken)),
        isNull(guestSessions.revokedAt),
        gt(guestSessions.expiresAt, now),
      ),
    )
    .limit(1);

  // A session on a seat an account has since claimed is over, for the reason
  // `redeemInvitation` refuses the link: the seat is the account's now.
  if (
    !session ||
    session.invitationRevokedAt !== null ||
    session.participantRemovedAt !== null ||
    session.participantUserId !== null
  ) {
    return null;
  }

  // Best-effort activity tracking; never block a read on it.
  void db
    .update(guestSessions)
    .set({ lastSeenAt: now })
    .where(eq(guestSessions.id, session.id))
    .catch(() => undefined);

  return {
    sessionId: session.id,
    groupId: session.groupId,
    participantId: session.participantId,
    invitationId: session.invitationId,
    displayName: session.displayName,
  };
}

/** A live session this device holds, with the token that opens it. */
export interface HeldGuestSessionContext {
  readonly token: string;
  readonly groupId: string;
  readonly expiresAt: Date;
  readonly context: GuestSessionContext;
}

/**
 * Resolves every token a device's cookie holds, in the order given, keeping
 * only the live ones.
 *
 * The same refusals as `resolveGuestSession`, applied to each token on its
 * own, in one query. It does not mark anything as seen: a request uses one of
 * these, and `touchGuestSession` records that one.
 */
export async function resolveGuestSessions(
  rawSessionTokens: readonly string[],
  options: { now?: Date; db?: Database } = {},
): Promise<HeldGuestSessionContext[]> {
  const wellFormed = rawSessionTokens.filter(isWellFormedToken);
  if (wellFormed.length === 0) return [];
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const byHash = new Map(wellFormed.map((raw) => [hashToken(raw), raw]));

  const rows = await db
    .select({
      id: guestSessions.id,
      tokenHash: guestSessions.tokenHash,
      groupId: guestSessions.groupId,
      participantId: guestSessions.participantId,
      invitationId: guestSessions.invitationId,
      expiresAt: guestSessions.expiresAt,
      displayName: participants.displayName,
      invitationRevokedAt: guestInvitations.revokedAt,
      participantRemovedAt: participants.removedAt,
      participantUserId: participants.userId,
    })
    .from(guestSessions)
    .innerJoin(participants, eq(participants.id, guestSessions.participantId))
    .innerJoin(
      guestInvitations,
      eq(guestInvitations.id, guestSessions.invitationId),
    )
    .where(
      and(
        inArray(guestSessions.tokenHash, [...byHash.keys()]),
        isNull(guestSessions.revokedAt),
        gt(guestSessions.expiresAt, now),
      ),
    );

  const live = new Map<string, HeldGuestSessionContext>();
  for (const row of rows) {
    if (
      row.invitationRevokedAt !== null ||
      row.participantRemovedAt !== null ||
      row.participantUserId !== null
    ) {
      continue;
    }
    const token = byHash.get(row.tokenHash);
    if (!token) continue;
    live.set(token, {
      token,
      groupId: row.groupId,
      expiresAt: row.expiresAt,
      context: {
        sessionId: row.id,
        groupId: row.groupId,
        participantId: row.participantId,
        invitationId: row.invitationId,
        displayName: row.displayName,
      },
    });
  }

  return wellFormed.flatMap((token) => {
    const session = live.get(token);
    return session ? [session] : [];
  });
}

/** Records that a session was used just now. Best effort, never awaited by a read. */
export function touchGuestSession(
  sessionId: string,
  options: { now?: Date; db?: Database } = {},
): void {
  const db = options.db ?? getDb();
  void db
    .update(guestSessions)
    .set({ lastSeenAt: options.now ?? new Date() })
    .where(eq(guestSessions.id, sessionId))
    .catch(() => undefined);
}

/** Revokes every session derived from an invitation. Used when a link is revoked. */
export async function revokeSessionsForInvitation(
  invitationId: string,
  options: { now?: Date; db?: Database } = {},
): Promise<number> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const revoked = await db
    .update(guestSessions)
    .set({ revokedAt: now })
    .where(
      and(
        eq(guestSessions.invitationId, invitationId),
        isNull(guestSessions.revokedAt),
      ),
    )
    .returning({ id: guestSessions.id });
  return revoked.length;
}

/** Deletes expired guest sessions. Called by a scheduled job. */
export async function pruneGuestSessions(
  now: Date = new Date(),
): Promise<number> {
  const db = getDb();
  const deleted = await db
    .delete(guestSessions)
    .where(sql`${guestSessions.expiresAt} < ${now}`);
  return rowsAffected(deleted);
}
