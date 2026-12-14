import "server-only";
import { and, eq, inArray, isNull, ne } from "drizzle-orm";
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
import { recordSeatRequestNotification } from "@/modules/notifications/events";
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
