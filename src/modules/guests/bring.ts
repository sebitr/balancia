import "server-only";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { getDb, type Database } from "@/lib/db/client";
import {
  expensePayers,
  expenseShares,
  expenses,
  groups as groupsTable,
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
import { loadGroupOverview } from "@/modules/groups/overview";
import { isGroupIcon, isGroupIconColor } from "@/modules/groups/icons";
import { listDeviceGroups, type DeviceGroupView } from "./device";
import {
  findSeatsByAddress,
  linkSeatsFoundByAddress,
  type AddressSeat,
} from "./found-by-address";
import { claimGuestSessions, type SeatClaimOutcome } from "./service";

/**
 * "Bring your groups into your account": the checklist an account is shown
 * after signing in on a device that holds guest seats, boards B1–B4 of the
 * people-across-groups design.
 *
 * Two halves, and nothing written by the first. `listBringableSeats` draws the
 * list — every seat the device holds, with what would move — and
 * `bringSeatsIntoAccount` links the ones the reader ticked, after re-reading
 * the cookie. Both read the seats from this browser's own guest cookie:
 * holding the link is the proof of a seat (§3 rule 3).
 *
 * The one other proof the checklist accepts is the account's own verified
 * address, written on a guest seat by whoever added it (board D1). Those rows
 * come from `found-by-address.ts`, are marked as found that way rather than
 * on this device, and are asked again from the address — never from anything
 * the browser sends — when Confirm links them.
 */

/**
 * One row of the checklist.
 *
 * The group, the seat's name in it, where the seat stands in each currency —
 * never a total across them — and how many live expenses it takes part in.
 * `alreadyAs` is the name the reader's *own account* already has in that
 * group, when it has one: such a seat cannot come in (two seats in one group
 * are never merged here), and the row says why, in the reader's own words.
 * No account id is in it, the reader's included, and no seat id either: a
 * row is named by its group, which is all a tick ever sends.
 *
 * `found` says why the row is there. `device`: this browser holds the seat's
 * link. `address`: somebody added the reader's verified address to a seat
 * with no account, in a group the device holds nothing for (D1). The two are
 * never the same group, so a group id names one row.
 */
export interface BringableSeat extends Pick<
  DeviceGroupView,
  "groupId" | "name" | "icon" | "iconColor" | "seatName" | "positions"
> {
  readonly expenseCount: number;
  readonly alreadyAs: string | null;
  readonly found: "device" | "address";
}

/**
 * Every seat this device holds, as the checklist shows it, in the device's
 * order; then the places found by the account's verified address. Reads only.
 */
export async function listBringableSeats(
  userId: string,
  options: { db?: Database } = {},
): Promise<BringableSeat[]> {
  const held = await resolveGuestSessions(await readGuestTokens(), options);
  const found = await findSeatsByAddress(userId, {
    ...options,
    // The device's own seat in a group is the one its link proves; another
    // seat there carrying the address is not offered beside it.
    except: held.map((session) => session.groupId),
  });
  return describeSeats(userId, held, found, options);
}

/**
 * Whether there is anything for the checklist to show this account on this
 * browser: a seat the device holds, or one its verified address finds.
 */
export async function hasBringableSeats(
  userId: string,
  options: { db?: Database } = {},
): Promise<boolean> {
  const held = await resolveGuestSessions(await readGuestTokens(), options);
  if (held.length > 0) return true;
  return (await findSeatsByAddress(userId, options)).length > 0;
}

/** The place's group and balance, as `listDeviceGroups` draws a held seat. */
async function describeAddressSeats(
  found: readonly AddressSeat[],
  db: Database,
): Promise<DeviceGroupView[]> {
  if (found.length === 0) return [];
  const rows = await db
    .select({
      id: groupsTable.id,
      name: groupsTable.name,
      currencyMode: groupsTable.currencyMode,
      baseCurrency: groupsTable.baseCurrency,
      timezone: groupsTable.timezone,
      archivedAt: groupsTable.archivedAt,
      icon: groupsTable.icon,
      iconColor: groupsTable.iconColor,
    })
    .from(groupsTable)
    .where(
      inArray(
        groupsTable.id,
        found.map((seat) => seat.groupId),
      ),
    );
  const byId = new Map(rows.map((row) => [row.id, row]));

  const views = await Promise.all(
    found.map(async (seat) => {
      const group = byId.get(seat.groupId);
      if (!group) return null;
      const { icon, iconColor, ...rest } = group;
      // Read as that seat, for that seat's own position: the figures the
      // account would see on the group's screen once the place is theirs.
      const overview = await loadGroupOverview(
        { groupId: group.id, group: rest, participantId: seat.participantId },
        { db },
      );
      return {
        groupId: group.id,
        name: group.name,
        icon: isGroupIcon(icon) ? icon : null,
        iconColor: isGroupIconColor(iconColor) ? iconColor : null,
        seatName: seat.displayName,
        participantCount: overview.participantCount,
        positions: overview.positions
          .filter((position) => position.amount !== 0n)
          .map((position) => ({
            currency: position.currency,
            minorUnits: position.amount.toString(),
          })),
      } satisfies DeviceGroupView;
    }),
  );
  return views.filter((view) => view !== null);
}

async function describeSeats(
  userId: string,
  held: readonly HeldGuestSessionContext[],
  found: readonly AddressSeat[],
  options: { db?: Database },
): Promise<BringableSeat[]> {
  if (held.length === 0 && found.length === 0) return [];
  const db = options.db ?? getDb();
  const groupIds = held.map((session) => session.groupId);
  const seatIds = [
    ...held.map((session) => session.context.participantId),
    ...found.map((seat) => seat.participantId),
  ];

  const [groups, addressGroups, ownSeats, counts] = await Promise.all([
    listDeviceGroups(held, { db }),
    describeAddressSeats(found, db),
    /*
     * The same question `claimGuestSessions` asks before it links anything —
     * a participant row in that group with this account on it, removed or
     * not — so the row is disabled exactly when Confirm would be a conflict.
     */
    groupIds.length === 0
      ? Promise.resolve([])
      : db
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
  const seatOf = new Map([
    ...held.map(
      (session) => [session.groupId, session.context.participantId] as const,
    ),
    ...found.map((seat) => [seat.groupId, seat.participantId] as const),
  ]);

  const row =
    (found: BringableSeat["found"]) =>
    (group: DeviceGroupView): BringableSeat => ({
      groupId: group.groupId,
      name: group.name,
      icon: group.icon,
      iconColor: group.iconColor,
      seatName: group.seatName,
      positions: group.positions,
      expenseCount: countOf.get(seatOf.get(group.groupId) ?? "") ?? 0,
      // A place found by address is never offered where the account already
      // is, so only the device's rows can be held shut.
      alreadyAs:
        found === "device" ? (alreadyAs.get(group.groupId) ?? null) : null,
      found,
    });

  return [...groups.map(row("device")), ...addressGroups.map(row("address"))];
}

/**
 * Confirm: links the ticked seats to the account, one outcome per seat.
 *
 * The group ids are the reader's ticks and nothing more. The seats are the
 * ones this browser's cookie holds, resolved again now (`claimGuestSessions`),
 * so an id the device holds no live session for claims nothing — except the
 * account's verified address finds a place in that group, which is then
 * linked on that evidence instead, asked again now
 * (`linkSeatsFoundByAddress`). A tick naming neither links nothing. Afterwards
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
  const onDevice = await claimGuestSessions(userId, tokens, groupIds);
  const notHeld = onDevice
    .filter((outcome) => outcome.status === "gone")
    .map((outcome) => outcome.groupId);
  const byAddress = new Map(
    (await linkSeatsFoundByAddress(userId, notHeld)).map((outcome) => [
      outcome.groupId,
      outcome,
    ]),
  );
  const outcomes = onDevice.map(
    (outcome) => byAddress.get(outcome.groupId) ?? outcome,
  );
  await writeGuestSessions(await resolveGuestSessions(tokens));
  await clearGuestOffer();
  const claimed = outcomes.filter((outcome) => outcome.status === "claimed");
  if (claimed.length > 0) {
    logger.info({ count: claimed.length }, "Guest seats brought into account");
  }
  return outcomes;
}
