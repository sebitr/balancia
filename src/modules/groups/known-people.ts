import "server-only";
import { and, eq, inArray, isNotNull, isNull, ne } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Database } from "@/lib/db/client";
import { groups, guestInvitations, participants } from "@/lib/db/schema";
import {
  AuthorizationError,
  requirePermission,
  type GroupAccess,
} from "@/lib/security/authorization";
import { generateToken } from "@/lib/security/tokens";
import { recordActivity } from "@/modules/activity/service";
import {
  recordSeatRequestNotification,
  retireSeatRequestNotifications,
} from "@/modules/notifications/events";
import { avatarHue } from "@/components/ui/avatar-hue";

/**
 * Adding somebody you already know: the people offered under the add-person
 * field, and what picking one of them does.
 *
 * Three rules from `docs/design/people-across-groups.md` §3 are kept here, and
 * all three are about what a stranger could learn or take:
 *
 *  - **Only people the reader shares a group with now.** Account holders who
 *    are active participants of a group the reader is an active participant
 *    of, today. Not a guest (a name with no account has no identity beyond its
 *    group), not anybody from a group either of them has left, and never a
 *    search over the server.
 *  - **No other person's account id reaches the browser.** A suggestion is
 *    handed out with a `handle` — the id of that person's seat in a group the
 *    two share, which the reader can already see on that group's screens —
 *    and the server turns it back into an account itself, re-checking the
 *    first rule as it does, so a handle kept after leaving that group, or
 *    lifted from somebody else's page, resolves to nothing.
 *  - **Nobody's seat is linked to an account without that account's own
 *    press.** Picking makes a seat with no account on it and a request naming
 *    the account. The seat becomes theirs only through `acceptInvitationFor`.
 */

/** One person offered in "From your groups". */
export interface KnownPerson {
  /** Opaque to the browser; resolved by `resolveKnownPerson`. */
  readonly handle: string;
  /** What the reader already calls them, in a group the two share. */
  readonly name: string;
  /** Their face's hue, keyed by account as on every other screen. */
  readonly hue: number;
  /** The groups the two share now, by name: the reason they are offered. */
  readonly groups: readonly string[];
}

const handleSchema = z.string().uuid();

/**
 * The groups the reader is an active participant of, and still open.
 *
 * An archived group is closed to newcomers (`resolveJoinLink` refuses its
 * link), and a group closed to newcomers is not where the reader "shares a
 * group now" with anybody in the sense a suggestion means.
 */
function readerGroups(db: Database, readerUserId: string) {
  return db
    .select({ groupId: participants.groupId })
    .from(participants)
    .innerJoin(groups, eq(groups.id, participants.groupId))
    .where(
      and(
        eq(participants.userId, readerUserId),
        isNull(participants.removedAt),
        isNull(groups.archivedAt),
      ),
    );
}

/**
 * Everybody the reader may pick, for one group or for a group not made yet.
 *
 * `forGroupId` leaves out whoever that group already holds — every account
 * with a seat in it, removed seats included, because taking any of those back
 * is Restore's job and not a new seat's — and whoever already has a request
 * waiting there.
 */
