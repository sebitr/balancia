import { formatMoney, money } from "@/modules/currencies/money";

/**
 * What somebody still has open, already formatted: every currency they are
 * not square in, and which way the money runs. `mixed` is owing in one
 * currency and owed in another.
 */
export interface Outstanding {
  readonly amounts: string;
  readonly direction: "owes" | "owed" | "mixed";
}

/**
 * What a person is not square in, or null when they are.
 *
 * Said once for everything it blocks: being removed, and leaving, from the
 * People screen or from the group's settings.
 */
export function outstandingFrom(
  balances: readonly {
    readonly minorUnits: string;
    readonly currency: string;
  }[],
  locale: string,
): Outstanding | null {
  if (balances.length === 0) return null;
  return {
    amounts: balances
      .map((balance) => {
        const value = BigInt(balance.minorUnits);
        return formatMoney(
          money(value < 0n ? -value : value, balance.currency),
          { locale },
        );
      })
      .join(", "),
    direction: balances.every((balance) => BigInt(balance.minorUnits) < 0n)
      ? "owes"
      : balances.every((balance) => BigInt(balance.minorUnits) > 0n)
        ? "owed"
        : "mixed",
  };
}
