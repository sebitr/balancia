import Decimal from "decimal.js";
import {
  resolveSplit,
  type SplitInput,
  type SplitInputEntry,
} from "@/modules/expenses/split";

/**
 * How a split is written again when two of its places become one — §10 rule 2
 * of `docs/design/people-across-groups.md`.
 *
 * The amounts are settled before this runs: the kept place's share is the sum
 * of both, and nobody else's moves. What this decides is the split *as it was
 * asked for*, the part the edit form reopens, so that opening the expense and
 * saving it untouched gives every person exactly the amount they have now.
 * Asked for again as an equal split between three, the dinner would re-split —
 * 40 each, not 30, 60 and 30 — and the edit nobody meant to make would move
 * two other people's money.
 *
 * So each method is rewritten the way it reads: an equal split becomes shares
 * of one each and two for the merged person, shares and percentages are added
 * together, exact amounts and adjustments are added together. Then the rewrite is checked by
 * resolving it, and if rounding hands a cent to somebody else — largest
 * remainders fall differently over three weights than over four — the split
 * is written as the exact amounts instead. Exact always resolves to itself, so
 * the guarantee holds for every expense, whatever its total.
 *
 * Pure: no database, so the unit tests can walk every method.
 */

/**
 * The split with `mergedId` folded into `keptId`.
 *
 * `allocations` are the amounts per place once the shares have been added
 * together, which is what the rewrite must resolve to. Returned unchanged
 * when the split does not name the merged place; with the id swapped in
 * place, and nothing else touched, when it names only the merged place.
 */
export function combineSplitInput(
  input: SplitInput,
  total: bigint,
  keptId: string,
  mergedId: string,
  allocations: ReadonlyMap<string, bigint>,
): SplitInput {
  const merged = input.entries.find(
    (entry) => entry.participantId === mergedId,
  );
  if (!merged) return input;
  const kept = input.entries.find((entry) => entry.participantId === keptId);
  if (!kept) {
    return {
      method: input.method,
      entries: input.entries.map((entry) =>
        entry.participantId === mergedId
          ? { ...entry, participantId: keptId }
          : entry,
      ),
    };
  }

  const candidate = addedTogether(input, keptId, mergedId);
  if (candidate && resolvesTo(candidate, total, allocations)) return candidate;
  return exactly(candidate ?? input, keptId, mergedId, allocations);
}

/** Both entries become one, where the first of the two stood. */
function addedTogether(
  input: SplitInput,
  keptId: string,
  mergedId: string,
): SplitInput | null {
  const both = (entry: SplitInputEntry) =>
    entry.participantId === keptId || entry.participantId === mergedId;
  const pair = input.entries.filter(both);
  const sum = (): string | null => {
    try {
      return pair
        .reduce(
          (total, entry) =>
            total.plus(
              new Decimal(
                entry.value ?? (input.method === "adjustment" ? "0" : ""),
              ),
            ),
          new Decimal(0),
        )
        .toString();
    } catch {
      // A value that was never a number. Exact amounts take over below.
      return null;
    }
  };

  let method = input.method;
  let value: string | undefined;
  switch (input.method) {
    case "equal":
      method = "shares";
      value = "2";
      break;
    case "shares":
    case "percentage":
    case "exact":
    // Two adjustments add up, but the two equal parts under them do not
    // become one: the check below keeps this only when the amounts hold.
    case "adjustment": {
      const total = sum();
      if (total === null) return null;
      value = total;
      break;
    }
  }

  const entries: SplitInputEntry[] = [];
  let placed = false;
  for (const entry of input.entries) {
    if (both(entry)) {
      if (placed) continue;
      placed = true;
      entries.push({ participantId: keptId, value });
      continue;
    }
    entries.push(
      input.method === "equal"
        ? { participantId: entry.participantId, value: "1" }
        : entry,
    );
  }
  return { method, entries };
}

/** The same people, each with the amount they now have, as exact parts. */
function exactly(
  shape: SplitInput,
  keptId: string,
  mergedId: string,
  allocations: ReadonlyMap<string, bigint>,
): SplitInput {
  const seen = new Set<string>();
  const entries: SplitInputEntry[] = [];
  for (const entry of shape.entries) {
    const id = entry.participantId === mergedId ? keptId : entry.participantId;
    if (seen.has(id)) continue;
    seen.add(id);
    entries.push({
      participantId: id,
      value: (allocations.get(id) ?? 0n).toString(),
    });
  }
  return { method: "exact", entries };
}

function resolvesTo(
  candidate: SplitInput,
  total: bigint,
  allocations: ReadonlyMap<string, bigint>,
): boolean {
  let resolved;
  try {
    resolved = resolveSplit(total, candidate).allocations;
  } catch {
    return false;
  }
  if (resolved.length !== allocations.size) return false;
  return resolved.every(
    (allocation) =>
      allocations.get(allocation.participantId) === allocation.amount,
  );
}

/**
 * The amounts a split resolves to with two of its places added together —
 * what a recurring template, which keeps no share rows, will give each place
 * once merged.
 */
export function combinedAllocations(
  input: SplitInput,
  total: bigint,
  keptId: string,
  mergedId: string,
): Map<string, bigint> {
  const result = new Map<string, bigint>();
  for (const allocation of resolveSplit(total, input).allocations) {
    const id =
      allocation.participantId === mergedId ? keptId : allocation.participantId;
    result.set(id, (result.get(id) ?? 0n) + allocation.amount);
  }
  return result;
}