export async function listKnownPeople(
  readerUserId: string,
  options: { forGroupId?: string | null; db?: Database } = {},
): Promise<KnownPerson[]> {
  const db = options.db ?? getDb();

  const rows = await db
    .select({
      id: participants.id,
      userId: participants.userId,
      displayName: participants.displayName,
      createdAt: participants.createdAt,
      groupName: groups.name,
    })
    .from(participants)
    .innerJoin(groups, eq(groups.id, participants.groupId))
    .where(
      and(
        inArray(participants.groupId, readerGroups(db, readerUserId)),
        isNull(participants.removedAt),
        ne(participants.userId, readerUserId),
      ),
    );

  const excluded = new Set<string>();
  if (options.forGroupId) {
    const seated = await db
      .select({ userId: participants.userId })
      .from(participants)
      .where(eq(participants.groupId, options.forGroupId));
    const asked = await db
      .select({ userId: guestInvitations.invitedUserId })
      .from(guestInvitations)
      .where(
        and(
          eq(guestInvitations.groupId, options.forGroupId),
          isNull(guestInvitations.revokedAt),
        ),
      );
    for (const row of [...seated, ...asked]) {
      if (row.userId) excluded.add(row.userId);
    }
  }

  // One entry per account. The seat named is the newest one the two share,
  // so the name offered is the one the reader has used most recently.
  const byAccount = new Map<
    string,
    { id: string; name: string; at: Date; groups: Set<string> }
  >();
  for (const row of rows) {
    // `ne` above already drops the reader; a seat with no account is a guest.
    if (row.userId === null || excluded.has(row.userId)) continue;
    const entry = byAccount.get(row.userId);
    if (!entry) {
      byAccount.set(row.userId, {
        id: row.id,
        name: row.displayName,
        at: row.createdAt,
        groups: new Set([row.groupName]),
      });
      continue;
    }
    entry.groups.add(row.groupName);
    if (row.createdAt > entry.at) {
      entry.id = row.id;
      entry.name = row.displayName;
      entry.at = row.createdAt;
    }
  }

  return [...byAccount.entries()]
    .map(([userId, entry]) => ({
      handle: entry.id,
      name: entry.name,
      hue: avatarHue(userId),
      groups: [...entry.groups].sort((a, b) => a.localeCompare(b)),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * A handle back into the account it stands for — or null, which is every
 * handle that does not meet the rule today.
 *
 * Checked in one query against the reader's own seat beside it: the handle's
 * seat must be live, have an account that is not the reader's, and sit in an
 * open group where the reader's seat is live too.
 */
export async function resolveKnownPerson(
  db: Database,
  readerUserId: string,
  handle: string,
): Promise<{ userId: string; displayName: string } | null> {
  if (!handleSchema.safeParse(handle).success) return null;

  const [row] = await db
    .select({
      userId: participants.userId,
      displayName: participants.displayName,
    })
    .from(participants)
    .where(
      and(
        eq(participants.id, handle),
        isNull(participants.removedAt),
        ne(participants.userId, readerUserId),
        inArray(participants.groupId, readerGroups(db, readerUserId)),
      ),
    )
    .limit(1);

  if (!row?.userId) return null;
  return { userId: row.userId, displayName: row.displayName };
}

export interface RequestedSeat {
  readonly participantId: string;
  readonly displayName: string;
  readonly invitationId: string;
  /** Notifications to push; the caller dispatches them after commit. */
  readonly notificationIds: readonly string[];
}

/**
 * Makes the seat and the request inside a transaction the caller owns.
 *
 * Shared by the People screen and by a group being created, which has to do
 * this in the same transaction as the group itself.
 */
export async function requestSeatFor(
  tx: Database,
  input: {
    readonly groupId: string;
    readonly groupName: string;
    readonly readerUserId: string;
    readonly handle: string;
    /** The activity line's actor, as `activityActorFrom` gives it. */
    readonly actor: {
      readonly actorType: "user";
      readonly actorUserId: string;
      readonly actorParticipantId: string | null;
      readonly actorLabel: string;
    };
    readonly createdAt?: Date;
  },
): Promise<RequestedSeat> {
  const person = await resolveKnownPerson(tx, input.readerUserId, input.handle);
  if (!person) {
    throw new AuthorizationError(
      "You can only pick somebody you are in a group with now.",
      "personNotKnown",
    );
  }

  // Already here, under any seat, or already asked: a second seat for the
  // same account would be two people where there is one.
  const [seated] = await tx
    .select({ id: participants.id })
    .from(participants)
    .where(
      and(
        eq(participants.groupId, input.groupId),
        eq(participants.userId, person.userId),
      ),
    )
    .limit(1);
  const [asked] = await tx
    .select({ id: guestInvitations.id })
    .from(guestInvitations)
    .where(
      and(
        eq(guestInvitations.groupId, input.groupId),
        eq(guestInvitations.invitedUserId, person.userId),
        isNull(guestInvitations.revokedAt),
      ),
    )
    .limit(1);
  if (seated || asked) {
    throw new AuthorizationError(
      "That person is already in this group, or has been asked.",
      "personAlreadyInGroup",
    );
  }

  const [seat] = await tx
    .insert(participants)
    .values({
      groupId: input.groupId,
      displayName: person.displayName,
      // Never their address: the seat is a name until they accept, and an
      // address copied from another group is not this group's to keep.
      email: null,
      ...(input.createdAt ? { createdAt: input.createdAt } : {}),
    })
    .returning({ id: participants.id });

  await recordActivity(tx, {
    groupId: input.groupId,
    action: "participant.created",
    entityType: "participant",
    entityId: seat.id,
    ...input.actor,
    metadata: { displayName: person.displayName },
  });

  // The column wants a token; nobody is ever given this one. The request is
  // answered by the invited account from its own inbox, by the row's id.
  const token = generateToken();
  const [invitation] = await tx
    .insert(guestInvitations)
    .values({
      groupId: input.groupId,
      participantId: seat.id,
      tokenHash: token.hash,
      tokenPrefix: token.prefix,
      createdByUserId: input.readerUserId,
      invitedUserId: person.userId,
    })
    .returning({ id: guestInvitations.id });

  const notificationIds = await recordSeatRequestNotification(tx, {
    groupId: input.groupId,
    groupName: input.groupName,
    invitationId: invitation.id,
    invitedUserId: person.userId,
    inviterLabel: input.actor.actorLabel,
    seatName: person.displayName,
  });

  return {
    participantId: seat.id,
    displayName: person.displayName,
    invitationId: invitation.id,
    notificationIds,
  };
}

/**
 * Picking somebody on the People screen or in an entry's split.
 *
 * Needs the door as well as the list: adding a name is `manageParticipants`,
 * but a request is a way into the group, and who is let in is the owner's
 * (`MEMBER_PERMISSIONS` in `lib/security/authorization`).
 */
export async function addKnownPerson(
  access: GroupAccess,
  handle: string,
  options: { db?: Database } = {},
): Promise<RequestedSeat> {
  requirePermission(access, "manageParticipants");
  requirePermission(access, "manageInvitations");
  if (access.actor.kind !== "user") throw new AuthorizationError();
  const db = options.db ?? getDb();
  const readerUserId = access.actor.userId;

  return db.transaction((tx) =>
    requestSeatFor(tx, {
      groupId: access.groupId,
      groupName: access.group.name,
      readerUserId,
      handle,
      actor: {
        actorType: "user",
        actorUserId: readerUserId,
        actorParticipantId: access.participantId,
        actorLabel: access.actor.kind === "user" ? access.actor.name : "",
      },
    }),
  );
}

/** What asking an account to take a guest seat leaves behind. */
export interface SeatLinkRequest {
  readonly invitationId: string;
  /** The name the reader knows the asked account by, for the toast. */
  readonly askedName: string;
}

/**
 * "Ask someone to take this place", on a guest seat's row (board D2).
 *
 * The owner picks, from the same "From your groups" list as C1, whose account
 * to ask, and that account is sent a request it answers from its own inbox
 * (D3). Nothing is linked here and nothing is guessed: the account is the one
 * the owner picked, by a handle resolved under the C1 rule, never the one the
 * seat's name or address happens to match (§6 of the brief).
 *
 * The door is the owner's (`MEMBER_PERMISSIONS`: a request is a way in), so
 * this wants `manageInvitations` as well as `manageParticipants`.
 *
 * The seat's personal link and its guest's sessions are left exactly as they
 * were: the guest is still the guest until the account presses Accept, and
 * "Not me" must not leave them locked out of a place nobody took. Accept
 * retires both, in the transaction that links (`claimMember`).
 *
 * Refused, and nothing written, when the seat already has an account or has
 * left the group, when a request for it is already waiting, or when the
 * picked account already has a place here of its own, removed or not — that
 * is two places for one person, a merge, and not this.
 */
export async function requestLinkForSeat(
  access: GroupAccess,
  input: { readonly participantId: string; readonly handle: string },
  options: { db?: Database } = {},
): Promise<SeatLinkRequest> {
  requirePermission(access, "manageParticipants");
  requirePermission(access, "manageInvitations");
  if (access.actor.kind !== "user") throw new AuthorizationError();
  const db = options.db ?? getDb();
  const readerUserId = access.actor.userId;
  const actorLabel = access.actor.name;
  if (!handleSchema.safeParse(input.participantId).success) {
    throw new AuthorizationError(
      "That person is not part of this group.",
      "participantNotInGroup",
    );
  }

  return db.transaction(async (tx) => {
    const [seat] = await tx
      .select({
        id: participants.id,
        displayName: participants.displayName,
        userId: participants.userId,
      })
      .from(participants)
      .where(
        and(
          eq(participants.id, input.participantId),
          eq(participants.groupId, access.groupId),
          isNull(participants.removedAt),
        ),
      )
      .limit(1)
      .for("update");
    if (!seat) {
      throw new AuthorizationError(
        "That person is not part of this group.",
        "participantNotInGroup",
      );
    }
    if (seat.userId) {
      throw new AuthorizationError(
        "This person already signs in with their own account.",
        "participantHasAccount",
      );
    }

    const person = await resolveKnownPerson(tx, readerUserId, input.handle);
    if (!person) {
      throw new AuthorizationError(
        "You can only pick somebody you are in a group with now.",
        "personNotKnown",
      );
    }

    const [seated] = await tx
      .select({ id: participants.id })
      .from(participants)
      .where(
        and(
          eq(participants.groupId, access.groupId),
          eq(participants.userId, person.userId),
        ),
      )
      .limit(1);
    const [asked] = await tx
      .select({ id: guestInvitations.id })
      .from(guestInvitations)
      .where(
        and(
          eq(guestInvitations.groupId, access.groupId),
          eq(guestInvitations.invitedUserId, person.userId),
          isNull(guestInvitations.revokedAt),
        ),
      )
      .limit(1);
    if (seated || asked) {
      throw new AuthorizationError(
        "That person is already in this group, or has been asked.",
        "personAlreadyInGroup",
      );
    }

    const [waiting] = await tx
      .select({ id: guestInvitations.id })
      .from(guestInvitations)
      .where(
        and(
          eq(guestInvitations.participantId, seat.id),
          isNull(guestInvitations.revokedAt),
          isNotNull(guestInvitations.invitedUserId),
        ),
      )
      .limit(1);
    if (waiting) {
      throw new AuthorizationError(
        "Somebody has already been asked to take this place.",
        "seatAlreadyAsked",
      );
    }

    // As in `requestSeatFor`: the column wants a token, and nobody is ever
    // given this one. The request is answered by the asked account, by id.
    const token = generateToken();
    const [invitation] = await tx
      .insert(guestInvitations)
      .values({
        groupId: access.groupId,
        participantId: seat.id,
        tokenHash: token.hash,
        tokenPrefix: token.prefix,
        createdByUserId: readerUserId,
        invitedUserId: person.userId,
        existingSeat: true,
      })
      .returning({ id: guestInvitations.id });

    // Not dispatched here: the sweep pushes it once the Undo on the owner's
    // screen has had its chance (`recordSeatRequestNotification`).
    await recordSeatRequestNotification(tx, {
      groupId: access.groupId,
      groupName: access.group.name,
      invitationId: invitation.id,
      invitedUserId: person.userId,
      inviterLabel: actorLabel,
      seatName: seat.displayName,
      existingSeat: true,
    });

    return { invitationId: invitation.id, askedName: person.displayName };
  });
}

/**
 * Taking back a request made on a guest seat: the toast's Undo, or the
 * "Withdraw" under a request still waiting.
 *
 * Only the request goes. The seat's personal link, its guest's sessions and
 * its history stay as they were, which is why this is not `revokeInvitation`
 * (that one shuts every way in to the seat). A request already answered, or
 * never made, is already not waiting, which is what was asked for.
 */
export async function withdrawSeatLinkRequest(
  access: GroupAccess,
  participantId: string,
  options: { db?: Database } = {},
): Promise<boolean> {
  requirePermission(access, "manageInvitations");
  if (!handleSchema.safeParse(participantId).success) return false;
  const db = options.db ?? getDb();

  return db.transaction(async (tx) => {
    const withdrawn = await tx
      .update(guestInvitations)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(guestInvitations.participantId, participantId),
          eq(guestInvitations.groupId, access.groupId),
          isNull(guestInvitations.revokedAt),
          isNotNull(guestInvitations.invitedUserId),
        ),
      )
      .returning({ id: guestInvitations.id });
    await retireSeatRequestNotifications(
      tx,
      withdrawn.map((row) => row.id),
    );
    return withdrawn.length > 0;
  });
}
