import "server-only";
import {
  and,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { z } from "zod";
import { getDb, type Database } from "@/lib/db/client";
import {
  expensePayers,
  expenseShares,
  expenses,
  groups,
  guestInvitations,
  notifications,
  participants,
  users,
} from "@/lib/db/schema";
import { avatarHue } from "@/components/ui/avatar-hue";
import { recordSeatDeclinedNotification } from "@/modules/notifications/events";
import { acceptInvitationFor, JoinLinkRefused } from "./redeem";
import { JoinError } from "./service";

/**
 * The invited account's side of a request made by picking them
 * (`modules/groups/known-people.ts`): what is waiting, Accept, and Not me.
 *
 * The request on screen is read from the invitation itself, never from the
 * notification announcing it. A notification is a copy that can go stale —
 * the seat removed, the request withdrawn, a personal link made over it — and
 * a card offering Accept on something that is no longer on offer would be a
 * button that only ever fails. The notification row exists for the badge and
 * the lock screen; this is what the inbox draws.
 *
 * Nothing here shows money before Accept (§8, answer 7): a request can reach
 * the wrong account, and a group's balances are not a stranger's to read.
 */

const idSchema = z.string().uuid();

/** One request waiting for the reader's answer. */
export interface SeatRequest {
  /** The invitation's id: what Accept and Not me name. Not an account id. */
  readonly id: string;
  readonly groupName: string;
  /** The name the seat carries in that group. */
  readonly seatName: string;
  /**
   * A guest seat that was already in the group, which an owner asked the
   * reader to take (board D3), rather than one made by picking them (C3).
   * Only the words differ; there is still no money in it.
   */
  readonly existingSeat: boolean;
  /**
   * The seat is in a copy made from an earlier version of a group the reader
   * is in: the original's name and the day the copy stands for. Null for
   * every other request.
   */
  readonly copyOf: { readonly name: string; readonly asOf: string } | null;
  /** Who sent it; null when that account is gone. */
  readonly inviterName: string | null;
  /**
   * The inviter's face, keyed by their account as on every other screen —
   * worked out here so the key never leaves — or by name once that is gone.
   */
  readonly inviterHue: number;
  readonly createdAt: Date;
}

/**
 * The predicate every live request meets, for one reader.
 *
 * The last clause keeps out a request into a group where the reader already
 * has a place of their own, removed or not — joined some other way since it
 * was sent. Taking it would be two places for one person, which is a merge
 * (`todo/next/merge-guest-on-invite.md`), so it is neither offered nor
 * accepted.
 */
function liveFor(userId: string, now: Date) {
  return and(
    eq(guestInvitations.invitedUserId, userId),
    isNull(guestInvitations.revokedAt),
    or(isNull(guestInvitations.expiresAt), gt(guestInvitations.expiresAt, now)),
    isNull(participants.removedAt),
    isNull(participants.userId),
    isNull(groups.archivedAt),
    sql`NOT EXISTS (
      SELECT 1 FROM ${participants} AS mine
      WHERE mine.group_id = ${guestInvitations.groupId}
        AND mine.user_id = ${userId}
    )`,
  );
}

/** Deletes the "added you" rows a request leaves in its account's inbox. */
async function retireRequestNotifications(
  db: Database,
  userId: string,
  invitationIds: readonly string[],
): Promise<void> {
  if (invitationIds.length === 0) return;
  await db
    .delete(notifications)
    .where(
      and(
        eq(notifications.userId, userId),
        eq(notifications.type, "invitation.received"),
        inArray(notifications.entityId, [...invitationIds]),
      ),
    );
}

/**
 * Every request still waiting for the reader, newest first.
 *
 * Also clears the reader's "added you" notifications whose request has gone
 * by any road — withdrawn with Undo, the seat removed, a personal link made
 * over it — so the badge does not go on counting something the screen no
 * longer shows and nothing will push it later.
 */
export async function listSeatRequests(
  userId: string,
  options: { db?: Database; now?: Date } = {},
): Promise<SeatRequest[]> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();

  const rows = await db
    .select({
      id: guestInvitations.id,
      createdAt: guestInvitations.createdAt,
      inviterUserId: guestInvitations.createdByUserId,
      inviterName: users.name,
      groupName: groups.name,
      seatName: participants.displayName,
      existingSeat: guestInvitations.existingSeat,
      copyOf: guestInvitations.copyOf,
    })
    .from(guestInvitations)
    .innerJoin(groups, eq(groups.id, guestInvitations.groupId))
    .innerJoin(
      participants,
      eq(participants.id, guestInvitations.participantId),
    )
    .leftJoin(users, eq(users.id, guestInvitations.createdByUserId))
    .where(liveFor(userId, now))
    .orderBy(desc(guestInvitations.createdAt));

  const live = rows.map((row) => row.id);
  await db
    .delete(notifications)
    .where(
      and(
        eq(notifications.userId, userId),
        eq(notifications.type, "invitation.received"),
        live.length > 0
          ? or(
              isNull(notifications.entityId),
              notInArray(notifications.entityId, live),
            )
          : sql`true`,
      ),
    );

  return rows.map((row) => ({
    id: row.id,
    groupName: row.groupName,
    seatName: row.seatName,
    existingSeat: row.existingSeat,
    copyOf: row.copyOf ?? null,
    inviterName: row.inviterName,
    inviterHue: avatarHue(row.inviterUserId ?? row.seatName),
    createdAt: row.createdAt,
  }));
}

