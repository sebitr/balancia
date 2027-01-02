import Decimal from "decimal.js";
import { MAX_MINOR_UNITS, MoneyDecimal } from "@/modules/currencies/money";
import {
  AllocationError,
  allocateByWeights,
  describeRounding,
  validateExactAllocation,
  validatePercentages,
  validateShares,
  type RoundingReport,
} from "./allocation";

/**
 * Split methods and their normalization into final allocations.
 *
 * Every expense stores two things: the *inputs* the user chose (so the edit
 * form can restore "split by percentage, 40/35/25") and the *result* — integer
 * minor units per participant. Balances only ever read the result, which keeps
 * the balance engine independent of how a split was expressed.
 */

export const SPLIT_METHODS = [
  "equal",
  "exact",
  "percentage",
  "shares",
  "adjustment",
] as const;
export type SplitMethod = (typeof SPLIT_METHODS)[number];

/** One participant's contribution to the split input, before normalization. */
export interface SplitInputEntry {
  readonly participantId: string;
  /**
   * Method-dependent input:
   *  - equal:      ignored (participation is membership in the list)
   *  - exact:      minor units for this participant
   *  - percentage: percentage points as a decimal string, e.g. "33.33"
   *  - shares:     weight as a decimal string, e.g. "2"
   *  - adjustment: minor units this participant pays more (or, negative, less)
   *                than an equal part of the rest; absent means none
   */
  readonly value?: string;
}

export interface SplitInput {
  readonly method: SplitMethod;
  readonly entries: readonly SplitInputEntry[];
}

export interface AllocationEntry {
  readonly participantId: string;
  /** Final allocation in integer minor units. */
  readonly amount: bigint;
}

/**
 * Pairs each participant with the amount allocated to them.
 *
 * `allocateByWeights` returns one amount per weight, and the weights are built
 * from these same rows, so the two are the same length by construction. The
 * compiler cannot see that; nor could a future caller that got it wrong. So
 * the pairing is stated once here rather than trusting a bare index at seven
 * call sites.
 */
function pairWithAmounts(
  rows: readonly { participantId: string }[],
  amounts: readonly bigint[],
): AllocationEntry[] {
  if (amounts.length !== rows.length) {
    throw new AllocationError(
      `Allocation produced ${amounts.length} parts for ${rows.length} participants`,
    );
  }
  return rows.map((row, index) => {
    const amount = amounts[index];
    if (amount === undefined) {
      throw new AllocationError("Allocation is missing a part");
    }
    return { participantId: row.participantId, amount };
  });
}

export interface SplitResult {
  readonly method: SplitMethod;
  readonly allocations: readonly AllocationEntry[];
  readonly rounding: RoundingReport;
}

function assertUniqueParticipants(entries: readonly SplitInputEntry[]): void {
  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.participantId)) {
      throw new AllocationError(
        `Participant ${entry.participantId} appears more than once in the split`,
        "participantDuplicate",
        { participantId: entry.participantId },
      );
    }
    seen.add(entry.participantId);
  }
}

function parseDecimal(value: string | undefined, label: string): Decimal {
  if (value === undefined || value.trim() === "") {
    throw new AllocationError(
      `${label} is required for this split method`,
      "valueRequired",
    );
  }
  const trimmed = value.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) {
    throw new AllocationError(
      `${label} must be a non-negative decimal number`,
      "valueNotDecimal",
    );
  }
  return new Decimal(trimmed);
}

function parseMinorUnits(value: string | undefined, label: string): bigint {
  if (value === undefined || value.trim() === "") {
    throw new AllocationError(
      `${label} is required for this split method`,
      "valueRequired",
    );
  }
  const trimmed = value.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    throw new AllocationError(
      `${label} must be an integer number of minor units`,
      "valueNotInteger",
    );
  }
  const amount = BigInt(trimmed);
  /*
   * Only the sum of exact parts is held to the total, so without this a part
   * of 10^30 balanced by one of −10^30 passed — and then overflowed the
   * `bigint` column it was written to. The sign is left alone on purpose: a
   * receipt whose discount outweighs one person's items gives that person a
   * credit, and the receipt tests hold that such a split reaches the engine.
   */
  if ((amount < 0n ? -amount : amount) > MAX_MINOR_UNITS) {
    throw new AllocationError(
      `${label} is larger than any amount Balancia accepts`,
      "valueTooLarge",
    );
  }
  return amount;
}

