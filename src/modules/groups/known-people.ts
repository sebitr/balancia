import "server-only";
import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  notExists,
  or,
  sql,
} from "drizzle-orm";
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
 *  - **Only people the reader shares a group with now.** Active participants
 *    of a group the reader is an active participant of, today: not anybody
 *    from a group either of them has left, and never a search over the server.
 *  - **No other person's account id reaches the browser.** A suggestion is
 *    handed out with a `handle` — the id of that person's seat in a group the
 *    two share, which the reader can already see on that group's screens —
 *    and the server turns it back into an account itself, re-checking the
 *    first rule as it does, so a handle kept after leaving that group, or
 *    lifted from somebody else's page, resolves to nothing.
 *  - **Nobody's seat is linked to an account without that account's own
 *    press.** Picking makes a seat with no account on it and a request naming
 *    the account. The seat becomes theirs only through `acceptInvitationFor`.
 *
 * A guest — a place with no account — can be picked too (#592), and there is
 * nobody to ask, so picking one adds a plain name. What the new place keeps is
 * `guestKey`, which says it is the same guest as the place it was picked from.
 * Two guests are the same person only when somebody picked one from the other:
 * never because their names or addresses match.
 */

/** One person offered in "From your groups". */
export interface KnownPerson {
  /** Opaque to the browser; resolved by `resolveKnownPerson`. */
  readonly handle: string;
  /** What the reader already calls them, in a group the two share. */
  readonly name: string;
  /** Their face's hue, keyed by account as on every other screen. */
  readonly hue: number;
  /** No account: picking them adds a name, and asks nobody. */
  readonly guest: boolean;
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

/** The guest a place stands for: the first place's id, which may be its own. */
const guestKeyOf = sql<string>`coalesce(${participants.guestKey}, ${participants.id})`;

/**
 * A place that counts as somebody being in a group, for a guest picked again.
 *
 * Live, or folded into another place that is. Not one that was simply removed:
 * the toast's Undo is a removal, and it must not be the last time that guest
 * can be picked.
 */
const holdsAPlace = or(
  isNull(participants.removedAt),
  isNotNull(participants.mergedIntoId),
);

/** A request waiting on a place, for an account to take it. */
function requestWaiting(db: Database) {
  return db
    .select({ participantId: guestInvitations.participantId })
    .from(guestInvitations)
    .where(
      and(
        isNull(guestInvitations.revokedAt),
        isNotNull(guestInvitations.invitedUserId),
        eq(guestInvitations.participantId, participants.id),
      ),
    );
}

/**
 * Everybody the reader may pick, for one group or for a group not made yet.
 *
 * `forGroupId` leaves out whoever that group already holds — every account
 * with a seat in it, removed seats included, because taking any of those back
 * is Restore's job and not a new seat's — whoever already has a request
 * waiting there, and every guest who holds a place there.
 *
 * `accounts: false` leaves out account holders, for a reader who may add a
 * name but not send a request.
 */
export async function listKnownPeople(
  readerUserId: string,
  options: {
    forGroupId?: string | null;
    accounts?: boolean;
    db?: Database;
  } = {},
): Promise<KnownPerson[]> {
  const db = options.db ?? getDb();
  const withAccounts = options.accounts ?? true;

  const rows = await db
    .select({
      id: participants.id,
      userId: participants.userId,
      guestKey: guestKeyOf,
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
        or(
          isNotNull(participants.userId),
          // A place an account has been asked to take is neither yet: that
          // account's to answer for, and offered as the account meanwhile.
          and(isNull(participants.userId), notExists(requestWaiting(db))),
        ),
      ),
    );

  // Never the reader, whose own places are read only for the guests who turn
  // out to be them.
  const excluded = new Set<string>([readerUserId]);
  const guestsHere = new Set<string>();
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

    const held = await db
      .select({ guestKey: guestKeyOf })
      .from(participants)
      .where(and(eq(participants.groupId, options.forGroupId), holdsAPlace));
    for (const row of held) guestsHere.add(row.guestKey);
  }

  // Once one of a guest's places has an account, the account is who to pick:
  // it can answer for itself. So the guest's other places give way to it, or
  // go unoffered with it when it is already in the group.
  for (const row of rows) {
    if (row.userId !== null && (withAccounts || excluded.has(row.userId))) {
      guestsHere.add(row.guestKey);
    }
  }

  // One entry per person: an account, or a guest under one key. The seat named
  // is the newest one the two share, so the name offered is the one the reader
  // has used most recently.
  const byPerson = new Map<
    string,
    {
      id: string;
      name: string;
      at: Date;
      groups: Set<string>;
      userId: string | null;
    }
  >();
  for (const row of rows) {
    if (
      row.userId === null
        ? guestsHere.has(row.guestKey)
        : !withAccounts || excluded.has(row.userId)
    ) {
      continue;
    }
    const key = row.userId ?? row.guestKey;
    const entry = byPerson.get(key);
    if (!entry) {
      byPerson.set(key, {
        id: row.id,
        name: row.displayName,
        at: row.createdAt,
        groups: new Set([row.groupName]),
        userId: row.userId,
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

  return [...byPerson.values()]
    .map((entry) => ({
      handle: entry.id,
      name: entry.name,
      // The key `face-hues.ts` uses: the account, or the place itself.
      hue: avatarHue(entry.userId ?? entry.id),
      guest: entry.userId === null,
      groups: [...entry.groups].sort((a, b) => a.localeCompare(b)),
    }))
    .sort(
      (a, b) =>
        a.name.localeCompare(b.name) ||
        // Two guests may share a name, and the groups are what tells them apart.
        a.groups.join().localeCompare(b.groups.join()),
    );
}

/**
 * Who this reader may pick for the group they are in.
 *
 * A member is offered guests alone: adding a name is theirs, and a request to
 * an account is the owner's. Empty, rather than refused, for a reader who may
 * add nobody, so every surface can ask without knowing the rule.
 */
export async function listKnownPeopleFor(
  access: GroupAccess,
  options: { db?: Database } = {},
): Promise<KnownPerson[]> {
  if (access.actor.kind !== "user" || !access.permissions.manageParticipants) {
    return [];
  }
  return listKnownPeople(access.actor.userId, {
    ...options,
    forGroupId: access.groupId,
    accounts: access.permissions.manageInvitations,
  });
}

interface ResolvedPerson {
  /** Null for a guest. */
  readonly userId: string | null;
  readonly displayName: string;
  readonly guestKey: string;
}

/**
 * A handle back into the person it stands for — or null, which is every
 * handle that does not meet the rule today.
 *
 * Checked in one query against the reader's own seat beside it: the handle's
 * seat must be live, not the reader's own, and sit in an open group where the
 * reader's seat is live too.
 */
export async function resolveKnownPerson(
  db: Database,
  readerUserId: string,
  handle: string,
): Promise<ResolvedPerson | null> {
  if (!handleSchema.safeParse(handle).success) return null;

  const [row] = await db
    .select({
      userId: participants.userId,
      displayName: participants.displayName,
      guestKey: guestKeyOf,
    })
    .from(participants)
    .where(
      and(
        eq(participants.id, handle),
        isNull(participants.removedAt),
        or(isNull(participants.userId), ne(participants.userId, readerUserId)),
        inArray(participants.groupId, readerGroups(db, readerUserId)),
      ),
    )
    .limit(1);

  return row ?? null;
}

export interface AddedPerson {
  readonly participantId: string;
  readonly displayName: string;
  /** The request their account was sent; null for a guest, who has none. */
  readonly invitationId: string | null;
  /** Notifications to push; the caller dispatches them after commit. */
  readonly notificationIds: readonly string[];
}

/**
 * Makes the seat, and the request for an account holder, inside a transaction
 * the caller owns.
 *
 * Shared by the People screen and by a group being created, which has to do
 * this in the same transaction as the group itself.
 */
export async function seatKnownPerson(
  tx: Database,
  input: {
    readonly groupId: string;
    readonly groupName: string;
    readonly readerUserId: string;
    readonly handle: string;
    /** Whether the reader may let an account in, which is what a request is. */
    readonly mayRequest: boolean;
    /** The activity line's actor, as `activityActorFrom` gives it. */
    readonly actor: {
      readonly actorType: "user";
      readonly actorUserId: string;
      readonly actorParticipantId: string | null;
      readonly actorLabel: string;
    };
    readonly createdAt?: Date;
  },
): Promise<AddedPerson> {
  const person = await resolveKnownPerson(tx, input.readerUserId, input.handle);
  if (!person) {
    throw new AuthorizationError(
      "You can only pick somebody you are in a group with now.",
      "personNotKnown",
    );
  }

  if (person.userId === null) return seatGuest(tx, person, input);
  const { userId } = person;
  if (!input.mayRequest) {
    throw new AuthorizationError(
      "You cannot do that in this group. Ask its owner.",
      "noPermission",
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
        eq(participants.userId, userId),
      ),
    )
    .limit(1);
  const [asked] = await tx
    .select({ id: guestInvitations.id })
    .from(guestInvitations)
    .where(
      and(
        eq(guestInvitations.groupId, input.groupId),
        eq(guestInvitations.invitedUserId, userId),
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
      invitedUserId: userId,
    })
    .returning({ id: guestInvitations.id });

  const notificationIds = await recordSeatRequestNotification(tx, {
    groupId: input.groupId,
    groupName: input.groupName,
    invitationId: invitation.id,
    invitedUserId: userId,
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
 * A guest's place in one more group: their name and nothing else, not even
 * their address, exactly as if it had been typed — and the key that says whose
 * place it is.
 */
async function seatGuest(
  tx: Database,
  person: ResolvedPerson,
  input: Pick<
    Parameters<typeof seatKnownPerson>[1],
    "groupId" | "actor" | "createdAt"
  >,
): Promise<AddedPerson> {
  const [here] = await tx
    .select({ id: participants.id })
    .from(participants)
    .where(
      and(
        eq(participants.groupId, input.groupId),
        eq(guestKeyOf, person.guestKey),
        holdsAPlace,
      ),
    )
    .limit(1);
  if (here) {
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
      guestKey: person.guestKey,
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

  return {
    participantId: seat.id,
    displayName: person.displayName,
    invitationId: null,
    notificationIds: [],
  };
}

/**
 * Picking somebody on the People screen or in an entry's split.
 *
 * A guest needs only `manageParticipants`, as a typed name does. An account
 * holder needs the door as well: a request is a way into the group, and who is
 * let in is the owner's (`MEMBER_PERMISSIONS` in `lib/security/authorization`).
 */
export async function addKnownPerson(
  access: GroupAccess,
  handle: string,
  options: { db?: Database } = {},
): Promise<AddedPerson> {
  requirePermission(access, "manageParticipants");
  if (access.actor.kind !== "user") throw new AuthorizationError();
  const db = options.db ?? getDb();
  const readerUserId = access.actor.userId;

  return db.transaction((tx) =>
    seatKnownPerson(tx, {
      groupId: access.groupId,
      groupName: access.group.name,
      readerUserId,
      handle,
      mayRequest: access.permissions.manageInvitations,
      actor: {
        actorType: "user",
        actorUserId: readerUserId,
        actorParticipantId: access.participantId,
        actorLabel: access.actor.kind === "user" ? access.actor.name : "",
      },
    }),
  );
}

/** What the reader is told about somebody they picked. */
export interface PickedPerson {
  readonly participantId: string;
  readonly displayName: string;
  /** Whether an account was asked. A guest has none, so nobody was. */
  readonly asked: boolean;
}

/**
 * `addKnownPerson`, as both clients are answered: the ids of the request and
 * of its notifications stay on the server.
 *
 * The notification is deliberately not dispatched: the sweep pushes it once
 * the Undo beside this gesture has had its chance (see
 * `recordSeatRequestNotification`).
 */
export async function pickKnownPerson(
  access: GroupAccess,
  handle: string,
): Promise<PickedPerson> {
  const seat = await addKnownPerson(access, handle);
  return {
    participantId: seat.participantId,
    displayName: seat.displayName,
    asked: seat.invitationId !== null,
  };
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
    // A guest has no account to ask.
    if (!person?.userId) {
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

    // As in `seatKnownPerson`: the column wants a token, and nobody is ever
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
