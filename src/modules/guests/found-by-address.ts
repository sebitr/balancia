import "server-only";
import { and, eq, inArray, isNotNull, isNull, not, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Database } from "@/lib/db/client";
import { groups, participants, users } from "@/lib/db/schema";
import { normalizeEmail } from "@/modules/auth/service";
import { claimMember, reservedForCreator } from "@/modules/join/service";
import type { SeatClaimOutcome } from "./service";

/**
 * "We found you in 2 other groups": guest places somebody added with the
 * reader's own address, offered in the same checklist as the device's seats
 * (board D1 of `docs/design/people-across-groups.md`).
 *
 * The address is the whole of the evidence, so it has to be one the account
 * has proved. A seat is found here only when
 *
 *  - the account's address is **verified** (`users.emailVerifiedAt`). An
 *    instance without a mail server verifies nobody's password sign-up, and
 *    on one of those this finds nothing: anybody can register any address
 *    there, and an address typed by a stranger is not a way into somebody
 *    else's history;
 *  - the seat's stored address is that address, compared as `normalizeEmail`
 *    writes it — trimmed and lower-cased — since a person typing it into a
 *    group writes it however they like;
 *  - the seat has no account on it, is still in the group, and the group is
 *    open. A seat an ownerless group keeps for its creator is left out: that
 *    one is claimed from the creator's own device, where it makes an owner
 *    (`reservedForCreator`);
 *  - the account has no place of its own in that group, removed or not. Two
 *    places for one person in a group is a merge, which is
 *    `todo/next/merge-guest-on-invite.md` and never done here;
 *  - and it is the only such seat in its group. Two places carrying the same
 *    address in one group are a question only the group can answer, so
 *    neither is offered.
 *
 * Listing reads only. Nothing is linked until the reader ticks a row and
 * presses Confirm, and then every one of those conditions is asked again, in
 * the transaction that links, of the group the tick named — never of a seat
 * id the browser sent, because none is sent.
 */

const groupIdSchema = z.uuid();

/** One place found by address. Server-side only: it carries a seat id. */
export interface AddressSeat {
  readonly groupId: string;
  readonly participantId: string;
  readonly displayName: string;
}

/** The account's address, when it is one the account has proved. */
async function verifiedAddress(
  db: Database,
  userId: string,
  lock: boolean,
): Promise<string | null> {
  const query = db
    .select({ email: users.email, verifiedAt: users.emailVerifiedAt })
    .from(users)
    .where(and(eq(users.id, userId), isNull(users.disabledAt)))
    .limit(1);
  // Held for the length of a link, so the address cannot change under it.
  const [row] = lock ? await query.for("share") : await query;
  if (!row || row.verifiedAt === null) return null;
  return normalizeEmail(row.email);
}

async function candidates(
  db: Database,
  userId: string,
  address: string,
  options: { groupIds?: readonly string[]; lock?: boolean },
): Promise<AddressSeat[]> {
  const conditions = [
    sql`lower(btrim(${participants.email})) = ${address}`,
    isNotNull(participants.email),
    isNull(participants.userId),
    isNull(participants.removedAt),
    isNull(groups.archivedAt),
    not(reservedForCreator()),
    sql`NOT EXISTS (
      SELECT 1 FROM ${participants} AS mine
      WHERE mine.group_id = ${participants.groupId}
        AND mine.user_id = ${userId}
    )`,
  ];
  if (options.groupIds) {
    if (options.groupIds.length === 0) return [];
    conditions.push(inArray(participants.groupId, [...options.groupIds]));
  }

  const query = db
    .select({
      groupId: participants.groupId,
      participantId: participants.id,
      displayName: participants.displayName,
    })
    .from(participants)
    .innerJoin(groups, eq(groups.id, participants.groupId))
    .where(and(...conditions))
    .orderBy(participants.createdAt);
  const rows = options.lock
    ? await query.for("update", { of: participants })
    : await query;

  const perGroup = new Map<string, AddressSeat[]>();
  for (const row of rows) {
    perGroup.set(row.groupId, [...(perGroup.get(row.groupId) ?? []), row]);
  }
  return [...perGroup.values()].flatMap((seats) =>
    seats.length === 1 ? seats : [],
  );
}

/**
 * Every place the account's verified address finds, oldest first. Empty for
 * an account whose address is not verified.
 */
export async function findSeatsByAddress(
  userId: string,
  options: { db?: Database; except?: readonly string[] } = {},
): Promise<AddressSeat[]> {
  const db = options.db ?? getDb();
  const address = await verifiedAddress(db, userId, false);
  if (!address) return [];
  const except = new Set(options.except ?? []);
  const found = await candidates(db, userId, address, {});
  return found.filter((seat) => !except.has(seat.groupId));
}

/**
 * Confirm, for the rows found by address: links the place in each ticked
 * group, one outcome per group.
 *
 * The group id is the reader's tick and nothing more. Inside each group's own
 * transaction the address is read again, verified, and matched again against
 * the seat, locked, so an account that lost its verification, changed its
 * address, or met a seat whose address was edited in the meantime links
 * nothing (`gone`). An account that has a place in that group by now is a
 * `conflict`, as on the device's rows. The link itself is the join flow's
 * (`claimMember`), which retires the seat's personal link and every guest
 * session spent from it in the same transaction.
 */
export async function linkSeatsFoundByAddress(
  userId: string,
  groupIds: readonly string[],
  options: { db?: Database; now?: Date } = {},
): Promise<SeatClaimOutcome[]> {
  const db = options.db ?? getDb();
  const outcomes: SeatClaimOutcome[] = [];
  for (const groupId of new Set(groupIds)) {
    // Not a group id at all: nothing to ask the database about.
    if (!groupIdSchema.safeParse(groupId).success) {
      outcomes.push({ status: "gone", groupId });
      continue;
    }
    const outcome = await db.transaction(async (tx) => {
      const address = await verifiedAddress(tx, userId, true);
      const [seat] = address
        ? await candidates(tx, userId, address, {
            groupIds: [groupId],
            lock: true,
          })
        : [];
      if (!seat) {
        const [mine] = await tx
          .select({ id: participants.id })
          .from(participants)
          .where(
            and(
              eq(participants.groupId, groupId),
              eq(participants.userId, userId),
            ),
          )
          .limit(1);
        return mine ? ("conflict" as const) : ("gone" as const);
      }
      const joined = await claimMember(
        { groupId, participantId: seat.participantId, userId },
        { db: tx, now: options.now, via: "address" },
      );
      if (joined.status === "joined") return "claimed" as const;
      return joined.status === "already-member"
        ? ("conflict" as const)
        : ("gone" as const);
    });
    outcomes.push({ status: outcome, groupId });
  }
  return outcomes;
}
