import { describe, expect, it } from "vitest";
import { money, type Money } from "@/modules/currencies/money";
import type { GroupSummary } from "@/modules/groups/service";
import type { GroupPosition } from "./overview";
import { bucketPeople, peopleOf, type PersonSeat } from "./people";

/**
 * Who is one person, and what stands between them and the reader.
 *
 * Two mistakes matter here and both are about somebody else's money: putting
 * two people's debts under one name, and letting a sum hide a repayment that
 * is still to be made. The figures themselves come from each group's own plan
 * and are not worked out again.
 */

const READER = "account-reader";

function group(name: string, overrides: Partial<GroupSummary> = {}) {
  return {
    id: `group-${name}`,
    name,
    description: null,
    icon: null,
    iconColor: null,
    currencyMode: "separate",
    baseCurrency: null,
    timezone: "UTC",
    archivedAt: null,
    role: "member",
    participantCount: 3,
    participantId: `me-${name}`,
    lastActivityAt: new Date("2026-08-01T12:00:00Z"),
    memberNames: [],
    memberHues: [],
    ...overrides,
  } satisfies GroupSummary;
}

function position(
  name: string,
  between: Record<string, readonly Money[]>,
  overrides: Partial<GroupSummary> = {},
): GroupPosition {
  return {
    group: group(name, overrides),
    amounts: [],
    net: null,
    owedTo: null,
    hasEntries: true,
    settleWith: Object.entries(between).flatMap(([participantId, amounts]) =>
      amounts.map((amount) => ({ participantId, name: "", amount })),
    ),
    expenseCount: 0,
    totalSpent: [],
  };
}

let clock = 0;
function seat(
  id: string,
  inGroup: string,
  overrides: Partial<PersonSeat> = {},
): PersonSeat {
  clock += 1;
  return {
    id,
    groupId: `group-${inGroup}`,
    name: id.split("-")[0]!,
    userId: null,
    guestKey: null,
    removedAt: null,
    createdAt: new Date(clock * 1000),
    ...overrides,
  };
}

const mine = (inGroup: string) =>
  seat(`me-${inGroup}`, inGroup, { userId: READER });

const chf = (minor: bigint) => money(minor, "CHF");
const eur = (minor: bigint) => money(minor, "EUR");

/** `totals` as plain figures, to read an expectation at a glance. */
function figures(person: ReturnType<typeof peopleOf>[number]) {
  return person.totals.map((total) => [
    total.currency,
    total.owedToYou.amount,
    total.youOwe.amount,
  ]);
}

