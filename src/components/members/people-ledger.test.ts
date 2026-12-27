import { describe, expect, it } from "vitest";
import type { BalanceInputExpense } from "@/modules/balances/engine";
import { peopleLedger } from "./people-ledger";

/**
 * The People table's Paid and Share, read off the rows the balances came
 * from: in one currency, the one the group spends in most often, and only
 * over spending.
 */

function entry(
  currency: string,
  payer: [string, bigint],
  shares: [string, bigint][],
  direction: "out" | "in" = "out",
): BalanceInputExpense {
  return {
    id: `${currency}-${payer[0]}-${shares.length}-${direction}`,
    currency,
    direction,
    payers: [{ participantId: payer[0], amount: payer[1] }],
    shares: shares.map(([participantId, amount]) => ({
      participantId,
      amount,
    })),
  };
}

/** Where everybody stands in one currency, as `computeBalances` answers it. */
function standing(currency: string, amounts: Record<string, bigint>) {
  return [
    {
      currency,
      balances: Object.entries(amounts).map(([participantId, amount]) => ({
        participantId,
        amount,
      })),
    },
  ];
}

describe("peopleLedger", () => {
  it("is null for a group that has spent nothing", () => {
    expect(peopleLedger([], ["seb", "ravi"], null, [])).toBeNull();
  });

  it("sums what each person paid and carried, in minor units", () => {
    const ledger = peopleLedger(
      [
        entry(
          "EUR",
          ["seb", 12000n],
          [
            ["seb", 6000n],
            ["ravi", 6000n],
          ],
        ),
        entry(
          "EUR",
          ["ravi", 3000n],
          [
            ["seb", 1500n],
            ["ravi", 1500n],
          ],
        ),
      ],
      ["seb", "ravi", "jonas"],
      null,
      standing("EUR", { seb: 4500n, ravi: -4500n, jonas: 0n }),
    );

    expect(ledger).toEqual({
      currency: "EUR",
      others: [],
      spent: [{ minorUnits: "15000", currency: "EUR" }],
      figures: {
        seb: { paid: "12000", share: "7500", repaid: "0" },
        ravi: { paid: "3000", share: "7500", repaid: "0" },
      },
    });
  });

  it("leads with the currency spent in most often, not the largest sum", () => {
    // One yen row is a larger number than three euro rows put together; it
    // is still not the currency this group lives in.
    const ledger = peopleLedger(
      [
        entry("EUR", ["seb", 1000n], [["seb", 1000n]]),
        entry("EUR", ["seb", 1000n], [["ravi", 1000n]]),
        entry("EUR", ["ravi", 1000n], [["seb", 1000n]]),
        entry("JPY", ["ravi", 900000n], [["ravi", 900000n]]),
      ],
      ["seb", "ravi"],
      null,
      [],
    );

    expect(ledger?.currency).toBe("EUR");
    expect(ledger?.others).toEqual(["JPY"]);
    expect(ledger?.spent).toEqual([
      { minorUnits: "3000", currency: "EUR" },
      { minorUnits: "900000", currency: "JPY" },
    ]);
  });

  it("lets a converted group's base currency lead whenever it is spent in", () => {
    const ledger = peopleLedger(
      [
        entry("CHF", ["seb", 1000n], [["seb", 1000n]]),
        entry("EUR", ["seb", 1000n], [["seb", 1000n]]),
        entry("EUR", ["seb", 1000n], [["seb", 1000n]]),
      ],
      ["seb"],
      "CHF",
      [],
    );

    expect(ledger?.currency).toBe("CHF");
    expect(ledger?.others).toEqual(["EUR"]);
  });

  it("reads what was repaid off the position, from both ends", () => {
    // Ravi owed 60 of a 120 dinner and has paid 40 of it back.
    const ledger = peopleLedger(
      [
        entry(
          "EUR",
          ["seb", 12000n],
          [
            ["seb", 6000n],
            ["ravi", 6000n],
          ],
        ),
      ],
      ["seb", "ravi"],
      null,
      standing("EUR", { seb: 2000n, ravi: -2000n }),
    );

    expect(ledger?.figures.ravi?.repaid).toBe("4000");
    expect(ledger?.figures.seb?.repaid).toBe("-4000");
  });

  it("leaves income out of what was paid, shared and repaid", () => {
    // Neither word survives money coming in: nobody "paid" a refund they
    // received, and their part of it is not a share of the spending.
    const ledger = peopleLedger(
      [
        entry(
          "EUR",
          ["seb", 2000n],
          [
            ["seb", 1000n],
            ["ravi", 1000n],
          ],
        ),
        entry(
          "EUR",
          ["ravi", 5000n],
          [
            ["seb", 2500n],
            ["ravi", 2500n],
          ],
          "in",
        ),
      ],
      ["seb", "ravi"],
      null,
      // Seb is owed 10 of the spending and 25 of the income Ravi holds.
      standing("EUR", { seb: 3500n, ravi: -3500n }),
    );

    expect(ledger?.figures).toEqual({
      seb: { paid: "2000", share: "1000", repaid: "0" },
      ravi: { paid: "0", share: "1000", repaid: "0" },
    });
  });
});