function gone(): JoinError {
  return new JoinError(
    "That request is no longer waiting for an answer.",
    "requestGone",
  );
}

export interface AcceptedRequest {
  readonly groupId: string;
  readonly groupName: string;
  /** Entries already naming the seat, which are the reader's now. */
  readonly entryCount: number;
}

/**
 * Accept: the seat becomes the reader's, through `acceptInvitationFor`.
 *
 * Only now is anything about the group's money read, and only a count.
 */
export async function acceptSeatRequest(
  input: { readonly invitationId: string; readonly userId: string },
  options: { db?: Database; now?: Date } = {},
): Promise<AcceptedRequest> {
  if (!idSchema.safeParse(input.invitationId).success) throw gone();
  const db = options.db ?? getDb();

  let joined: { groupId: string; participantId: string };
  try {
    joined = await acceptInvitationFor(input, options);
  } catch (error) {
    if (error instanceof JoinLinkRefused) throw gone();
    throw error;
  }

  await retireRequestNotifications(db, input.userId, [input.invitationId]);

  const [group] = await db
    .select({ name: groups.name })
    .from(groups)
    .where(eq(groups.id, joined.groupId))
    .limit(1);

  const [tally] = await db
    .select({ count: sql<number>`count(distinct ${expenses.id})::int` })
    .from(expenses)
    .leftJoin(expensePayers, eq(expensePayers.expenseId, expenses.id))
    .leftJoin(expenseShares, eq(expenseShares.expenseId, expenses.id))
    .where(
      and(
        eq(expenses.groupId, joined.groupId),
        isNull(expenses.deletedAt),
        or(
          eq(expensePayers.participantId, joined.participantId),
          eq(expenseShares.participantId, joined.participantId),
        ),
      ),
    );

  return {
    groupId: joined.groupId,
    groupName: group?.name ?? "",
    entryCount: tally?.count ?? 0,
  };
}

export interface DeclinedRequest {
  readonly groupName: string;
  readonly inviterName: string | null;
}

/**
 * Not me: the seat stays a plain name, and whoever asked is told.
 *
 * The request is revoked and marked declined in one statement that names the
 * reader, so nobody else's "Not me" can withdraw it. Nothing about the seat
 * changes — its name and whatever entries already name it stay exactly as the
 * group wrote them.
 */
