import { resolveSplit, type SplitInput, type SplitMethod } from "./split";

/**
 * Splits with adjustments, for a client of the mobile API written before them.
 *
 * The published iPhone app knows four methods and sends back what it read. It
 * is therefore told of an exact split, the amounts being the ones the
 * adjustments came to, and an edit of its that returns those same amounts is
 * read as not having touched the split — see `docs/mobile-api.md`. A client
 * that knows the method says so in a header and is told the truth.
 */

export const SPLIT_METHODS_HEADER = "Balancia-Split-Methods";

export function knowsAdjustments(request: Request): boolean {
  return (request.headers.get(SPLIT_METHODS_HEADER) ?? "")
    .split(",")
    .some((name) => name.trim().toLowerCase() === "adjustment");
}

export function methodFor(
  method: SplitMethod,
  adjustments: boolean,
): SplitMethod {
  return method === "adjustment" && !adjustments ? "exact" : method;
}

/** A merge's preview, whose shared expenses name their method. */
export function previewFor<
  Preview extends {
    readonly sharedExpenses: readonly { readonly splitMethod: SplitMethod }[];
  },
>(preview: Preview, adjustments: boolean): Preview {
  return {
    ...preview,
    sharedExpenses: preview.sharedExpenses.map((expense) => ({
      ...expense,
      splitMethod: methodFor(expense.splitMethod, adjustments),
    })),
  };
}

type Entries = SplitInput["entries"];

function amountsOf(total: bigint, entries: Entries) {
  return resolveSplit(total, { method: "adjustment", entries }).allocations;
}

/**
 * The split as exact amounts, in the stored order: the order decides who is
 * given a spare unit, so it has to survive the round trip.
 */
export function asExactSplit(input: SplitInput, total: bigint): SplitInput {
  if (input.method !== "adjustment") return input;
  return {
    method: "exact",
    entries: amountsOf(total, input.entries).map((part) => ({
      participantId: part.participantId,
      value: part.amount.toString(),
    })),
  };
}

/**
 * The stored adjustments, when the exact amounts sent are what they came to:
 * the same people, each on the same figure. A part of nothing may be left out.
 * Null when anything differs, which makes it an edit of the split.
 */
export function keptAdjustment(
  total: bigint,
  stored: Entries,
  sent: Entries,
): Entries | null {
  const given = new Map(sent.map((one) => [one.participantId, one.value]));
  if (given.size !== sent.length) return null;

  let amounts: ReturnType<typeof amountsOf>;
  try {
    amounts = amountsOf(total, stored);
  } catch {
    // Another total than the one they were written for.
    return null;
  }

  let matched = 0;
  for (const part of amounts) {
    const value = given.get(part.participantId);
    if (value === undefined) {
      if (part.amount !== 0n) return null;
      continue;
    }
    if (value !== part.amount.toString()) return null;
    matched += 1;
  }
  return matched === given.size ? stored : null;
}

/**
 * An edit from such a client, with the stored adjustments put back where it
 * did not touch them: an exact split of the same total in the same currency,
 * on the figures it was given. Anything else is left as it was sent.
 */
export function withAdjustmentsKept<
  Input extends {
    readonly amount: string;
    readonly currency: string;
    readonly splitMethod: SplitMethod;
    readonly splitEntries: readonly {
      readonly participantId: string;
      readonly value?: string;
    }[];
  },
>(
  input: Input,
  stored: {
    readonly method: SplitMethod;
    readonly amount: bigint;
    readonly currency: string;
    readonly entries: Entries | null;
  },
): Input {
  if (
    stored.method !== "adjustment" ||
    stored.entries === null ||
    input.splitMethod !== "exact" ||
    input.currency !== stored.currency ||
    input.amount !== stored.amount.toString()
  ) {
    return input;
  }
  const kept = keptAdjustment(
    stored.amount,
    stored.entries,
    input.splitEntries,
  );
  return kept === null
    ? input
    : {
        ...input,
        splitMethod: "adjustment",
        splitEntries: kept.map((one) => ({ ...one })),
      };
}
