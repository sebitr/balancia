export type BalanceTone = "positive" | "negative" | "neutral";

/** Classify signed minor units without crossing a server/client boundary. */
export function toneFor(minorUnits: string | bigint): BalanceTone {
  const value =
    typeof minorUnits === "bigint" ? minorUnits : BigInt(minorUnits);
  if (value > 0n) return "positive";
  if (value < 0n) return "negative";
  return "neutral";
}

export interface ToneStyle {
  /** The figure, the link, the word — text, at 4.5:1 wherever it lands. */
  readonly ink: string;
  /** The bar or the badge — a graphical object, held to 3:1. */
  readonly fill: string;
  /** The wash a badge or chip sits on, with `ink` on top of it. */
  readonly tint: string;
  /**
   * The arithmetic sign for a bare figure with no word beside it. A worded
   * balance takes `BalanceArrow` instead.
   */
  readonly sign: "+" | "−";
  /** The word in the `money` namespace that says it without colour. */
  readonly labelKey: "getsBack" | "owes" | "settledUp";
}

/**
 * What each tone is drawn with, in one place.
 *
 * Ten components used to carry their own copy of this record, and two of
 * them had drifted — one washed its tile at `/10` where the rest used `/15`,
 * another set a figure in the *fill* colour, which is a bar's colour and
 * reads 2.6:1 as text on cream. Neither the classes nor the tokens behind
 * them move any more — the money colours are literals in `globals.css`, the
 * same under every accent — so this is the only mapping a balance needs, and
 * `src/app/token-contrast.test.ts` holds every ink here to its ratio on every
 * surface the tint puts it on.
 *
 * The `sign` and the `labelKey` are not decoration. They are what carries the
 * meaning when the colour cannot: an accent is allowed to sit next to a money
 * colour now, and `AGENTS.md` explains why that had to be accepted.
 *
 * The neutral tone washes with `bg-muted` rather than a colour of its own:
 * settled is the absence of a direction, and a grey tint says so better than
 * a fourth colour would.
 */
export const TONE: Record<BalanceTone, ToneStyle> = {
  positive: {
    ink: "text-positive-ink",
    fill: "bg-positive",
    tint: "bg-positive/15",
    sign: "+",
    labelKey: "getsBack",
  },
  negative: {
    ink: "text-negative-ink",
    fill: "bg-negative",
    tint: "bg-negative/15",
    sign: "−",
    labelKey: "owes",
  },
  neutral: {
    ink: "text-neutral-balance-ink",
    fill: "bg-neutral-balance",
    tint: "bg-muted",
    sign: "−",
    labelKey: "settledUp",
  },
};
