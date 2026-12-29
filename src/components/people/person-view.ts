import type { PersonPlace, PersonPosition } from "@/modules/balances/people";
import { toneFor, type BalanceTone } from "@/components/money/balance-tone";
import {
  isGroupIcon,
  isGroupIconColor,
  type GroupIcon,
  type GroupIconColor,
} from "@/modules/groups/icons";

/**
 * One person as the screens draw them: plain values a client component can be
 * handed, amounts as strings of minor units.
 */

export interface PersonTotalView {
  readonly currency: string;
  /** What they pay the reader, over every group, as a magnitude. */
  readonly owedToYou: string;
  /** What the reader pays them, the same way. */
  readonly youOwe: string;
  /** The groups each side is made of, one name per repayment. */
  readonly owedIn: readonly string[];
  readonly oweIn: readonly string[];
}

export interface PersonRowView {
  readonly handle: string;
  readonly name: string;
  readonly hue: number;
  readonly guest: boolean;
  /** Open groups the two share. */
  readonly groups: readonly string[];
  readonly totals: readonly PersonTotalView[];
}

export interface PlaceView {
  readonly groupId: string;
  readonly groupName: string;
  readonly icon: GroupIcon | null;
  readonly iconColor: GroupIconColor | null;
  /** The reader's own place in this group. */
  readonly selfId: string;
  readonly participantId: string;
  readonly name: string;
  readonly left: boolean;
  /** Signed from the reader's side: positive is what they pay the reader. */
  readonly amounts: readonly { minorUnits: string; currency: string }[];
}

/** What a total has to say, worked out once for every place that says it. */
export interface TotalReading {
  readonly tone: BalanceTone;
  /** The difference between the two sides, as a magnitude. */
  readonly net: string;
  /**
   * Repayments run both ways in this currency. Then `net` is not a payment
   * anybody can make, and a `neutral` tone means the same amount each way —
   * which is not settled, and is never worded as if it were.
   */
  readonly bothWays: boolean;
}

export function readTotal(total: PersonTotalView): TotalReading {
  const owed = BigInt(total.owedToYou);
  const owe = BigInt(total.youOwe);
  const net = owed - owe;
  return {
    tone: toneFor(net),
    net: (net < 0n ? -net : net).toString(),
    bothWays: owed > 0n && owe > 0n,
  };
}

function totalsOf(person: PersonPosition): PersonTotalView[] {
  return person.totals.map((total) => {
    const groupsWhere = (matches: (minorUnits: bigint) => boolean) =>
      person.places
        .filter((place) =>
          place.amounts.some(
            (amount) =>
              amount.currency === total.currency && matches(amount.amount),
          ),
        )
        .map((place) => place.group.name);
    return {
      currency: total.currency,
      owedToYou: total.owedToYou.amount.toString(),
      youOwe: total.youOwe.amount.toString(),
      owedIn: groupsWhere((amount) => amount > 0n),
      oweIn: groupsWhere((amount) => amount < 0n),
    };
  });
}

export function toPersonRow(person: PersonPosition): PersonRowView {
  return {
    handle: person.handle,
    name: person.name,
    hue: person.hue,
    guest: person.guest,
    groups: person.places.map((place) => place.group.name),
    totals: totalsOf(person),
  };
}

export function toPlaceView(place: PersonPlace): PlaceView {
  const { group } = place;
  return {
    groupId: group.id,
    groupName: group.name,
    icon: isGroupIcon(group.icon) ? group.icon : null,
    iconColor: isGroupIconColor(group.iconColor) ? group.iconColor : null,
    selfId: group.participantId,
    participantId: place.participantId,
    name: place.name,
    left: place.left,
    amounts: place.amounts.map((amount) => ({
      minorUnits: amount.amount.toString(),
      currency: amount.currency,
    })),
  };
}

export function personPath(handle: string): string {
  return `/people/${handle}`;
}

/** Home, on the side these rows are on. */
export const HOME_BY_PERSON = "/dashboard?view=people";
