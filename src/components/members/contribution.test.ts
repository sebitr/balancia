import { describe, expect, it } from "vitest";
import { contributionOf, percentOf, scaleOf } from "./contribution";

/** What a person's bar is made of, in minor units, and how long each part is. */

describe("contributionOf", () => {
  it("covers part of a share and owes the rest", () => {
    expect(contributionOf(60000n, -10000n)).toEqual({
      share: 60000n,
      covered: 50000n,
      ahead: 0n,
      owed: 10000n,
      total: 60000n,
    });
  });

  it("covers a whole share and pays ahead for the others", () => {
    expect(contributionOf(60000n, 105000n)).toEqual({
      share: 60000n,
      covered: 60000n,
      ahead: 105000n,
      owed: 0n,
      total: 165000n,
    });
  });

  it("is all covered for somebody square, and nothing for somebody with no share", () => {
    expect(contributionOf(60000n, 0n)).toMatchObject({
      covered: 60000n,
      ahead: 0n,
      owed: 0n,
    });
    expect(contributionOf(0n, 0n).total).toBe(0n);
  });

  it("covers nothing, never less, when more is owed than the share", () => {
    // Somebody holding the group's income owes that as well as their share.
    expect(contributionOf(10000n, -90000n)).toEqual({
      share: 10000n,
      covered: 0n,
      ahead: 0n,
      owed: 90000n,
      total: 90000n,
    });
  });
});

describe("the common scale", () => {
  it("is the longest bar", () => {
    expect(
      scaleOf([contributionOf(60000n, 105000n), contributionOf(60000n, 0n)]),
    ).toBe(165000n);
    expect(scaleOf([])).toBe(0n);
  });

  it("keeps two decimals of a percent, on sums past what a number holds", () => {
    expect(percentOf(1n, 3n)).toBe(33.33);
    expect(percentOf(10n ** 18n, 4n * 10n ** 18n)).toBe(25);
    expect(percentOf(5n, 0n)).toBe(0);
  });
});
