import { describe, expect, it } from "vitest";
import { resolveSplit, type SplitInput } from "@/modules/expenses/split";
import { combinedAllocations, combineSplitInput } from "./merge-split";

/**
 * §10 rule 2: the split as it was asked for, written again when two of its
 * places become one, must resolve to exactly the amounts the merge left.
 */

const KEPT = "ben";
const MERGED = "benji";

function merge(input: SplitInput, total: bigint) {
  const allocations = combinedAllocations(input, total, KEPT, MERGED);
  const rewritten = combineSplitInput(input, total, KEPT, MERGED, allocations);
  const resolved = new Map(
    resolveSplit(total, rewritten).allocations.map((one) => [
      one.participantId,
      one.amount,
    ]),
  );
  return { allocations, rewritten, resolved };
}

describe("combineSplitInput", () => {
  it("writes §10's equal dinner as shares of 1, 2 and 1", () => {
    const { rewritten, resolved } = merge(
      {
        method: "equal",
        entries: [
          { participantId: "ada" },
          { participantId: MERGED },
          { participantId: KEPT },
          { participantId: "chloe" },
        ],
      },
      12000n,
    );
    expect(rewritten).toEqual({
      method: "shares",
      entries: [
        { participantId: "ada", value: "1" },
        { participantId: KEPT, value: "2" },
        { participantId: "chloe", value: "1" },
      ],
    });
    expect(resolved).toEqual(
      new Map([
        ["ada", 3000n],
        [KEPT, 6000n],
        ["chloe", 3000n],
      ]),
    );
  });

  it("falls back to exact amounts where three weights round unlike four", () => {
    // 10 between three: 4, 3, 3. As shares of 1 and 2 it would be 3 and 7.
    const input: SplitInput = {
      method: "equal",
      entries: [
        { participantId: "ada" },
        { participantId: MERGED },
        { participantId: KEPT },
      ],
    };
    const { allocations, rewritten, resolved } = merge(input, 10n);
    expect(rewritten.method).toBe("exact");
    expect(resolved).toEqual(allocations);
  });

  const ORDER = ["chloe", MERGED, "ada", KEPT];

  it.each([
    ["percentage", ["10.5", "39.5", "25", "25"]],
    ["shares", ["1", "2", "3", "1"]],
  ] as const)("keeps every amount of a %s split", (method, values) => {
    for (const total of [1n, 999n, 1001n, 123457n]) {
      const input: SplitInput = {
        method,
        entries: ORDER.map((participantId, index) => ({
          participantId,
          value: values[index]!,
        })),
      };
      const { allocations, resolved } = merge(input, total);
      expect(resolved).toEqual(allocations);
    }
  });

  it("keeps every amount of an exact split", () => {
    const input: SplitInput = {
      method: "exact",
      entries: ORDER.map((participantId, index) => ({
        participantId,
        value: ["300", "201", "250", "250"][index]!,
      })),
    };
    const { allocations, rewritten, resolved } = merge(input, 1001n);
    expect(rewritten.entries).toContainEqual({
      participantId: KEPT,
      value: "451",
    });
    expect(resolved).toEqual(allocations);
  });

  it("only swaps the id when the kept place is not in the split", () => {
    const input: SplitInput = {
      method: "percentage",
      entries: [
        { participantId: "ada", value: "60" },
        { participantId: MERGED, value: "40" },
      ],
    };
    expect(combineSplitInput(input, 100n, KEPT, MERGED, new Map())).toEqual({
      method: "percentage",
      entries: [
        { participantId: "ada", value: "60" },
        { participantId: KEPT, value: "40" },
      ],
    });
  });

  it("leaves a split that does not name the merged place alone", () => {
    const input: SplitInput = {
      method: "equal",
      entries: [{ participantId: "ada" }, { participantId: KEPT }],
    };
    expect(combineSplitInput(input, 100n, KEPT, MERGED, new Map())).toBe(input);
  });
});

describe("a split with adjustments", () => {
  it("only swaps the id when one of the two is on it", () => {
    const input: SplitInput = {
      method: "adjustment",
      entries: [
        { participantId: MERGED, value: "500" },
        { participantId: "ana", value: "0" },
      ],
    };
    const { rewritten, resolved, allocations } = merge(input, 2000n);
    expect(rewritten.method).toBe("adjustment");
    expect(resolved).toEqual(allocations);
  });

  it("stays adjustments when the two were the whole split", () => {
    const { rewritten, resolved, allocations } = merge(
      {
        method: "adjustment",
        entries: [
          { participantId: KEPT, value: "500" },
          { participantId: MERGED, value: "-200" },
        ],
      },
      2000n,
    );
    expect(rewritten).toEqual({
      method: "adjustment",
      entries: [{ participantId: KEPT, value: "300" }],
    });
    expect(resolved).toEqual(allocations);
  });

  it("becomes exact amounts when one equal part cannot stand for two", () => {
    const { rewritten, resolved, allocations } = merge(
      {
        method: "adjustment",
        entries: [
          { participantId: KEPT, value: "300" },
          { participantId: MERGED },
          { participantId: "ana", value: "0" },
        ],
      },
      3000n,
    );
    expect(rewritten.method).toBe("exact");
    expect(resolved).toEqual(allocations);
  });
});
