import "server-only";
import { inArray, isNull, and } from "drizzle-orm";
import { z } from "zod";
import { avatarHue } from "@/components/ui/avatar-hue";
import { getDb, type Database } from "@/lib/db/client";
import { participants } from "@/lib/db/schema";
import {
  absMoney,
  addMoney,
  compareMoney,
  isPositive,
  isZero,
  zero,
  type Money,
} from "@/modules/currencies/money";
import { faceKeyOf } from "@/modules/groups/face-hues";
import { listGroupsForUser, type GroupSummary } from "@/modules/groups/service";
import {
  readPositions,
  type CurrencyTotal,
  type GroupPosition,
  type HomeOverview,
} from "./overview";

/**
 * The same balances, by person instead of by group: "what do Grace and I owe
 * each other, everywhere?" (`docs/design/people-across-groups.md` §12).
 *
 * No figure is worked out here. What passes between two people in a group is
 * that group's own settle-up plan, read off `GroupPosition.settleWith`, and
 * this file only gathers those lines under the person they are about.
 *
 * ## Who is one person
 *
 * A participant belongs to one group, so something has to say that two of them
 * are the same human, and there are two things that do:
 *
 *  - **The account behind them.** An account is one person everywhere.
 *  - **`guestKey`**, for a guest somebody picked from another of their groups.
 *    Once one account has taken one of that guest's places, the others are
 *    shown with it, as `listKnownPeople` already offers them. Two accounts on
 *    one key means somebody took a place that was not theirs, and then nothing
 *    says whose the rest are: they stand alone.
 *
 * Never a name, and never an address. Two guests called Ben are two rows.
 *
 * Gathering is for reading only: nothing is written, no place is attached to
 * an account, and every line is one the reader can already see in its group.
 *
 * ## What is added together
 *
 * One person's lines in one currency. Never two currencies. And both
 * directions are kept, not only their difference: a repayment is made inside
 * one group, so CHF 30 each way is two repayments to make and not a square
 * account. A screen may show the difference; it may not call it settled.
 */

/** One participant row, with what says who it is. Never leaves the server. */
export interface PersonSeat {
  readonly id: string;
  readonly groupId: string;
  readonly name: string;
  readonly userId: string | null;
  readonly guestKey: string | null;
  readonly removedAt: Date | null;
  readonly createdAt: Date;
}

/** One person's place in one group the reader is in too. */
export interface PersonPlace {
  readonly group: GroupSummary;
  readonly participantId: string;
  /** What this group calls them, which another group may not. */
  readonly name: string;
  /** They left the group with something still open. */
  readonly left: boolean;
  /**
   * What passes between the two here, one per currency, signed from the
   * reader's side: positive is what this person pays the reader.
   */
  readonly amounts: readonly Money[];
}

export interface PersonPosition {
  /**
   * The id of one of their places, which is what an address names them by.
   * Never the account's: no other person's account id reaches the browser.
   */
  readonly handle: string;
  readonly name: string;
  readonly hue: number;
  /** No account behind any of their places. */
  readonly guest: boolean;
  /** Open groups the two share, by name. */
  readonly places: readonly PersonPlace[];
  /** Archived groups the two share, whose figures are never read. */
  readonly archived: readonly PersonPlace[];
  /**
   * Each open currency, both directions kept. What the reader owes comes
   * first, then the reader's display currency, then by code.
   */
  readonly totals: readonly CurrencyTotal[];
}

export interface PeopleBuckets {
  /** The reader owes them something in at least one group. */
  readonly needsYou: readonly PersonPosition[];
  readonly owesYou: readonly PersonPosition[];
  /** Nothing open with them in any group. */
  readonly square: readonly PersonPosition[];
}

const keyOf = (seat: PersonSeat) => seat.guestKey ?? seat.id;

/**
 * Which person each seat is, as a string that is only ever compared.
 *
 * Reads every seat before naming any, because whether a guest place goes with
 * an account is a question about the other places under its key.
 */
