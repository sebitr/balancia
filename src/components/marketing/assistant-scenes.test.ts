import { describe, expect, it } from "vitest";
import {
  DINNER_FIRST,
  PERSON_IDS,
  YOU,
  ledgerStates,
  sharesOf,
  untangle,
} from "./assistant-scenes";

/**
 * The homepage's scenes are computed, and its headings are not: "Four bills.
 * Twelve IOUs. Three repayments." is a sentence in three languages. This is
 * what keeps the sentence true when somebody changes a bill.
 */
describe("the homepage's scenes", () => {
  const states = ledgerStates();

  it("balances to zero in every state", () => {
    for (const state of states) {
      const sum = PERSON_IDS.reduce(
        (total, id) => total + state.balances[id],
        0n,
      );
      expect(sum).toBe(0n);
    }
  });

  it("changes nothing when the assistant is only asked", () => {
    expect(states[1]).toBe(states[0]);
  });

  it("gives the dinner's two spare cents to the first two people", () => {
    const shares = sharesOf(DINNER_FIRST);
    expect(shares).toEqual({
      sam: 1_598n,
      mina: 1_598n,
      theo: 1_597n,
      ada: 1_597n,
    });
    expect(PERSON_IDS.reduce((sum, id) => sum + shares[id], 0n)).toBe(
      DINNER_FIRST,
    );
  });

  it("starts with three repayments, as the first answer says", () => {
    expect(states[0].transfers).toHaveLength(3);
    expect(states[0].transfers.some((transfer) => transfer.from === YOU)).toBe(
      true,
    );
  });

  it("settles the reader once they repay what the group says they owe", () => {
    const repaid = states[4];
    expect(repaid.balances[YOU]).toBe(0n);
    expect(repaid.entries[0].kind).toBe("repayment");
    expect(repaid.transfers).toHaveLength(2);
    // A repayment moves money without spending any.
    expect(repaid.spent).toBe(states[3].spent);
  });

  it("turns four bills and twelve debts into three repayments", () => {
    const { bills, ious, transfers, iouTotal, transferTotal } = untangle();
    expect(bills).toBe(4);
    expect(ious).toHaveLength(12);
    expect(transfers).toHaveLength(3);
    expect(transferTotal).toBeLessThan(iouTotal);
    // The same group as the hero's third state, so the two scenes agree.
    expect(transfers).toEqual(states[3].transfers);
  });
});