/**
 * "Equally, but Ana pays 5 more": the adjustments come off the total, what is
 * left is split equally, and each person's adjustment is added back.
 *
 * Both refusals keep every part between nothing and the total. Without them a
 * pair of large adjustments of opposite signs would add up to the total while
 * leaving one person owing far more than was spent.
 */
function resolveAdjustment(
  total: bigint,
  entries: readonly SplitInputEntry[],
): SplitResult {
  const adjustments = entries.map((entry, index) =>
    entry.value === undefined
      ? 0n
      : parseMinorUnits(entry.value, `Adjustment for participant ${index + 1}`),
  );
  const adjusted = adjustments.reduce((sum, value) => sum + value, 0n);
  const rest = total - adjusted;
  if (rest < 0n) {
    throw new AllocationError(
      "The adjustments add up to more than the total",
      "adjustmentsExceedTotal",
      { over: (-rest).toString() },
    );
  }
  const weights = entries.map(() => new Decimal(1));
  const equalParts = allocateByWeights(rest, weights);
  const allocations = pairWithAmounts(entries, equalParts).map(
    (part, index) => ({
      participantId: part.participantId,
      amount: part.amount + (adjustments[index] ?? 0n),
    }),
  );
  const short = allocations.find((part) => part.amount < 0n);
  if (short) {
    throw new AllocationError(
      "An adjustment leaves somebody paying less than nothing",
      "adjustmentNegativeShare",
      { participantId: short.participantId },
    );
  }
  return {
    method: "adjustment",
    allocations,
    rounding: describeRounding(rest, weights, equalParts),
  };
}

/**
 * Normalizes any split method into final per-participant allocations that sum
 * exactly to `total`.
 *
 * `total` is in the currency the expense is *recorded* in. Conversion to a
 * group's base currency happens after normalization, on the total and each
 * allocation, so converted amounts also sum exactly (see `convertAllocations`).
 */
export function resolveSplit(total: bigint, input: SplitInput): SplitResult {
  const { method, entries } = input;
  if (entries.length === 0) {
    throw new AllocationError(
      "An expense must be split between at least one participant",
      "participantsRequired",
    );
  }
  assertUniqueParticipants(entries);

  switch (method) {
    case "equal": {
      const weights = entries.map(() => new Decimal(1));
      const amounts = allocateByWeights(total, weights);
      return {
        method,
        allocations: pairWithAmounts(entries, amounts),
        rounding: describeRounding(total, weights, amounts),
      };
    }

    case "exact": {
      const amounts = entries.map((entry, index) =>
        parseMinorUnits(entry.value, `Amount for participant ${index + 1}`),
      );
      validateExactAllocation(total, amounts);
      return {
        method,
        allocations: pairWithAmounts(entries, amounts),
        // Exact splits are supplied whole; nothing is redistributed.
        rounding: { adjustedCount: 0, adjustedUnits: 0n },
      };
    }

    case "percentage": {
      const percentages = entries.map((entry, index) =>
        parseDecimal(entry.value, `Percentage for participant ${index + 1}`),
      );
      validatePercentages(percentages);
      const amounts = allocateByWeights(total, percentages);
      return {
        method,
        allocations: pairWithAmounts(entries, amounts),
        rounding: describeRounding(total, percentages, amounts),
      };
    }

    case "shares": {
      const shares = entries.map((entry, index) =>
        parseDecimal(entry.value, `Share for participant ${index + 1}`),
      );
      validateShares(shares);
      const amounts = allocateByWeights(total, shares);
      return {
        method,
        allocations: pairWithAmounts(entries, amounts),
        rounding: describeRounding(total, shares, amounts),
      };
    }

    case "adjustment":
      return resolveAdjustment(total, entries);

    default: {
      const exhaustive: never = method;
      throw new AllocationError(
        `Unsupported split method: ${String(exhaustive)}`,
      );
    }
  }
}

/**
 * Validates payer contributions: an expense can be paid by several people, and
 * what they paid together must equal the expense total.
 */
