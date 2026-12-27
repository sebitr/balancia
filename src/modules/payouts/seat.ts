import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { getDb, type Database } from "@/lib/db/client";
import {
  guestInvitations,
  guestSessions,
  participants,
  payoutAddresses,
  payoutMethods,
} from "@/lib/db/schema";
import {
  AuthorizationError,
  type GroupAccess,
} from "@/lib/security/authorization";
import { activityActorFrom, recordActivity } from "@/modules/activity/service";
import { sameAddress } from "./address";
import {
  getPayoutAddress,
  listPayoutMethods,
  replacePayoutMethods,
  savePayoutAddress,
  type PayoutAddressView,
  type PayoutMethodInput,
  type PayoutMethodView,
} from "./service";

/**
 * How a guest is paid back: the same details an account keeps, on the place
 * their personal link opens.
 *
 * Whoever holds a personal link acts as the person it was made for, and here
 * that means they can say which account the money goes to. So every change
 * writes a line in the group's Activity — that the details changed, and never
 * what they are or were — and the line is written in the same transaction, so
 * there is no change without one.
 *
 * The details live exactly as long as the place is a guest's. Everything that
 * ends that calls `dropSeatPayouts` while it holds the place's row, and every
 * write here takes the same row first and reads the session again under it, so
 * a save racing the end of a link either comes first and is cleared, or waits
 * and is refused. Replacing a link ends nothing: the same person gets a new
 * one, and what they wrote stays.
 *
 * Nor do they follow a guest picked from one group into another. The key that
 * says two places are one guest (`participants.guest_key`) is the word of
 * whoever picked them, and an IBAN needs better than that.
 */
async function changeSeatPayouts<T>(
  access: GroupAccess,
  options: { db?: Database },
  change: (
    tx: Database,
    owner: { readonly participantId: string },
  ) => Promise<{ readonly changed: boolean; readonly value: T }>,
): Promise<T> {
  const { actor } = access;
  // An account's details are the account's, and are written in its settings.
  if (actor.kind !== "guest") throw new AuthorizationError();
  const db = options.db ?? getDb();

  return db.transaction(async (tx) => {
    const [seat] = await tx
      .select({ id: participants.id })
      .from(participants)
      .where(
        and(
          eq(participants.id, actor.participantId),
          eq(participants.groupId, access.groupId),
          isNull(participants.userId),
          isNull(participants.removedAt),
        ),
      )
      .limit(1)
      .for("no key update");
    const [way] = await tx
      .select({ id: guestSessions.id })
      .from(guestSessions)
      .innerJoin(
        guestInvitations,
        eq(guestInvitations.id, guestSessions.invitationId),
      )
      .where(
        and(
          eq(guestSessions.id, actor.sessionId),
          eq(guestSessions.participantId, actor.participantId),
          isNull(guestSessions.revokedAt),
          isNull(guestInvitations.revokedAt),
        ),
      )
      .limit(1);
    if (!seat || !way) throw new AuthorizationError();

    const { changed, value } = await change(tx, { participantId: seat.id });
    if (changed) {
      await recordActivity(tx, {
        groupId: access.groupId,
        action: "participant.payouts_updated",
        entityType: "participant",
        entityId: seat.id,
        ...activityActorFrom(access),
      });
    }
    return value;
  });
}

export async function replaceSeatPayoutMethods(
  access: GroupAccess,
  entries: readonly PayoutMethodInput[],
  options: { db?: Database } = {},
): Promise<readonly PayoutMethodView[]> {
  return changeSeatPayouts(access, options, async (tx, owner) => {
    const before = await listPayoutMethods(owner, { db: tx });
    const value = await replacePayoutMethods(owner, entries, { db: tx });
    const changed =
      before.length !== value.length ||
      before.some(
        (entry, index) =>
          entry.method !== value[index]?.method ||
          entry.detail !== value[index]?.detail,
      );
    return { changed, value };
  });
}

export async function saveSeatPayoutAddress(
  access: GroupAccess,
  address: PayoutAddressView | null,
  options: { db?: Database } = {},
): Promise<void> {
  await changeSeatPayouts(access, options, async (tx, owner) => {
    const before = await getPayoutAddress(owner, { db: tx });
    await savePayoutAddress(owner, address, { db: tx });
    const after = await getPayoutAddress(owner, { db: tx });
    const changed =
      before === null || after === null
        ? before !== after
        : !sameAddress(before, after);
    return { changed, value: undefined };
  });
}

/**
 * Which of a group's places have saved how to be paid back: that they have,
 * and nothing of what it says.
 *
 * For whoever can end a guest's access, which deletes it for good and so is
 * asked about first.
 */
export async function seatsWithPayouts(
  groupId: string,
  options: { db?: Database } = {},
): Promise<ReadonlySet<string>> {
  const db = options.db ?? getDb();
  const placesIn = (table: typeof payoutMethods | typeof payoutAddresses) =>
    db
      .selectDistinct({ id: participants.id })
      .from(table)
      .innerJoin(participants, eq(participants.id, table.participantId))
      .where(eq(participants.groupId, groupId));
  const [methods, addresses] = await Promise.all([
    placesIn(payoutMethods),
    placesIn(payoutAddresses),
  ]);
  return new Set([...methods, ...addresses].map((row) => row.id));
}

/**
 * The same, as far as this reader may know it: nothing for somebody who can
 * end nobody's access, and nothing for an API key, which is told about nobody's
 * payout details (`modules/api-tokens/scope.ts`).
 */
export async function seatsWithPayoutsFor(
  access: GroupAccess,
  options: { db?: Database } = {},
): Promise<ReadonlySet<string>> {
  const { actor, permissions } = access;
  if (actor.kind !== "user" || actor.viaApiToken) return new Set();
  return permissions.manageInvitations || permissions.removeParticipants
    ? seatsWithPayouts(access.groupId, options)
    : new Set();
}

/**
 * Forgets how a place was paid back, because it is no longer that guest's.
 *
 * Called inside the caller's transaction, holding the place's row.
 */
export async function dropSeatPayouts(
  tx: Database,
  participantId: string,
): Promise<void> {
  await tx
    .delete(payoutMethods)
    .where(eq(payoutMethods.participantId, participantId));
  await tx
    .delete(payoutAddresses)
    .where(eq(payoutAddresses.participantId, participantId));
}

/**
 * Hands a place's details to the account that is claiming it, when the
 * account has none of its own.
 *
 * Only for a claim made with the guest's own session, which is the one that
 * proves the person signing in is the person who typed them. A place picked
 * off the group link's list, or offered by an owner, may have been somebody
 * else's until a moment ago, and their IBAN must not land on an account whose
 * details every group it is in is shown.
 *
 * Copies, and leaves the place's own to `dropSeatPayouts`.
 */
export async function adoptSeatPayouts(
  tx: Database,
  participantId: string,
  userId: string,
): Promise<void> {
  const own = await listPayoutMethods({ userId }, { db: tx });
  if (own.length > 0) return;
  const seat = { participantId };
  const methods = await listPayoutMethods(seat, { db: tx });
  if (methods.length === 0) return;

  await tx
    .insert(payoutMethods)
    .values(methods.map((entry, position) => ({ userId, position, ...entry })))
    .onConflictDoNothing();
  const address = await getPayoutAddress(seat, { db: tx });
  if (address) {
    await tx
      .insert(payoutAddresses)
      .values({ userId, ...address })
      .onConflictDoNothing();
  }
}