describe("peopleOf", () => {
  it("adds up one account's repayments in one currency, across groups", () => {
    const [grace, ...rest] = peopleOf(
      [
        position("Flat", { "Grace-1": [chf(4250n)] }),
        position("Ski", { "Grace-2": [chf(3600n)] }),
      ],
      [
        mine("Flat"),
        mine("Ski"),
        seat("Grace-1", "Flat", { userId: "account-grace" }),
        seat("Grace-2", "Ski", { userId: "account-grace" }),
      ],
      READER,
    );

    expect(rest).toEqual([]);
    expect(figures(grace!)).toEqual([["CHF", 7850n, 0n]]);
    expect(grace!.places.map((place) => place.group.name)).toEqual([
      "Flat",
      "Ski",
    ]);
  });

  it("never adds two currencies together", () => {
    const [grace] = peopleOf(
      [
        position("Flat", { "Grace-1": [chf(4250n)] }),
        position("Lisbon", { "Grace-2": [eur(-1500n)] }),
      ],
      [
        seat("Grace-1", "Flat", { userId: "account-grace" }),
        seat("Grace-2", "Lisbon", { userId: "account-grace" }),
      ],
      READER,
    );

    // What the reader owes leads: it is the half they can act on.
    expect(figures(grace!)).toEqual([
      ["EUR", 0n, 1500n],
      ["CHF", 4250n, 0n],
    ]);
  });

  it("keeps both sides of a currency that runs each way", () => {
    const [grace] = peopleOf(
      [
        position("Flat", { "Grace-1": [chf(3000n)] }),
        position("Ski", { "Grace-2": [chf(-3000n)] }),
      ],
      [
        seat("Grace-1", "Flat", { userId: "account-grace" }),
        seat("Grace-2", "Ski", { userId: "account-grace" }),
      ],
      READER,
    );

    // Nets to nothing, and is not settled: two repayments are still to make.
    expect(figures(grace!)).toEqual([["CHF", 3000n, 3000n]]);
    expect(bucketPeople([grace!], null).needsYou).toHaveLength(1);
    expect(bucketPeople([grace!], null).square).toHaveLength(0);
  });

  it("never matches two people by their name", () => {
    const people = peopleOf(
      [
        position("Flat", { "Ben-1": [chf(1000n)] }),
        position("Ski", { "Ben-2": [chf(2000n)], "Ben-3": [chf(500n)] }),
      ],
      [
        seat("Ben-1", "Flat"),
        seat("Ben-2", "Ski"),
        seat("Ben-3", "Ski", { userId: "account-ben" }),
      ],
      READER,
    );

    expect(people).toHaveLength(3);
  });

  it("keeps a guest picked from another group as one guest", () => {
    const people = peopleOf(
      [
        position("Flat", { "Grace-1": [chf(1000n)] }),
        position("Ski", { "Grace-2": [chf(2000n)] }),
      ],
      [
        seat("Grace-1", "Flat"),
        seat("Grace-2", "Ski", { guestKey: "Grace-1" }),
      ],
      READER,
    );

    expect(people).toHaveLength(1);
    expect(people[0]).toMatchObject({ guest: true });
    expect(figures(people[0]!)).toEqual([["CHF", 3000n, 0n]]);
  });

  it("puts a guest's other places with the account that took one of them", () => {
    const people = peopleOf(
      [position("Flat", {}), position("Ski", { "Grace-2": [chf(2000n)] })],
      [
        seat("Grace-1", "Flat", { userId: "account-grace" }),
        seat("Grace-2", "Ski", { guestKey: "Grace-1" }),
      ],
      READER,
    );

    expect(people).toHaveLength(1);
    expect(people[0]).toMatchObject({ guest: false });
  });

  it("leaves a guest alone when two accounts took places of theirs", () => {
    // Somebody took a place that was not theirs. Which account the third
    // place belongs with is nothing this can know, so it stands by itself.
    const people = peopleOf(
      [position("Flat", {}), position("Ski", {}), position("Lisbon", {})],
      [
        seat("Grace-1", "Flat", { userId: "account-grace" }),
        seat("Grace-2", "Ski", { userId: "account-ben", guestKey: "Grace-1" }),
        seat("Grace-3", "Lisbon", { guestKey: "Grace-1" }),
      ],
      READER,
    );

    expect(people).toHaveLength(3);
  });

  it("never lists the reader, and keeps a debt to a guest place that shares their key", () => {
    // The reader took the guest place in Flat, and Ski still has the guest
    // picked from it. What Ski says is owed has to stay on the list, or the
    // list would come to less than the total above it.
    const people = peopleOf(
      [position("Flat", {}), position("Ski", { "Ada-2": [chf(-700n)] })],
      [
        seat("me-Flat", "Flat", { userId: READER }),
        mine("Ski"),
        seat("Ada-2", "Ski", { guestKey: "me-Flat" }),
      ],
      READER,
    );

    expect(people).toHaveLength(1);
    expect(people[0]).toMatchObject({ handle: "Ada-2", guest: true });
  });

  it("keeps somebody who left only while something is open with them", () => {
    const gone = new Date("2026-07-01T00:00:00Z");
    const people = peopleOf(
      [position("Flat", { "Jonas-1": [chf(2400n)] })],
      [
        seat("Jonas-1", "Flat", { removedAt: gone }),
        seat("Mika-1", "Flat", { removedAt: gone }),
      ],
      READER,
    );

    expect(people.map((person) => person.name)).toEqual(["Jonas"]);
    expect(people[0]!.places[0]).toMatchObject({ left: true });
  });

  it("calls a person by the name of their newest place, and points at it", () => {
    const [jonas] = peopleOf(
      [position("Flat", {}), position("Ski", {})],
      [
        seat("Jo-1", "Ski", { userId: "account-jonas" }),
        seat("Jonas-2", "Flat", { userId: "account-jonas" }),
      ],
      READER,
    );

    expect(jonas).toMatchObject({ handle: "Jonas-2", name: "Jonas" });
    expect(jonas!.places.map((place) => place.name)).toEqual(["Jonas", "Jo"]);
  });

  it("prefers a place they still hold to a newer one they left", () => {
    const [jonas] = peopleOf(
      [position("Flat", {}), position("Ski", { "Jo-2": [chf(100n)] })],
      [
        seat("Jonas-1", "Flat", { userId: "account-jonas" }),
        seat("Jo-2", "Ski", {
          userId: "account-jonas",
          removedAt: new Date("2026-07-01T00:00:00Z"),
        }),
      ],
      READER,
    );

    expect(jonas).toMatchObject({ handle: "Jonas-1", name: "Jonas" });
  });

  it("orders the groups by name, so settling one never moves it", () => {
    const seats = [
      seat("Grace-1", "Ski", { userId: "account-grace" }),
      seat("Grace-2", "Flat", { userId: "account-grace" }),
    ];
    const names = (between: readonly Money[]) =>
      peopleOf(
        [
          position("Ski", { "Grace-1": [chf(9000n)] }),
          position("Flat", { "Grace-2": between }),
        ],
        seats,
        READER,
      )[0]!.places.map((place) => place.group.name);

    expect(names([chf(100n)])).toEqual(["Flat", "Ski"]);
    expect(names([])).toEqual(["Flat", "Ski"]);
  });

  it("reads no figure for an archived group and still says it is shared", () => {
    const [grace] = peopleOf(
      [
        position("Flat", { "Grace-1": [chf(100n)] }),
        position("Old", {}, { archivedAt: new Date("2026-01-01T00:00:00Z") }),
      ],
      [
        seat("Grace-1", "Flat", { userId: "account-grace" }),
        seat("Grace-2", "Old", { userId: "account-grace" }),
      ],
      READER,
    );

    expect(grace!.places.map((place) => place.group.name)).toEqual(["Flat"]);
    expect(grace!.archived.map((place) => place.group.name)).toEqual(["Old"]);
  });
});