export function validatePayerContributions(
  total: bigint,
  contributions: readonly { participantId: string; amount: bigint }[],
): void {
  if (contributions.length === 0) {
    throw new AllocationError(
      "An expense needs at least one payer",
      "payerRequired",
    );
  }
  const seen = new Set<string>();
  for (const contribution of contributions) {
    if (seen.has(contribution.participantId)) {
      throw new AllocationError(
        `Payer ${contribution.participantId} appears more than once`,
        "payerDuplicate",
        { participantId: contribution.participantId },
      );
    }
    seen.add(contribution.participantId);
    if (contribution.amount < 0n) {
      throw new AllocationError(
        "Payer contributions must not be negative",
        "payerNegative",
      );
    }
  }
  const sum = contributions.reduce(
    (accumulator, contribution) => accumulator + contribution.amount,
    0n,
  );
  if (sum !== total) {
    throw new AllocationError(
      `Payer contributions must sum to the expense total. Expected ${total}, received ${sum}.`,
      "payerSumMismatch",
      { expected: total.toString(), received: sum.toString() },
    );
  }
}

/**
 * Converts a set of allocations that sum to `total` into a target currency such
 * that the converted parts still sum exactly to the converted total.
 *
 * Converting each part independently would drift by a unit or two, so the total
 * is converted first (that is the number the group's balances must honour) and
 * the parts are then re-allocated proportionally to their original amounts.
 */
export function convertAllocations(
  allocations: readonly AllocationEntry[],
  convertedTotal: bigint,
  originalTotal: bigint,
): AllocationEntry[] {
  if (originalTotal === 0n) {
    if (convertedTotal !== 0n) {
      throw new AllocationError(
        "Cannot distribute a non-zero converted total across a zero-value expense",
      );
    }
    return allocations.map((allocation) => ({
      participantId: allocation.participantId,
      amount: 0n,
    }));
  }
  const weights = allocations.map(
    (allocation) => new Decimal(allocation.amount.toString()),
  );
  const negativeWeights = weights.some((weight) => weight.isNegative());
  if (negativeWeights) {
    // Mixed-sign allocations (a credit inside an expense) cannot be expressed
    // as proportional weights; convert each part and absorb the residue on the
    // largest part so the sum still matches.
    return distributeResidue(allocations, convertedTotal, originalTotal);
  }
  const amounts = allocateByWeights(convertedTotal, weights);
  return pairWithAmounts(allocations, amounts);
}

function distributeResidue(
  allocations: readonly AllocationEntry[],
  convertedTotal: bigint,
  originalTotal: bigint,
): AllocationEntry[] {
  const ratio = new MoneyDecimal(convertedTotal.toString()).dividedBy(
    new MoneyDecimal(originalTotal.toString()),
  );
  // `MoneyDecimal` on the left as well as in the ratio: decimal.js rounds a
  // product at the precision of the instance it is called on, and a plain
  // `Decimal` here cut it back to twenty digits.
  const scaled = allocations.map((allocation) => {
    const value = new MoneyDecimal(allocation.amount.toString())
      .times(ratio)
      .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN);
    return BigInt(value.toFixed(0));
  });
  const sum = scaled.reduce((accumulator, value) => accumulator + value, 0n);
  let residue = convertedTotal - sum;
  if (residue !== 0n) {
    // Absorb on the largest-magnitude allocation; deterministic by index tie-break.
    let targetIndex = 0;
    let best = -1n;
    for (const [index, value] of scaled.entries()) {
      const magnitude = value < 0n ? -value : value;
      if (magnitude > best) {
        best = magnitude;
        targetIndex = index;
      }
    }
    const target = scaled[targetIndex];
    if (target === undefined) {
      throw new AllocationError("Allocation has no part to absorb the residue");
    }
    scaled[targetIndex] = target + residue;
    residue = 0n;
  }
  // Parts of both signs can each be larger than the total they cancel down
  // to, so a converted total inside the line says nothing about its parts.
  if (scaled.some((value) => (value < 0n ? -value : value) > MAX_MINOR_UNITS)) {
    throw new AllocationError(
      "A converted part of this split is larger than any amount Balancia accepts",
      "valueTooLarge",
    );
  }
  return pairWithAmounts(allocations, scaled);
}
