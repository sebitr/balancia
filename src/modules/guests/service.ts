import "server-only";
import { and, count, desc, eq, isNull } from "drizzle-orm";
import { getDb, type Database } from "@/lib/db/client";
import {
  expenses,
  groupMembers,
  groups,
  guestInvitations,
  guestSessions,
  participants,
  users,
} from "@/lib/db/schema";
import {
  resolveGuestSession,
  resolveGuestSessions,
  type GuestSessionContext,
} from "@/lib/security/guest-session";
import { recordActivity } from "@/modules/activity/service";
import { logger } from "@/lib/logger";
import { adoptSeatPayouts } from "@/modules/payouts/seat";
import { retireSeatLinks } from "./seat-links";

/**
 * Turning a guest into a member.
 *
 * A guest link identifies a *participant*, not a person: the participant row
 * already holds their balance and the expenses they added, and `participants.
 * userId` is the seam the schema left for exactly this moment. Claiming is
 * therefore not a migration of data but a single link — plus the membership
 * row that gives the new account a role, and the retirement of the link that
 * stood in for the account until now.
 *
 * It runs only when the account's owner asks, from the checklist that
 * follows an authentication on a device holding guest seats ("Bring your
 * groups into your account", `components/guests/bring-groups.tsx`). It used to
 * run on *any* authentication, silently, on the seat behind the cookie, and
 * the reason it was never register-only still holds for the offer that
 * replaced it: an instance with SMTP configured issues no session at sign-up,
 * so a claim tied to registration would revoke the guest's link while they
 * still could not sign in. The offer is made at the first sign-in instead
 * (`offerGuestSeats`), on the device that holds the seats.
 */

export type ClaimOutcome =
  /** No live guest session behind the cookie — the ordinary case. */
  | { readonly status: "none" }
  /**
   * The account is already a participant of that group. Merging two identities
   * is a different feature; the claim is skipped and the guest session left
   * alone, so signing out still returns them to it.
   */
  | { readonly status: "conflict"; readonly groupId: string }
  | { readonly status: "claimed"; readonly groupId: string };

/**
 * Links the participant behind one guest session token to a user account.
 *
 * Safe to call with no token, a stale token or a revoked one: all of those
 * are `none`. It is the claim of one seat; what decides *which* seats an
 * account takes is `claimGuestSessions` below, and the reader's ticks before
 * it.
 */
export async function claimGuestSession(
  userId: string,
  rawGuestToken: string | undefined,
  options: { db?: Database; now?: Date } = {},
): Promise<ClaimOutcome> {
  const session = await resolveGuestSession(rawGuestToken, options);
  if (!session) return { status: "none" };
  return claimSeat(userId, session, options);
}

/** What happened to one seat the reader ticked; see `claimGuestSessions`. */
export type SeatClaimOutcome =
  | { readonly status: "claimed"; readonly groupId: string }
  /** The account already has a seat in that group: nothing was merged. */
  | { readonly status: "conflict"; readonly groupId: string }
  /** This device holds no live session for that group, so nothing was asked. */
  | { readonly status: "gone"; readonly groupId: string };

/**
 * Brings the seats the reader ticked into their account, one outcome each.
 *
 * Holding the link is the proof (§3 rule 3 of
 * `docs/design/people-across-groups.md`). `rawGuestTokens` is what this
 * device's cookie holds, and every one is resolved again here, now; the group
 * ids are only the reader's ticks, and pick among the seats those tokens
 * still open. An id the device holds no live session for — another group's,
 * a seat's, a session revoked or expired since the list was drawn — is
 * `gone` and touches nothing. So no id a browser can post reaches a seat its
 * cookie does not already hold.
 *
 * Each seat is its own transaction, so a conflict in one group leaves the
 * others to go ahead, and a conflict leaves its seat and its session exactly
 * as they were: two seats in one group are never merged here.
 */
export async function claimGuestSessions(
  userId: string,
  rawGuestTokens: readonly string[],
  groupIds: readonly string[],
  options: { db?: Database; now?: Date } = {},
): Promise<SeatClaimOutcome[]> {
  const held = await resolveGuestSessions(rawGuestTokens, options);
  const outcomes: SeatClaimOutcome[] = [];
  for (const groupId of new Set(groupIds)) {
    const session = held.find((candidate) => candidate.groupId === groupId);
    if (!session) {
      outcomes.push({ status: "gone", groupId });
      continue;
    }
    const outcome = await claimSeat(userId, session.context, options);
    outcomes.push({
      status: outcome.status === "none" ? "gone" : outcome.status,
      groupId,
    });
  }
  return outcomes;
}