function identify(
  seats: readonly PersonSeat[],
  readerUserId: string,
): (seat: PersonSeat) => string {
  const accounts = new Map<string, Set<string>>();
  for (const seat of seats) {
    if (seat.userId === null) continue;
    const taken = accounts.get(keyOf(seat)) ?? new Set();
    accounts.set(keyOf(seat), taken.add(seat.userId));
  }

  return (seat) => {
    if (seat.userId !== null) return `account:${seat.userId}`;
    const taken = [...(accounts.get(keyOf(seat)) ?? [])];
    // A guest place under the reader's own key is still owed, or owing, on
    // the group's books. It stays a line of its own rather than vanishing.
    return taken.length === 1 && taken[0] !== readerUserId
      ? `account:${taken[0]}`
      : `guest:${keyOf(seat)}`;
  };
}

/** Still in the group first, then the newest. */
function byStanding(a: PersonSeat, b: PersonSeat): number {
  return (
    Number(a.removedAt !== null) - Number(b.removedAt !== null) ||
    b.createdAt.getTime() - a.createdAt.getTime() ||
    a.id.localeCompare(b.id)
  );
}

/**
 * Places by the name of their group, and by nothing that moves.
 *
 * Not by amount, and not by which group was touched last: recording a
 * repayment changes both, and the row under the reader's finger would become
 * another group's at the moment they press the next button.
 */
function byGroupName(a: PersonPlace, b: PersonPlace): number {
  return (
    a.group.name.localeCompare(b.group.name) ||
    a.participantId.localeCompare(b.participantId)
  );
}

function totalsOf(
  places: readonly PersonPlace[],
  displayCurrency: string | null,
): CurrencyTotal[] {
  const totals = new Map<string, CurrencyTotal>();
  for (const amount of places.flatMap((place) => place.amounts)) {
    const { currency } = amount;
    const running = totals.get(currency) ?? {
      currency,
      owedToYou: zero(currency),
      youOwe: zero(currency),
    };
    totals.set(
      currency,
      isPositive(amount)
        ? { ...running, owedToYou: addMoney(running.owedToYou, amount) }
        : { ...running, youOwe: addMoney(running.youOwe, absMoney(amount)) },
    );
  }

  const owing = (total: CurrencyTotal) =>
    compareMoney(total.youOwe, total.owedToYou) > 0 ? 0 : 1;
  return [...totals.values()].sort(
    (a, b) =>
      owing(a) - owing(b) ||
      currencyRank(a.currency, displayCurrency) -
        currencyRank(b.currency, displayCurrency) ||
      a.currency.localeCompare(b.currency),
  );
}

const currencyRank = (currency: string, displayCurrency: string | null) =>
  currency === displayCurrency ? 0 : 1;

/**
 * Everybody in `seats` but the reader, each once, with every place they hold.
 *
 * Pure. `positions` and `seats` are the reader's groups and nobody else's; the
 * loaders below are what see to that.
 */
export function peopleOf(
  positions: readonly GroupPosition[],
  seats: readonly PersonSeat[],
  readerUserId: string,
  displayCurrency: string | null = null,
): PersonPosition[] {
  const positionOf = new Map(
    positions.map((position) => [position.group.id, position]),
  );
  const personOf = identify(seats, readerUserId);

  const bySeat = new Map<string, PersonSeat[]>();
  for (const seat of seats) {
    if (seat.userId === readerUserId) continue;
    const position = positionOf.get(seat.groupId);
    if (!position || position.group.participantId === seat.id) continue;
    // Somebody who left stays only while the two have something to settle.
    if (
      seat.removedAt !== null &&
      !position.settleWith.some((line) => line.participantId === seat.id)
    ) {
      continue;
    }
    const person = personOf(seat);
    bySeat.set(person, [...(bySeat.get(person) ?? []), seat]);
  }

  return [...bySeat.values()].map((unsorted) => {
    const held = [...unsorted].sort(byStanding);
    const face = held[0]!;
    const account = held.find((seat) => seat.userId !== null)?.userId ?? null;

    const places = held
      .map((seat): PersonPlace => {
        const { group, settleWith } = positionOf.get(seat.groupId)!;
        return {
          group,
          participantId: seat.id,
          name: seat.name,
          left: seat.removedAt !== null,
          amounts: settleWith
            .filter((line) => line.participantId === seat.id)
            .map((line) => line.amount)
            .filter((amount) => !isZero(amount)),
        };
      })
      .sort(byGroupName);
    const open = places.filter((place) => place.group.archivedAt === null);

    return {
      handle: face.id,
      name: face.name,
      hue: avatarHue(faceKeyOf({ id: face.id, userId: account })),
      guest: account === null,
      places: open,
      archived: places.filter((place) => place.group.archivedAt !== null),
      totals: totalsOf(open, displayCurrency),
    };
  });
}

