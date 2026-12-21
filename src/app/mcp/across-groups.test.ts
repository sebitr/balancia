import { describe, expect, it } from "vitest";
import { encodeCursor } from "@/lib/db/keyset";
import { findPerson, standing } from "./balance-with-tool";
import { scheduleSummary } from "./recurring-tool";
import { mergeNewestFirst } from "./search-tool";
import { ToolFailure } from "./support";

/**
 * The pure halves of the tools that look across groups: the merge that pages
 * one list out of several, the rule that says two seats are one person, the
 * figures reported between two people, and a schedule read out in words.
 */

const ID = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const key = (date: string, id: number, time = "2026-01-01T00:00:00.000000Z") =>
  encodeCursor({ date, time, id: ID(id) });

describe("merging several groups' pages", () => {
  const a = {
    group: "A",
    rows: ["a3", "a2", "a1"],
    keys: [key("2026-03-03", 3), key("2026-03-02", 2), key("2026-03-01", 1)],
    more: false,
  };
  const b = {
    group: "B",
    rows: ["b5", "b4"],
    keys: [key("2026-03-05", 5), key("2026-03-02", 4)],
    more: false,
  };

  it("keeps the newest rows of all of them, each with its group", () => {
    const merged = mergeNewestFirst([a, b], 3);
    expect(merged.taken).toEqual([
      { group: "B", row: "b5" },
      { group: "A", row: "a3" },
      // Same day: the id breaks the tie, as it does inside one group.
      { group: "B", row: "b4" },
    ]);
    expect(merged.nextCursor).toBe(key("2026-03-02", 4));
  });

  it("ends when nothing is left over and no group has more", () => {
    const merged = mergeNewestFirst([a, b], 10);
    expect(merged.taken).toHaveLength(5);
    expect(merged.nextCursor).toBeNull();
  });

  it("goes on when one group says it has more, even if this page is short", () => {
    const merged = mergeNewestFirst([{ ...a, more: true }, b], 10);
    expect(merged.nextCursor).toBe(key("2026-03-01", 1));
  });

  it("orders by creation within a day, before the id", () => {
    const early = key("2026-03-02", 9, "2026-01-01T00:00:00.000001Z");
    const late = key("2026-03-02", 1, "2026-01-01T00:00:00.000002Z");
    const merged = mergeNewestFirst(
      [
        { group: "A", rows: ["early"], keys: [early], more: false },
        { group: "B", rows: ["late"], keys: [late], more: false },
      ],
      2,
    );
    expect(merged.taken.map((entry) => entry.row)).toEqual(["late", "early"]);
  });

  it("refuses a row without a key rather than place it anywhere", () => {
    expect(() =>
      mergeNewestFirst([{ group: "A", rows: ["x"], keys: [], more: false }], 1),
    ).toThrow();
  });
});

describe("finding a person across groups", () => {
  const ME = "me-account";
  const names = new Map([
    ["g1", "Flat"],
    ["g2", "Ski trip"],
  ]);
  const seat = (
    id: number,
    groupId: string,
    name: string,
    userId: string | null,
  ) => ({ id: ID(id), groupId, name, userId });

  it("follows the account behind the seat, not the name", () => {
    const seats = [
      seat(1, "g1", "Ben Carter", "ben"),
      seat(2, "g2", "Benji", "ben"),
      seat(3, "g1", "Ada", ME),
    ];
    expect(findPerson(seats, "Ben Carter", ME, names)).toEqual({
      account: "ben",
      name: "Ben Carter",
    });
    expect(findPerson(seats, ID(2), ME, names)).toEqual({
      account: "ben",
      name: "Benji",
    });
  });

  it("refuses a name that fits two accounts, listing each seat", () => {
    const seats = [
      seat(1, "g1", "Ben", "ben"),
      seat(2, "g2", "Ben", "mallory"),
    ];
    let error: unknown;
    try {
      findPerson(seats, "Ben", ME, names);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ToolFailure);
    expect((error as ToolFailure).message).toContain(ID(1));
    expect((error as ToolFailure).message).toContain(ID(2));
    expect((error as ToolFailure).quotesMembers).toBe(true);
  });

  it("refuses a name a guest fits as well as an account", () => {
    const seats = [
      seat(1, "g1", "Ben Carter", "ben"),
      seat(2, "g2", "Ben", null),
    ];
    expect(() => findPerson(seats, "Ben", ME, names)).toThrow(
      /more than one person/,
    );
  });

  it("refuses a guest, because nothing says two guest seats are one person", () => {
    const seats = [seat(1, "g1", "Sam", null), seat(2, "g2", "Sam", null)];
    expect(() => findPerson(seats, "Sam", ME, names)).toThrow(
      /without a Balancia account/,
    );
    expect(() => findPerson(seats, ID(1), ME, names)).toThrow(
      /without a Balancia account/,
    );
  });

  it("refuses the account itself, and an id that is not a seat it can see", () => {
    const seats = [seat(3, "g1", "Ada", ME)];
    expect(() => findPerson(seats, "Ada", ME, names)).toThrow(/itself/);
    expect(() => findPerson(seats, ID(99), ME, names)).toThrow(
      /Nobody in your groups/,
    );
  });
});

