import { describe, expect, it } from "vitest";
import { parseSnapshot } from "./schema";
import { ID, wholeExport, type WholeExport } from "./test-fixtures";

/**
 * What a restore refuses, one rule at a time.
 *
 * A restore writes a whole group of somebody's money from a file a browser
 * posted, so the file is believed only once every amount is whole, every
 * total adds up and every reference lands. Each test breaks exactly one thing
 * in a file that is otherwise fine, and checks that it is refused and that
 * the reason says where.
 */

function broken(change: (data: WholeExport) => void): unknown {
  const data = wholeExport();
  change(data);
  return data;
}

function issuesOf(input: unknown): string[] {
  const result = parseSnapshot(input);
  if (result.ok) throw new Error("expected a refusal, got a snapshot");
  if (result.code !== "invalid") throw new Error(`refused as ${result.code}`);
  return [...result.issues];
}

const hotel = (data: WholeExport) => data.expenses[0]!;
const series = (data: WholeExport) => data.recurringExpenses[0]!;

describe("parseSnapshot", () => {
  it("accepts a whole export", () => {
    const result = parseSnapshot(wholeExport());
    expect(result.ok).toBe(true);
  });

  it("accepts a file from before the restore fields, as Export wrote it", () => {
    const data = wholeExport() as Record<string, unknown> & WholeExport;
    for (const person of data.participants) {
      delete (person as Partial<typeof person>).createdAt;
      delete (person as Partial<typeof person>).removedAt;
    }
    for (const entry of data.expenses) {
      const loose = entry as Partial<typeof entry>;
      delete loose.splitInput;
      delete loose.attachments;
      for (const part of [...entry.payers, ...entry.shares]) {
        delete (part as { convertedAmount?: string }).convertedAmount;
      }
    }
    const loose = series(data) as Partial<ReturnType<typeof series>>;
    delete loose.payers;
    delete loose.splitMethod;
    delete loose.splitEntries;
    delete loose.occurrences;

    expect(parseSnapshot(data).ok).toBe(true);
  });

  it("reads ids in upper case as the same ids", () => {
    const result = parseSnapshot(
      broken((data) => {
        data.participants[0]!.id = ID.ada.toUpperCase() as typeof ID.ada;
      }),
    );
    expect(result.ok && result.snapshot.participants[0]?.id).toBe(ID.ada);
  });

  describe("the envelope", () => {
    it("is not an export without a version", () => {
      expect(parseSnapshot({ group: {} })).toEqual({
        ok: false,
        code: "not-an-export",
      });
      expect(parseSnapshot("hello")).toEqual({
        ok: false,
        code: "not-an-export",
      });
      expect(parseSnapshot(null)).toEqual({ ok: false, code: "not-an-export" });
    });

    it("asks for a newer Balancia rather than guessing at a newer format", () => {
      expect(
        parseSnapshot(
          broken((data) => {
            (data.balancia as { exportVersion: number }).exportVersion = 2;
          }),
        ),
      ).toEqual({ ok: false, code: "too-new" });
    });

    it("refuses a version that never existed", () => {
      expect(
        parseSnapshot(
          broken((data) => {
            (data.balancia as { exportVersion: number }).exportVersion = 0;
          }),
        ),
      ).toMatchObject({ ok: false, code: "invalid" });
    });
  });

  describe("amounts", () => {
    it("refuses an amount that is not whole minor units", () => {
      expect(
        issuesOf(broken((data) => void (hotel(data).amount = "300.01"))),
      ).toContainEqual(
        expect.stringMatching(/expenses\.0\.amount: not an integer amount/),
      );
    });

    it("refuses an amount as a number rather than a string", () => {
      expect(
        issuesOf(
          broken((data) => {
            (hotel(data) as { amount: unknown }).amount = 30001;
          }),
        ).length,
      ).toBeGreaterThan(0);
    });

    it("refuses an amount beyond what the forms accept", () => {
      expect(
        issuesOf(
          broken((data) => void (hotel(data).amount = "9999999999999999999")),
        ),
      ).toContainEqual(expect.stringMatching(/amount out of range/));
    });

    it("refuses a negative payer, and allows a negative share", () => {
      expect(
        issuesOf(
          broken((data) => {
            const refund = data.expenses[2]!;
            refund.payers = [
              { participantId: ID.cleo, amount: "1500" },
              { participantId: ID.ada, amount: "-500" },
            ];
          }),
        ),
      ).toContainEqual(expect.stringMatching(/payers\.1\.amount: negative/));

      expect(
        parseSnapshot(
          broken((data) => {
            const refund = data.expenses[2]!;
            refund.shares = [
              { participantId: ID.ada, amount: "1500" },
              { participantId: ID.cleo, amount: "-500" },
            ];
          }),
        ).ok,
      ).toBe(true);
    });

    it("refuses a repayment of nothing", () => {
      expect(
        issuesOf(broken((data) => void (data.settlements[0]!.amount = "0"))),
      ).toContainEqual(expect.stringMatching(/settlements\.0\.amount/));
    });

    it("refuses payers that do not add up to the amount", () => {
      expect(
        issuesOf(
          broken((data) => void (hotel(data).payers[1]!.amount = "10000")),
        ),
      ).toContainEqual("expenses.0.payers: payers do not add up to the amount");
    });

    it("refuses shares that do not add up to the amount, by a cent", () => {
      expect(
        issuesOf(
          broken((data) => void (hotel(data).shares[0]!.amount = "15002")),
        ),
      ).toContainEqual("expenses.0.shares: shares do not add up to the amount");
    });

    it("refuses a recurring expense whose payers do not add up", () => {
      expect(
        issuesOf(broken((data) => void (series(data).payers[0]!.amount = "1"))),
      ).toContainEqual(
        "recurringExpenses.0.payers: payers do not add up to the amount",
      );
    });
  });

  describe("currencies and conversions", () => {
    it("refuses a currency nobody has", () => {
      expect(
        issuesOf(broken((data) => void (hotel(data).currency = "XYZ"))),
      ).toContainEqual(expect.stringMatching(/currency: unsupported currency/));
    });

    it("refuses a converted group with no base currency", () => {
      expect(
        issuesOf(
          broken((data) => {
            (data.group as { baseCurrency: string | null }).baseCurrency = null;
          }),
        ),
      ).toContainEqual(
        "group.baseCurrency: a converted group needs a base currency",
      );
    });

    it("refuses a conversion with its rate missing", () => {
      expect(
        issuesOf(
          broken((data) => {
            (hotel(data) as { exchangeRate: string | null }).exchangeRate =
              null;
          }),
        ),
      ).toContainEqual(
        "expenses.0: a conversion must have its amount, currency and rate",
      );
    });

    it("refuses a rate of zero, and one that is not a decimal", () => {
      expect(
        issuesOf(broken((data) => void (hotel(data).exchangeRate = "0.000"))),
      ).toContainEqual(expect.stringMatching(/rate must be above zero/));
      expect(
        issuesOf(broken((data) => void (hotel(data).exchangeRate = "1e3"))),
      ).toContainEqual(expect.stringMatching(/not a decimal rate/));
    });

    it("refuses converted parts that do not add up to the converted total", () => {
      expect(
        issuesOf(
          broken(
            (data) => void (hotel(data).shares[0]!.convertedAmount = "17502"),
          ),
        ),
      ).toContainEqual("expenses.0.shares: converted shares do not add up");
      expect(
        issuesOf(
          broken((data) => void (hotel(data).payers[0]!.convertedAmount = "1")),
        ),
      ).toContainEqual("expenses.0.payers: converted payers do not add up");
    });

    it("refuses converted parts given for some people and not others", () => {
      expect(
        issuesOf(
          broken((data) => {
            delete (hotel(data).shares[1] as { convertedAmount?: string })
              .convertedAmount;
          }),
        ),
      ).toContainEqual("expenses.0: some converted parts are missing");
    });

    it("refuses converted parts on an entry that was not converted", () => {
      expect(
        issuesOf(
          broken((data) => {
            (
              data.expenses[1]!.shares[0] as { convertedAmount?: string }
            ).convertedAmount = "30000";
          }),
        ),
      ).toContainEqual(
        "expenses.1: converted parts on an entry that was not converted",
      );
    });
  });

  describe("references", () => {
    it("refuses a payer who is not in the file", () => {
      expect(
        issuesOf(
          broken((data) => {
            hotel(data).payers[1]!.participantId =
              "29999999-0000-4000-8000-000000000000" as typeof ID.ben;
          }),
        ),
      ).toContainEqual(
        expect.stringMatching(
          /expenses\.0\.payers\.1: names a person not in the file/,
        ),
      );
    });

    it("refuses a share, a repayment and a series naming somebody unknown", () => {
      const stranger = "29999999-0000-4000-8000-000000000000";
      const issues = issuesOf(
        broken((data) => {
          (
            data.expenses[1]!.shares[2] as { participantId: string }
          ).participantId = stranger;
          (data.settlements[0] as { toParticipantId: string }).toParticipantId =
            stranger;
          (
            series(data).splitEntries[0] as { participantId: string }
          ).participantId = stranger;
        }),
      );
      expect(issues.join("\n")).toMatch(/expenses\.1\.shares\.2/);
      expect(issues.join("\n")).toMatch(/settlements\.0/);
      expect(issues.join("\n")).toMatch(/recurringExpenses\.0/);
    });

    it("refuses the same person twice among an entry's payers", () => {
      expect(
        issuesOf(
          broken((data) => {
            hotel(data).payers[1]!.participantId = ID.ada as typeof ID.ben;
          }),
        ).length,
      ).toBeGreaterThan(0);
    });

    it("refuses two rows with one id", () => {
      expect(
        issuesOf(
          broken((data) => {
            data.expenses[1]!.id = ID.hotel as typeof ID.rent;
          }),
        ),
      ).toContainEqual(expect.stringMatching(/appears twice/));
    });

    it("refuses one receipt listed on two entries", () => {
      expect(
        issuesOf(
          broken((data) => {
            data.expenses[1]!.attachments = [
              { ...hotel(data).attachments[0]! },
            ];
          }),
        ),
      ).toContainEqual(expect.stringMatching(/appears twice/));
    });

    it("refuses a repayment from somebody to themselves", () => {
      expect(
        issuesOf(
          broken((data) => {
            data.settlements[0]!.toParticipantId = ID.ben as typeof ID.ada;
          }),
        ),
      ).toContainEqual(
        "settlements.0: a repayment from somebody to themselves",
      );
    });

    it("takes a repayment between one person's own places only when marked so", () => {
      // What a merge of two places leaves: one person at both ends, marked.
      const merged = parseSnapshot(
        broken((data) => {
          const payback = data.settlements[0]! as {
            toParticipantId: string;
            betweenOwnPlaces?: boolean;
          };
          payback.toParticipantId = ID.ben;
          payback.betweenOwnPlaces = true;
        }),
      );
      expect(
        merged.ok && merged.snapshot.settlements[0]?.betweenOwnPlaces,
      ).toBe(true);

      // The mark on a repayment between two people would hide nothing from the
      // balances, but says something false; refused.
      expect(
        issuesOf(
          broken((data) => {
            (
              data.settlements[0]! as { betweenOwnPlaces?: boolean }
            ).betweenOwnPlaces = true;
          }),
        ),
      ).toContainEqual(
        "settlements.0: marked as between one person's own places, but names two",
      );
    });

    it("refuses a group with nobody in it", () => {
      expect(
        issuesOf(broken((data) => void (data.participants = []))).length,
      ).toBeGreaterThan(0);
    });
  });

  describe("schedules", () => {
    it("refuses a series that ends before it starts", () => {
      expect(
        issuesOf(
          broken((data) => {
            (series(data) as { endDate: string | null }).endDate = "2026-10-01";
          }),
        ),
      ).toContainEqual("recurringExpenses.0: ends before it starts");
    });

    it("refuses a series that ends both on a date and after a count", () => {
      expect(
        issuesOf(
          broken((data) => {
            const entry = series(data) as {
              endDate: string | null;
              occurrenceCount: number | null;
            };
            entry.endDate = "2027-11-05";
            entry.occurrenceCount = 12;
          }),
        ),
      ).toContainEqual(
        "recurringExpenses.0: ends both on a date and after a count",
      );
    });

    it("refuses a week of the month without a weekday", () => {
      expect(
        issuesOf(
          broken((data) => {
            const entry = series(data) as {
              weekOfMonth: number | string | null;
              dayOfMonth: number | null;
            };
            entry.weekOfMonth = "last";
            entry.dayOfMonth = null;
          }),
        ),
      ).toContainEqual(
        expect.stringMatching(/week of the month without a weekday/),
      );
    });

    it("refuses a day that is not on the calendar, and an unknown zone", () => {
      expect(
        issuesOf(
          broken((data) => void (hotel(data).expenseDate = "2026-02-30")),
        ),
      ).toContainEqual(expect.stringMatching(/not a calendar date/));
      expect(
        issuesOf(broken((data) => void (data.group.timezone = "Mars/Olympus"))),
      ).toContainEqual(expect.stringMatching(/unknown timezone/));
    });
  });

  describe("text", () => {
    it("refuses text beyond the limits rather than cutting it", () => {
      expect(
        issuesOf(
          broken((data) => void (hotel(data).description = "x".repeat(10_000))),
        ),
      ).toContainEqual(expect.stringMatching(/expenses\.0\.description/));
    });

    it("drops a decoration it cannot read rather than refusing the group", () => {
      const result = parseSnapshot(
        broken((data) => {
          data.group.icon = "<script>";
          (data.group as { defaultSplit: unknown }).defaultSplit = "nonsense";
        }),
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.snapshot.group.icon).toBeNull();
      expect(result.snapshot.group.defaultSplit).toBeNull();
    });
  });

  it("says at most twenty things, however much is wrong", () => {
    const data = wholeExport();
    data.expenses = Array.from({ length: 50 }, (_, index) => ({
      ...data.expenses[1]!,
      id: `30000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      amount: "1",
    })) as unknown as WholeExport["expenses"];
    expect(issuesOf(data).length).toBeLessThanOrEqual(20);
  });
});