/**
 * People ranked as Home ranks groups: whoever the reader owes, whoever owes
 * them, then everybody square.
 *
 * Owing in one group is enough for "needs you", even where the person owes
 * more back: that repayment is still the reader's to make.
 *
 * Largest first, one currency at a time and the display currency first. A
 * rate would let every person be ranked against every other, but a list that
 * shows no converted figure should not be in an order only one explains.
 */
export function bucketPeople(
  people: readonly PersonPosition[],
  displayCurrency: string | null,
): PeopleBuckets {
  const byName = (a: PersonPosition, b: PersonPosition) =>
    a.name.localeCompare(b.name) || a.handle.localeCompare(b.handle);

  const rank =
    (side: "youOwe" | "owedToYou") =>
    (a: PersonPosition, b: PersonPosition): number => {
      // The first currency with something on this side, which is there for
      // everybody in the bucket.
      const lead = (person: PersonPosition) =>
        person.totals.find((total) => !isZero(total[side]))!;
      const one = lead(a);
      const two = lead(b);
      return (
        currencyRank(one.currency, displayCurrency) -
          currencyRank(two.currency, displayCurrency) ||
        one.currency.localeCompare(two.currency) ||
        compareMoney(two[side], one[side]) ||
        byName(a, b)
      );
    };

  const owes = (person: PersonPosition) =>
    person.totals.some((total) => !isZero(total.youOwe));
  return {
    needsYou: people.filter(owes).sort(rank("youOwe")),
    owesYou: people
      .filter((person) => person.totals.length > 0 && !owes(person))
      .sort(rank("owedToYou")),
    square: people.filter((person) => person.totals.length === 0).sort(byName),
  };
}

/**
 * Every place in `groupIds`. A place folded into another is left out: what it
 * held is on the place that kept it.
 */
async function readSeats(
  db: Database,
  groupIds: readonly string[],
): Promise<PersonSeat[]> {
  if (groupIds.length === 0) return [];
  return db
    .select({
      id: participants.id,
      groupId: participants.groupId,
      name: participants.displayName,
      userId: participants.userId,
      guestKey: participants.guestKey,
      removedAt: participants.removedAt,
      createdAt: participants.createdAt,
    })
    .from(participants)
    .where(
      and(
        inArray(participants.groupId, [...groupIds]),
        isNull(participants.mergedIntoId),
      ),
    );
}

/**
 * Home's groups, as people.
 *
 * Built from the overview Home has already loaded, so the two views of one
 * screen cannot disagree and the second costs one query. Archived groups are
 * left out, as they are left out of the total above the list.
 */
export async function loadPeople(
  userId: string,
  overview: HomeOverview,
  options: { db?: Database } = {},
): Promise<PeopleBuckets> {
  const { needsYou, youAreOwed, settled } = overview.buckets;
  const positions = [...needsYou, ...youAreOwed, ...settled];
  const seats = await readSeats(
    options.db ?? getDb(),
    positions.map((position) => position.group.id),
  );
  return bucketPeople(
    peopleOf(positions, seats, userId, overview.displayCurrency),
    overview.displayCurrency,
  );
}

/**
 * One person, by the id of any place of theirs in a group the reader is in.
 *
 * Null for everything else: an id that is not one, somebody in a group the
 * reader is not in, the reader's own place, and somebody who left everywhere
 * with nothing open. Only the groups the two share have their books read.
 */
export async function loadPerson(
  userId: string,
  handle: string,
  options: { displayCurrency?: string | null; db?: Database } = {},
): Promise<PersonPosition | null> {
  if (!z.uuid().safeParse(handle).success) return null;
  const db = options.db ?? getDb();

  const groups = await listGroupsForUser(userId, { db });
  const seats = await readSeats(
    db,
    groups.map((group) => group.id),
  );
  const named = seats.find((seat) => seat.id === handle);
  if (!named) return null;

  const personOf = identify(seats, userId);
  const theirs = seats.filter((seat) => personOf(seat) === personOf(named));
  const shared = new Set(theirs.map((seat) => seat.groupId));
  const positions = await readPositions(
    groups.filter((group) => shared.has(group.id)),
    options.db,
  );

  const people = peopleOf(
    positions,
    theirs,
    userId,
    options.displayCurrency ?? null,
  );
  return people[0] ?? null;
}