export async function declineSeatRequest(
  input: { readonly invitationId: string; readonly userId: string },
  options: { db?: Database; now?: Date } = {},
): Promise<DeclinedRequest> {
  if (!idSchema.safeParse(input.invitationId).success) throw gone();
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();

  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({
        id: guestInvitations.id,
        groupId: guestInvitations.groupId,
        inviterUserId: guestInvitations.createdByUserId,
        inviterName: users.name,
        groupName: groups.name,
        seatName: participants.displayName,
      })
      .from(guestInvitations)
      .innerJoin(groups, eq(groups.id, guestInvitations.groupId))
      .innerJoin(
        participants,
        eq(participants.id, guestInvitations.participantId),
      )
      .leftJoin(users, eq(users.id, guestInvitations.createdByUserId))
      .where(
        and(
          eq(guestInvitations.id, input.invitationId),
          liveFor(input.userId, now),
        ),
      )
      .limit(1)
      .for("update", { of: guestInvitations });
    if (!row) throw gone();

    await tx
      .update(guestInvitations)
      .set({ revokedAt: now, declinedAt: now })
      .where(eq(guestInvitations.id, row.id));

    await retireRequestNotifications(tx, input.userId, [row.id]);

    if (row.inviterUserId) {
      await recordSeatDeclinedNotification(tx, {
        groupId: row.groupId,
        groupName: row.groupName,
        invitationId: row.id,
        inviterUserId: row.inviterUserId,
        seatName: row.seatName,
      });
    }

    return { groupName: row.groupName, inviterName: row.inviterName };
  });
}

/**
 * Taking a "Not me" back, while its toast is on screen.
 *
 * The request is live again only if nothing has moved since: the seat still
 * there and still nobody's, the group open, and no other invitation made for
 * the seat in between. The inviter's notice is deleted with it — before the
 * sweep has pushed it, in the eight seconds an Undo is offered.
 */
export async function undoDeclineSeatRequest(
  input: { readonly invitationId: string; readonly userId: string },
  options: { db?: Database } = {},
): Promise<void> {
  if (!idSchema.safeParse(input.invitationId).success) throw gone();
  const db = options.db ?? getDb();

  await db.transaction(async (tx) => {
    const [row] = await tx
      .select({
        id: guestInvitations.id,
        participantId: participants.id,
        declinedAt: guestInvitations.declinedAt,
      })
      .from(guestInvitations)
      .innerJoin(groups, eq(groups.id, guestInvitations.groupId))
      .innerJoin(
        participants,
        eq(participants.id, guestInvitations.participantId),
      )
      .where(
        and(
          eq(guestInvitations.id, input.invitationId),
          eq(guestInvitations.invitedUserId, input.userId),
          isNotNull(guestInvitations.declinedAt),
          isNull(participants.removedAt),
          isNull(participants.userId),
          isNull(groups.archivedAt),
        ),
      )
      .limit(1)
      // The seat as well as the request: a claim under way holds it, and
      // bringing a request back must wait to see that there is an account.
      .for("update", { of: [guestInvitations, participants] });
    if (!row) throw gone();

    /*
     * Another request for the seat, or a personal link made over it since
     * the refusal. A personal link the seat already had before is not one:
     * a request about a guest seat (board D2) leaves that link standing, and
     * taking "Not me" back must not depend on the guest losing it.
     */
    const [other] = await tx
      .select({ id: guestInvitations.id })
      .from(guestInvitations)
      .where(
        and(
          eq(guestInvitations.participantId, row.participantId),
          isNull(guestInvitations.revokedAt),
          or(
            isNotNull(guestInvitations.invitedUserId),
            row.declinedAt
              ? gte(guestInvitations.createdAt, row.declinedAt)
              : sql`true`,
          ),
        ),
      )
      .limit(1);
    if (other) throw gone();

    await tx
      .update(guestInvitations)
      .set({ revokedAt: null, declinedAt: null })
      .where(eq(guestInvitations.id, row.id));

    await tx
      .delete(notifications)
      .where(
        and(
          eq(notifications.type, "invitation.declined"),
          eq(notifications.entityId, row.id),
        ),
      );
  });
}