describe("bucketPeople", () => {
  const person = (name: string, ...amounts: Money[]) =>
    peopleOf(
      [position("Flat", { [`${name}-1`]: amounts })],
      [seat(`${name}-1`, "Flat")],
      READER,
    )[0]!;

  it("files anybody the reader owes under what needs them, owed or not", () => {
    const buckets = bucketPeople(
      [
        person("Blaise", chf(11800n)),
        person("Grace", chf(7850n), eur(-1500n)),
        person("Jonas"),
      ],
      null,
    );

    const names = (list: readonly { name: string }[]) =>
      list.map((one) => one.name);
    expect(names(buckets.needsYou)).toEqual(["Grace"]);
    expect(names(buckets.owesYou)).toEqual(["Blaise"]);
    expect(names(buckets.square)).toEqual(["Jonas"]);
  });

  it("puts the largest first within a currency, the reader's own currency leading", () => {
    // Without a rate EUR 5 and CHF 90 cannot be ranked against each other, so
    // they are not: a currency is finished before the next one starts.
    const { owesYou } = bucketPeople(
      [
        person("A", chf(9000n)),
        person("B", eur(500n)),
        person("C", chf(20000n)),
        person("D", eur(700n)),
      ],
      "EUR",
    );

    expect(owesYou.map((one) => one.name)).toEqual(["D", "B", "C", "A"]);
  });

  it("orders people with nothing open by name", () => {
    const { square } = bucketPeople([person("Zoe"), person("Ada")], null);
    expect(square.map((one) => one.name)).toEqual(["Ada", "Zoe"]);
  });
});
