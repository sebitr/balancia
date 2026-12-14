import "server-only";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { getDb, type Database } from "@/lib/db/client";
import {
  expensePayers,
  expenseShares,
  expenses,
  participants,
} from "@/lib/db/schema";
import { logger } from "@/lib/logger";
import {
  resolveGuestSessions,
  type HeldGuestSessionContext,
} from "@/lib/security/guest-session";
import {
  clearGuestOffer,
  readGuestTokens,
  writeGuestSessions,
} from "@/modules/auth/cookies";
import { listDeviceGroups, type DeviceGroupView } from "./device";
import { claimGuestSessions, type SeatClaimOutcome } from "./service";

/**
 * "Bring your groups into your account": the checklist an account is shown
 * after signing in on a device that holds guest seats, boards B1–B4 of the
 * people-across-groups design.
 *
 * Two halves, and nothing written by the first. `listBringableSeats` draws the
 * list — every seat the device holds, with what would move — and
 * `bringSeatsIntoAccount` links the ones the reader ticked, after re-reading
 * the cookie. Both read the seats from this browser's own guest cookie and
 * from nowhere else: holding the link is the proof of a seat (§3 rule 3).
 */

/**
 * One row of the checklist.
 *
 * The group, the seat's name in it, where the seat stands in each currency —
 * never a total across them — and how many live expenses it takes part in.
 * `alreadyAs` is the name the reader's *own account* already has in that
 * group, when it has one: such a seat cannot come in (two seats in one group
 * are never merged here), and the row says why, in the reader's own words.
 * No account id is in it, the reader's included.
 */
export interface BringableSeat extends Pick<
  DeviceGroupView,
  "groupId" | "name" | "icon" | "iconColor" | "seatName" | "positions"
> {
  readonly expenseCount: number;
  readonly alreadyAs: string | null;
}

/**
 * Every seat this device holds, as the checklist shows it, in the device's
 * order. Reads only.
 */
export async function listBringableSeats(
  userId: string,
  options: { db?: Database } = {},
): Promise<BringableSeat[]> {
  const held = await resolveGuestSessions(await readGuestTokens(), options);
  return describeSeats(userId, held, options);
}

async function describeSeats(
  userId: string,
  held: readonly HeldGuestSessionContext[],
  options: { db?: Database },
): Promise<BringableSeat[]> {
  if (held.length === 0) return [];
  const db = options.db ?? getDb();
  const groupIds = held.map((session) => session.groupId);
  const seatIds = held.map((session) => session.context.participantId);

  const [groups, ownSeats, counts] = await Promise.all([
    listDeviceGroups(held, { db }),
    /*
     * The same question `claimGuestSessions` asks before it links anything —
     * a participant row in that group with this account on it, removed or
     * not — so the row is disabled exactly when Confirm would be a conflict.
     */
    db
      .select({
        groupId: participants.groupId,
        displayName: participants.displayName,
      })
      .from(participants)
      .where(
        and(
          inArray(participants.groupId, groupIds),
          eq(participants.userId, userId),
        ),
      ),
    db
      .select({
        participantId: participants.id,
        total: sql<number>`count(distinct ${expenses.id})::int`,
      })
      .from(participants)
      .innerJoin(expenses, eq(expenses.groupId, participants.groupId))
      .where(
        and(
          inArray(participants.id, seatIds),
          isNull(expenses.deletedAt),
          or(
            sql`exists (select 1 from ${expenseShares} where ${expenseShares.expenseId} = ${expenses.id} and ${expenseShares.participantId} = ${participants.id})`,
            sql`exists (select 1 from ${expensePayers} where ${expensePayers.expenseId} = ${expenses.id} and ${expensePayers.participantId} = ${participants.id})`,
          ),
        ),
      )
      .groupBy(participants.id),
  ]);

  const alreadyAs = new Map(
    ownSeats.map((row) => [row.groupId, row.displayName]),
  );
  const countOf = new Map(counts.map((row) => [row.participantId, row.total]));
  const seatOf = new Map(
    held.map((session) => [session.groupId, session.context.participantId]),
  );

  return groups.map((group) => ({
    groupId: group.groupId,
    name: group.name,
    icon: group.icon,
    iconColor: group.iconColor,
    seatName: group.seatName,
    positions: group.positions,
    expenseCount: countOf.get(seatOf.get(group.groupId) ?? "") ?? 0,
    alreadyAs: alreadyAs.get(group.groupId) ?? null,
  }));
}

/**
 * Confirm: links the ticked seats to the account, one outcome per seat.
 *
 * The group ids are the reader's ticks and nothing more. The seats are the
 * ones this browser's cookie holds, resolved again now (`claimGuestSessions`),
 * so an id the device holds no live session for claims nothing. Afterwards
 * the cookie keeps exactly the seats still worth holding: a claimed seat's
 * session is retired with its link and a dead one opens nothing, so both
 * leave; an unticked seat stays, and so does one that met a conflict, so that
 * signing out still returns the reader to it as a guest.
 */
export async function bringSeatsIntoAccount(
  userId: string,
  groupIds: readonly string[],
): Promise<SeatClaimOutcome[]> {
  const tokens = await readGuestTokens();
  const outcomes = await claimGuestSessions(userId, tokens, groupIds);
  await writeGuestSessions(await resolveGuestSessions(tokens));
  await clearGuestOffer();
  const claimed = outcomes.filter((outcome) => outcome.status === "claimed");
  if (claimed.length > 0) {
    logger.info({ count: claimed.length }, "Guest seats brought into account");
  }
  return outcomes;
}
