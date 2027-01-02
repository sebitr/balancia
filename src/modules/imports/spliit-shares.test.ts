import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { apportion, fnv1a } from "./spliit-shares";

/**
 * Spliit's export gives the split as weights, not as amounts, so what each
 * person owes has to be worked out the way Spliit works it out. These pin that
 * rule; see the module for where it was read.
 */

const even = (...ids: string[]) => ids.map((id) => ({ id, weight: 1n }));

const values = (shares: ReadonlyMap<string, bigint>) =>
  Object.fromEntries(shares);

describe("fnv1a", () => {
  it("matches the published 32-bit test vectors", () => {
    expect(fnv1a("")).toBe(0x811c9dc5);
    expect(fnv1a("a")).toBe(0xe40c292c);
    expect(fnv1a("foobar")).toBe(0xbf9cf968);
  });
});

describe("apportion", () => {
  it("splits by weight", () => {
    expect(
      values(
        apportion(
          100n,
          [
            { id: "alice", weight: 1n },
            { id: "bob", weight: 2n },
          ],
          "e1",
        ),
      ),
    ).toEqual({ alice: 33n, bob: 67n });
  });

  it("gives the leftover unit to the first id in order when there is no expense id", () => {
    expect(
      values(apportion(100n, even("bob", "alice", "carol"), null)),
    ).toEqual({ alice: 34n, bob: 33n, carol: 33n });
  });

  it("moves the leftover unit round with the expense id", () => {
    // Three people: the expense id's hash picks who is first for the odd unit.
    const ids = ["alice", "bob", "carol"];
    for (const expenseId of ["e1", "expense-7", "V1StGXR8_Z5jdHi6B-myT"]) {
      const shares = apportion(100n, even(...ids), expenseId);
      expect(shares.get(ids[fnv1a(expenseId) % 3])).toBe(34n);
    }
  });

  it("orders ids by code unit, not by locale", () => {
    // "B" sorts before "a" by code unit and after it by locale.
    expect(values(apportion(3n, even("a", "B"), null))).toEqual({
      B: 2n,
      a: 1n,
    });
  });

  it("rounds an amount going the other way towards negative infinity", () => {
    expect(values(apportion(-9500n, even("a", "b", "c"), null))).toEqual({
      a: -3166n,
      b: -3167n,
      c: -3167n,
    });
  });

  it("gives nobody anything when the weights add up to nothing", () => {
    expect(values(apportion(100n, [{ id: "a", weight: 0n }], "e1"))).toEqual({
      a: 0n,
    });
  });

  it("always sums to the amount, within a unit of each exact share", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: -(10n ** 15n), max: 10n ** 15n }),
        fc.uniqueArray(
          fc.record({
            id: fc.string({ minLength: 1, maxLength: 8 }),
            weight: fc.bigInt({ min: 1n, max: 1_000_000n }),
          }),
          { minLength: 1, maxLength: 12, selector: (entry) => entry.id },
        ),
        fc.option(fc.string(), { nil: null }),
        (amount, weights, expenseId) => {
          const shares = apportion(amount, weights, expenseId);
          const total = weights.reduce((sum, entry) => sum + entry.weight, 0n);
          let sum = 0n;
          for (const { id, weight } of weights) {
            const share = shares.get(id)!;
            sum += share;
            const off = share * total - amount * weight;
            expect(off < total && off > -total).toBe(true);
          }
          expect(sum).toBe(amount);
        },
      ),
    );
  });
});
