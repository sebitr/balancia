import { describe, expect, it } from "vitest";
import { DAY_VIEW_ROWS, readDayView } from "./day-view";
import { ID, wholeExport } from "./test-fixtures";

describe("readDayView", () => {
  it("lists entries and repayments newest first, with names from the places", () => {
    const view = readDayView(wholeExport());
    expect(view.ok).toBe(true);
    if (!view.ok) return;
    expect(view.groupName).toBe("Lisbon");
    expect(view.peopleCount).toBe(3);
    const dates = view.entries.map((entry) => entry.date);
    expect(dates).toEqual(dates.slice().sort().reverse());
    const repayment = view.entries.find((entry) => entry.id === ID.payback);
    expect(repayment).toMatchObject({
      kind: "repayment",
      from: ["Ben"],
      to: "Ada",
    });
    const hotel = view.entries.find((entry) => entry.id === ID.hotel);
    expect(hotel?.from).toEqual(["Ada", "Ben"]);
  });

  it("shows the balances the export carried, leaving out whoever is square", () => {
    const view = readDayView({
      ...wholeExport(),
      balances: [
        {
          currency: "EUR",
          entries: [
            { participantId: ID.ada, displayName: "Ada", amount: "1200" },
            { participantId: ID.ben, displayName: "Ben", amount: "-1200" },
            { participantId: ID.cleo, displayName: "Cléo", amount: "0" },
          ],
        },
      ],
    });
    expect(view.ok && view.balances).toEqual([
      {
        currency: "EUR",
        entries: [
          { participantId: ID.ada, displayName: "Ada", amount: "1200" },
          { participantId: ID.ben, displayName: "Ben", amount: "-1200" },
        ],
      },
    ]);
  });

  it("draws at most a page of rows and counts the rest", () => {
    const base = wholeExport();
    const many = Array.from({ length: DAY_VIEW_ROWS + 5 }, (_, index) => ({
      ...base.expenses[1],
      id: `30000000-0000-4000-8000-${String(index + 100).padStart(12, "0")}`,
      recurringExpenseId: null,
    }));
    const view = readDayView({
      ...base,
      expenses: many,
      recurringExpenses: [],
    });
    expect(view.ok && view.entries.length).toBe(DAY_VIEW_ROWS);
    expect(view.ok && view.hidden).toBe(6);
  });

  it("refuses what the restorer would refuse", () => {
    expect(readDayView({ hello: "world" })).toMatchObject({
      ok: false,
      code: "not-an-export",
    });
  });
});
