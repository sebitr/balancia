/**
 * How Spliit turns a split into amounts.
 *
 * Its export gives each person a weight, not what they owe, so the amounts have
 * to be worked out again here, and by Spliit's own rule or the balances arrive a
 * cent apart. Written from the behaviour of `src/lib/shares.ts` in
 * spliit-app/spliit as it stood at commit f293974 (November 2026); the rule
 * arrived in 67a8f8d (August 2026):
 *
 *  - the weights are a ratio, whichever way the expense is split;
 *  - everybody first gets their exact part rounded towards negative infinity;
 *  - the units left over go one each to the largest remainders;
 *  - between equal remainders, people are taken in id order, starting at a
 *    place picked by an FNV-1a hash of the expense's id.
 */

export interface Weight {
  readonly id: string;
  readonly weight: bigint;
}

/** 32-bit FNV-1a over the string's UTF-16 code units. */
export function fnv1a(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 0x01000193);
  }
  return hash >>> 0;
}

function floorDivide(numerator: bigint, divisor: bigint): bigint {
  const quotient = numerator / divisor;
  return numerator % divisor < 0n ? quotient - 1n : quotient;
}

/**
 * `amount` divided by `weights`, in whole units that sum to it exactly. Weights
 * are not negative; when they add up to nothing, everybody gets nothing.
 */
export function apportion(
  amount: bigint,
  weights: readonly Weight[],
  expenseId: string | null,
): Map<string, bigint> {
  const total = weights.reduce((sum, entry) => sum + entry.weight, 0n);
  const people = [...weights].sort((a, b) => (a.id < b.id ? -1 : 1));
  if (total === 0n) return new Map(people.map((entry) => [entry.id, 0n]));

  const offset = expenseId ? fnv1a(expenseId) % people.length : 0;
  const parts = people.map((entry, index) => {
    const exact = amount * entry.weight;
    const share = floorDivide(exact, total);
    return {
      id: entry.id,
      share,
      remainder: exact - share * total,
      place: (index - offset + people.length) % people.length,
    };
  });

  let left = parts.reduce((rest, part) => rest - part.share, amount);
  const order = [...parts].sort((a, b) =>
    a.remainder === b.remainder
      ? a.place - b.place
      : a.remainder > b.remainder
        ? -1
        : 1,
  );
  for (const part of order) {
    if (left === 0n) break;
    part.share += 1n;
    left -= 1n;
  }
  return new Map(parts.map((part) => [part.id, part.share]));
}
