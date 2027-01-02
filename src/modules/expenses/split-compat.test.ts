import { describe, expect, it } from "vitest";
import {
  asExactSplit,
  keptAdjustment,
  knowsAdjustments,
  methodFor,
  withAdjustmentsKept,
} from "./split-compat";

/**
 * A client written before splits with adjustments: the published iPhone app.
 * It is told of an exact split, and an edit that sends those same amounts back
 * leaves the adjustments where they were.
 */

const STORED = [
  { participantId: "ana", value: "500" },
  { participantId: "ben", value: "0" },
  { participantId: "cy", value: "0" },
];
const SENT = [
  { participantId: "cy", value: "833" },
  { participantId: "ana", value: "1334" },
  { participantId: "ben", value: "833" },
];

describe("knowsAdjustments", () => {
  const from = (value?: string) =>
    knowsAdjustments(
      new Request("http://x.test", {
        headers: value === undefined ? {} : { "Balancia-Split-Methods": value },
      }),
    );

  it("is what the header says, and no for a client that sends none", () => {
    expect(from()).toBe(false);
    expect(from("")).toBe(false);
    expect(from("adjustment")).toBe(true);
    expect(from("later-one, Adjustment")).toBe(true);
    expect(from("adjustments-and-more")).toBe(false);
  });
});

describe("what an older client is told", () => {
  it("calls an adjusted split exact, and nothing else anything else", () => {
    expect(methodFor("adjustment", false)).toBe("exact");
    expect(methodFor("adjustment", true)).toBe("adjustment");
    expect(methodFor("shares", false)).toBe("shares");
  });

  it("gets the amounts in place of the adjustments, in the stored order", () => {
    expect(
      asExactSplit({ method: "adjustment", entries: STORED }, 2500n),
    ).toEqual({
      method: "exact",
      entries: [
        { participantId: "ana", value: "1167" },
        { participantId: "ben", value: "667" },
        { participantId: "cy", value: "666" },
      ],
    });
  });
});

describe("keptAdjustment", () => {
  it("keeps the adjustments when the amounts come back as they were", () => {
    expect(
      keptAdjustment(2500n, STORED, [
        { participantId: "cy", value: "666" },
        { participantId: "ana", value: "1167" },
        { participantId: "ben", value: "667" },
      ]),
    ).toEqual(STORED);
    expect(keptAdjustment(3000n, STORED, SENT)).toEqual(STORED);
  });

  it("does not when a figure was changed, even by one unit", () => {
    expect(
      keptAdjustment(3000n, STORED, [
        { participantId: "ana", value: "1333" },
        { participantId: "ben", value: "834" },
        { participantId: "cy", value: "833" },
      ]),
    ).toBeNull();
  });

  it("does not when somebody joined the split or left it", () => {
    expect(
      keptAdjustment(3000n, STORED, [
        ...SENT,
        { participantId: "dee", value: "0" },
      ]),
    ).toBeNull();
    expect(keptAdjustment(3000n, STORED, SENT.slice(0, 2))).toBeNull();
    expect(
      keptAdjustment(3000n, STORED, [
        ...SENT.slice(0, 2),
        { participantId: "dee", value: "833" },
      ]),
    ).toBeNull();
  });

  it("allows a part of nothing to be left out", () => {
    const stored = [
      { participantId: "ana", value: "900" },
      { participantId: "ben" },
    ];
    expect(
      keptAdjustment(900n, stored, [{ participantId: "ana", value: "900" }]),
    ).toEqual(stored);
  });

  it("refuses what it cannot read", () => {
    expect(
      keptAdjustment(3000n, STORED, [
        { participantId: "ana", value: "13.34" },
        ...SENT.slice(0, 1),
        ...SENT.slice(2),
      ]),
    ).toBeNull();
    expect(keptAdjustment(100n, STORED, SENT)).toBeNull();
  });
});

describe("withAdjustmentsKept", () => {
  const stored = {
    method: "adjustment" as const,
    amount: 3000n,
    currency: "EUR",
    entries: STORED,
  };
  const sent = {
    amount: "3000",
    currency: "EUR",
    splitMethod: "exact" as const,
    splitEntries: SENT,
    description: "Supper",
  };

  it("puts the stored split back into an edit that left it alone", () => {
    expect(withAdjustmentsKept(sent, stored)).toEqual({
      ...sent,
      splitMethod: "adjustment",
      splitEntries: STORED,
    });
  });

  it("leaves every other edit as it was sent", () => {
    // The same figures in another currency are other money.
    for (const edit of [
      { ...sent, currency: "CHF" },
      { ...sent, amount: "3001" },
      { ...sent, splitMethod: "equal" as const },
    ]) {
      expect(withAdjustmentsKept(edit, stored)).toBe(edit);
    }
    expect(withAdjustmentsKept(sent, { ...stored, method: "shares" })).toBe(
      sent,
    );
  });
});