describe("what passes between two people in a group", () => {
  const MINE = "p-me";
  const THEIRS = "p-them";
  const OTHER = "p-other";
  const currencies = [
    {
      currency: "EUR",
      totalOutstanding: 3000n,
      balances: [
        { participantId: MINE, amount: 2000n, currency: "EUR" },
        { participantId: THEIRS, amount: -500n, currency: "EUR" },
        { participantId: OTHER, amount: -1500n, currency: "EUR" },
      ],
    },
    {
      currency: "USD",
      totalOutstanding: 0n,
      balances: [
        { participantId: MINE, amount: 0n, currency: "USD" },
        { participantId: THEIRS, amount: 0n, currency: "USD" },
      ],
    },
  ];

  it("reads the plan from the account's side, and leaves a square currency out", () => {
    const plans = new Map([
      [
        "EUR",
        [
          {
            fromParticipantId: THEIRS,
            toParticipantId: MINE,
            amount: 500n,
            currency: "EUR",
          },
          {
            fromParticipantId: OTHER,
            toParticipantId: MINE,
            amount: 1500n,
            currency: "EUR",
          },
        ],
      ],
    ]);
    expect(standing(currencies, plans, MINE, THEIRS)).toEqual([
      {
        currency: "EUR",
        betweenYou: "+5.00 EUR",
        yourBalance: "+20.00 EUR",
        theirBalance: "-5.00 EUR",
      },
    ]);
  });

  it("is negative when the account is the one to pay", () => {
    const plans = new Map([
      [
        "EUR",
        [
          {
            fromParticipantId: MINE,
            toParticipantId: THEIRS,
            amount: 700n,
            currency: "EUR",
          },
        ],
      ],
    ]);
    expect(standing(currencies, plans, MINE, THEIRS)[0]?.betweenYou).toBe(
      "-7.00 EUR",
    );
  });
});

describe("a schedule in words", () => {
  const rule = {
    frequency: "weekly" as const,
    interval: 1,
    weekday: null,
    weekOfMonth: null,
    dayOfMonth: null,
    monthOfYear: null,
    endDate: null,
    occurrenceCount: null,
  };

  it("reads each kind of rule", () => {
    expect(scheduleSummary({ ...rule, interval: 2, weekday: 1 })).toBe(
      "every 2 weeks on Monday",
    );
    expect(
      scheduleSummary({
        ...rule,
        frequency: "monthly",
        weekday: 5,
        weekOfMonth: "last",
      }),
    ).toBe("every month on the last Friday");
    expect(
      scheduleSummary({ ...rule, frequency: "monthly", dayOfMonth: 3 }),
    ).toBe("every month on day 3");
    expect(
      scheduleSummary({
        ...rule,
        frequency: "yearly",
        dayOfMonth: 3,
        monthOfYear: 3,
        occurrenceCount: 12,
      }),
    ).toBe("every year on 3 March, 12 times");
    expect(
      scheduleSummary({ ...rule, frequency: "daily", endDate: "2027-01-01" }),
    ).toBe("every day, until 2027-01-01");
  });
});