async function claimSeat(
  userId: string,
  session: GuestSessionContext,
  options: { db?: Database; now?: Date },
): Promise<ClaimOutcome> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const { groupId, participantId, displayName, sessionId } = session;

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: participants.id })
      .from(participants)
      .where(
        and(eq(participants.groupId, groupId), eq(participants.userId, userId)),
      )
      .limit(1);

    if (existing) {
      return { status: "conflict", groupId } as const;
    }

    /*
     * The session was read before this transaction, and the seat may have
     * been removed or the link revoked since. Both are read again under
     * locks held to the commit: the seat's, then the link's and the
     * session's, so that whoever takes either away has either done it, and is
     * seen here, or waits for the claim.
     */
    const [seat] = await tx
      .select({
        userId: participants.userId,
        removedAt: participants.removedAt,
      })
      .from(participants)
      .where(eq(participants.id, participantId))
      .limit(1)
      .for("no key update");
    if (seat?.userId) return { status: "conflict", groupId } as const;

    const [way] = await tx
      .select({
        linkRevokedAt: guestInvitations.revokedAt,
        sessionRevokedAt: guestSessions.revokedAt,
      })
      .from(guestSessions)
      .innerJoin(
        guestInvitations,
        eq(guestInvitations.id, guestSessions.invitationId),
      )
      .where(eq(guestSessions.id, sessionId))
      .limit(1)
      .for("no key update", { of: [guestSessions, guestInvitations] });

    if (
      !seat ||
      seat.removedAt !== null ||
      !way ||
      way.linkRevokedAt !== null ||
      way.sessionRevokedAt !== null
    ) {
      return { status: "none" } as const;
    }

    // `userId IS NULL` in the predicate rather than in a prior read: two
    // claims racing on one link must not both believe they won.
    const linked = await tx
      .update(participants)
      .set({ userId, updatedAt: now })
      .where(
        and(eq(participants.id, participantId), isNull(participants.userId)),
      )
      .returning({ id: participants.id });

    if (linked.length === 0) {
      return { status: "conflict", groupId } as const;
    }

    /*
     * A group started with no account has no owner until now.
     *
     * Its creator's seat is a guest like any other, and claiming it is what
     * makes the account the owner: the door — who is let in, whose link is
     * live — is theirs from this moment, and the group gets a creator on
     * record. It has to be *that* seat. The creator lets people in through the
     * group link before making an account, and any of them may make one
     * first; "no owner yet, so the claimer is it" handed the group, its
     * people and its delete button to whichever guest that was. Every other
     * seat joins as a member, as it always did, and so does the creator's
     * once somebody owns the group.
     */
    const [standing] = await tx
      .select({
        creatorSeat: groups.createdByParticipantId,
        ownerId: groupMembers.id,
      })
      .from(groups)
      .leftJoin(
        groupMembers,
        and(
          eq(groupMembers.groupId, groups.id),
          eq(groupMembers.role, "owner"),
        ),
      )
      .where(eq(groups.id, groupId))
      .limit(1);
    const role =
      standing?.ownerId === null && standing.creatorSeat === participantId
        ? "owner"
        : "member";

    await tx
      .insert(groupMembers)
      .values({ groupId, userId, participantId, role });

    if (role === "owner") {
      await tx
        .update(groups)
        .set({ createdByUserId: userId, updatedAt: now })
        .where(and(eq(groups.id, groupId), isNull(groups.createdByUserId)));
    }

    // What the guest wrote about being paid back comes along, unless the
    // account already says; the seat's own copy goes with its links below.
    await adoptSeatPayouts(tx, participantId, userId);

    // The link stood in for an account. Now that the account exists, it is
    // retired — and every other way into the seat with it, not only the one
    // this claim came through.
    await retireSeatLinks(tx, participantId, now);

    await recordActivity(tx, {
      groupId,
      action: "member.added",
      entityType: "group_member",
      entityId: participantId,
      actorType: "user",
      actorUserId: userId,
      actorParticipantId: participantId,
      actorLabel: displayName,
      metadata: { via: "guest_link" },
    });

    logger.info({ groupId, participantId }, "Guest session claimed");
    return { status: "claimed", groupId } as const;
  });
}

/**
 * Who sent the invitation this session came from.
 *
 * The invite screen greets the guest by naming them; `GuestActor` carries the
 * session but not the link behind it, so this walks back to the creator. Null
 * whenever the account that created the link is gone.
 */
export async function describeGuestSession(
  sessionId: string,
  options: { db?: Database } = {},
): Promise<{ inviterName: string | null }> {
  const db = options.db ?? getDb();
  const [row] = await db
    .select({ inviterName: users.name })
    .from(guestSessions)
    .innerJoin(
      guestInvitations,
      eq(guestInvitations.id, guestSessions.invitationId),
    )
    .leftJoin(users, eq(users.id, guestInvitations.createdByUserId))
    .where(eq(guestSessions.id, sessionId))
    .limit(1);

  return { inviterName: row?.inviterName ?? null };
}

/** One expense this participant recorded themselves. */
export interface GuestContribution {
  readonly id: string;
  readonly description: string;
  readonly amount: bigint;
  readonly currency: string;
}

/** Only what they added, and only what still stands. */
function addedBy(participantId: string) {
  return and(
    eq(expenses.createdByParticipantId, participantId),
    isNull(expenses.deletedAt),
  );
}

/**
 * How many expenses this participant added.
 *
 * The guest widget names the number, so it is a count rather than a list —
 * and it is only ever asked on the guest branch of the overview.
 */
export async function countContributions(
  participantId: string,
  options: { db?: Database } = {},
): Promise<number> {
  const db = options.db ?? getDb();
  const [row] = await db
    .select({ total: count(expenses.id) })
    .from(expenses)
    .where(addedBy(participantId));
  return row?.total ?? 0;
}

/** The most recent of those expenses, for the confirmation screen's list. */
export async function listContributions(
  participantId: string,
  options: { db?: Database; limit?: number } = {},
): Promise<GuestContribution[]> {
  const db = options.db ?? getDb();
  return db
    .select({
      id: expenses.id,
      description: expenses.description,
      amount: expenses.amount,
      currency: expenses.currency,
    })
    .from(expenses)
    .where(addedBy(participantId))
    .orderBy(desc(expenses.expenseDate), desc(expenses.createdAt))
    .limit(options.limit ?? 5);
}
