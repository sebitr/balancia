/**
 * What a person has put in against their share, as the lengths of one bar.
 *
 * Worked out from the share and the position alone, which between them already
 * hold everything: what was paid, what was repaid either way and any income.
 * So the bar cannot disagree with the figure at the end of the row, whatever a
 * group's history is made of.
 *
 * Minor units throughout. Only a finished percentage leaves as a number.
 */
export interface Contribution {
  readonly share: bigint;
  /** The part of the share this person has already put in. */
  readonly covered: bigint;
  /** What they put in past their share, which the others owe back. */
  readonly ahead: bigint;
  /** What is missing. */
  readonly owed: bigint;
  /** The bar's whole length. */
  readonly total: bigint;
}

const atLeastZero = (value: bigint) => (value > 0n ? value : 0n);

export function contributionOf(share: bigint, position: bigint): Contribution {
  const ahead = atLeastZero(position);
  const owed = atLeastZero(-position);
  const covered = atLeastZero(share - owed);
  return { share, covered, ahead, owed, total: covered + ahead + owed };
}

/** The longest bar, which every other is drawn against. */
export function scaleOf(contributions: readonly Contribution[]): bigint {
  return contributions.reduce(
    (longest, { total }) => (total > longest ? total : longest),
    0n,
  );
}

/** A length as a percentage of the scale, to two decimals. */
export function percentOf(part: bigint, scale: bigint): number {
  return scale === 0n ? 0 : Number((part * 10000n) / scale) / 100;
}
