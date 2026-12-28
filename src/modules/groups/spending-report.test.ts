import { describe, expect, it } from "vitest";
import type { GroupStatsEntryFact } from "./group-stats";
import type { StatsSettlementFact } from "./member-stats";
import {
  computeSpendingReport,
  spendingReportView,
  type SpendingReportInput,
} from "./spending-report";

/**
 * What the statistics page says about a group.
 *
 * Every figure on it is read over the period the page names, with one count of
 * months behind all of them. The page this replaced divided a year by twelve in
 * one card and by thirteen in the next, which is what most of this pins down.
 */

const NOW = new Date("2026-08-21T12:00:00Z");

let sequence = 0;

/** Nora pays, and the three split it, unless a test says otherwise. */
function spend(
  expenseDate: string,
  amount: bigint,
  overrides: Partial<GroupStatsEntryFact> = {},
): GroupStatsEntryFact {
  sequence += 1;
  const third = amount / 3n;
  return {
    id: `e${sequence}`,
    description: "Groceries",
    category: "groceries",
    subcategory: null,
    direction: "out",
    expenseDate,
    createdAt: new Date(`${expenseDate}T10:00:00Z`),
    currency: "EUR",
    payers: [{ participantId: "nora", amount }],
    shares: [
      { participantId: "nora", amount: amount - third * 2n },
      { participantId: "ines", amount: third },
      { participantId: "tomas", amount: third },
    ],
    ...overrides,
  };
}

function repay(settledOn: string, amount: bigint): StatsSettlementFact {
  sequence += 1;
  return {
    id: `s${sequence}`,
    settledOn,
    createdAt: new Date(`${settledOn}T10:00:00Z`),
    currency: "EUR",
    fromParticipantId: "ines",
    toParticipantId: "nora",
    amount,
  };
}

function report(
  facts: readonly GroupStatsEntryFact[],
  overrides: Partial<SpendingReportInput> = {},
) {
  return computeSpendingReport({
    facts,
    settlements: [],
    names: new Map([
      ["nora", "Nora"],
      ["ines", "Inès"],
      ["tomas", "Tomas"],
    ]),
    memberIds: ["nora", "ines", "tomas"],
    selfParticipantId: "nora",
    timezone: "Europe/Zurich",
    now: NOW,
    ...overrides,
  });
}

function period(result: ReturnType<typeof report>, key: string) {
  const found = result.periods.find((candidate) => candidate.key === key);
  if (!found) throw new Error(`no period ${key}`);
  return found;
}

function eur(result: ReturnType<typeof report>, key: string) {
  const found = period(result, key).currencies.find(
    (candidate) => candidate.currency === "EUR",
  );
  if (!found) throw new Error(`no EUR in ${key}`);
  return found;
}

/** A hundred euros on the fifth of every month from `from` to `to`. */
function monthly(from: string, to: string, amount = 10000n) {
  const facts: GroupStatsEntryFact[] = [];
  let [year, month] = from.split("-").map(Number);
  const [lastYear, lastMonth] = to.split("-").map(Number);
  while (year < lastYear || (year === lastYear && month <= lastMonth)) {
    facts.push(spend(`${year}-${String(month).padStart(2, "0")}-05`, amount));
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return facts;
}

describe("the periods a group can be read over", () => {
  it("counts twelve whole months, this one included", () => {
    const year = period(report(monthly("2024-01", "2026-08")), "12m");
    expect(year.from).toBe("2025-09-01");
    expect(year.to).toBe("2026-08-21");
    expect(year.months).toBe(12);
    expect(year.currencies[0].buckets).toHaveLength(12);
  });

  it("offers each calendar year with spending in it, newest first", () => {
    const result = report([
      spend("2023-05-01", 100n),
      spend("2025-05-01", 100n),
      spend("2026-05-01", 100n),
    ]);
    expect(result.periods.map((one) => one.key)).toEqual([
      "12m",
      "2026",
      "2025",
      "2023",
      "all",
    ]);
    expect(period(result, "2025").to).toBe("2025-12-31");
    expect(period(result, "2026").to).toBe("2026-08-21");
  });

  it("starts no earlier than the group's first expense", () => {
    const year = period(report([spend("2026-07-14", 100n)]), "12m");
    expect(year.from).toBe("2026-07-14");
    expect(year.months).toBe(2);
  });

  it("opens on twelve months, or on all time when those are empty", () => {
    expect(report([spend("2026-07-14", 100n)]).opensOn).toBe("12m");
    expect(report([spend("2024-07-14", 100n)]).opensOn).toBe("all");
  });

  it("ends a finished trip on its last day, not today", () => {
    const all = period(
      report([spend("2024-06-12", 100n), spend("2024-06-14", 100n)]),
      "all",
    );
    expect([all.from, all.to]).toEqual(["2024-06-12", "2024-06-14"]);
    expect(report([spend("2024-06-12", 100n)]).ended).toBe(true);
    expect(report([spend("2026-06-12", 100n)]).ended).toBe(false);
  });

  it("offers no choice when every period would say the same", () => {
    expect(
      report([spend("2024-06-12", 100n), spend("2024-06-14", 100n)]).choice,
    ).toBe(false);
    expect(report([spend("2026-08-12", 100n)]).choice).toBe(false);
    expect(report(monthly("2025-01", "2026-08")).choice).toBe(true);
  });

  it("counts nothing dated after today", () => {
    const result = report([
      spend("2026-08-05", 100n),
      spend("2026-09-05", 900n),
      spend("2027-01-05", 900n),
    ]);
    expect(eur(result, "all").totalSpent).toBe(100n);
    expect(result.periods.map((one) => one.key)).not.toContain("2027");
    // The list opened from here must leave it out too.
    expect(period(result, "all").window).toEqual({
      from: null,
      to: "2026-08-21",
    });
  });

  it("has nothing to say for a group with no spending", () => {
    expect(report([]).periods).toEqual([]);
    expect(
      report([spend("2026-08-05", 100n, { direction: "in" })]).periods,
    ).toEqual([]);
  });
});

describe("the bars", () => {
  it("draws weeks up to three months, months to two years, then quarters", () => {
    const result = report(monthly("2020-01", "2026-08"));
    expect(period(result, "3m").granularity).toBe("week");
    expect(period(result, "12m").granularity).toBe("month");
    expect(period(result, "all").granularity).toBe("quarter");
  });

  it("holds each bar inside the period, for the list it opens", () => {
    const year = eur(report(monthly("2025-01", "2026-08")), "2026");
    expect(year.buckets[0]).toMatchObject({
      from: "2026-01-01",
      to: "2026-01-31",
    });
    expect(year.buckets.at(-1)).toMatchObject({
      from: "2026-08-01",
      to: "2026-08-21",
    });

    const weeks = eur(report(monthly("2025-01", "2026-08")), "3m").buckets;
    // The first of June 2026 is a Monday; the period starts with it.
    expect(weeks[0]).toMatchObject({ from: "2026-06-01", to: "2026-06-07" });
  });

  it("draws a month in which nothing was spent", () => {
    const all = eur(
      report([spend("2026-03-05", 100n), spend("2026-08-05", 100n)]),
      "all",
    );
    expect(all.buckets.map((bucket) => bucket.amount)).toEqual([
      100n,
      0n,
      0n,
      0n,
      0n,
      100n,
    ]);
  });

  it("names the entry that made at least half of a bar", () => {
    const facts = [
      ...monthly("2026-01", "2026-08"),
      spend("2026-02-10", 30000n, { id: "roof", description: "Roof" }),
      spend("2026-03-10", 9000n, { description: "Not half" }),
      spend("2026-03-11", 9000n, { description: "Not half either" }),
    ];
    const [, february, march] = eur(report(facts), "2026").buckets;
    expect(february.top).toEqual({
      id: "roof",
      description: "Roof",
      amount: 30000n,
    });
    expect(march.top).toBeNull();
  });

  it("adds up to the total", () => {
    const year = eur(report(monthly("2024-01", "2026-08", 777n)), "12m");
    expect(year.buckets.reduce((sum, one) => sum + one.amount, 0n)).toBe(
      year.totalSpent,
    );
  });
});

describe("the figures beside the chart", () => {
  it("divides per person and month by the months on the chart", () => {
    const year = eur(report(monthly("2024-01", "2026-08", 36000n)), "12m");
    expect(year.totalSpent).toBe(432000n);
    expect(year.perPersonMonth).toBe(432000n / 36n);
  });

  it("takes the median month, empty ones included", () => {
    const facts = [
      spend("2026-01-05", 1000n),
      spend("2026-03-05", 3000n),
      spend("2026-07-05", 90000n),
    ];
    // Eight months, five of them empty.
    expect(eur(report(facts), "2026").ordinaryMonth).toBe(0n);
    expect(
      eur(
        report([
          ...monthly("2026-01", "2026-08", 1000n),
          spend("2026-07-06", 90000n),
        ]),
        "2026",
      ).ordinaryMonth,
    ).toBe(1000n);
  });

  it("keeps income and repayments out of the spending, and counts them", () => {
    const year = eur(
      report(
        [
          ...monthly("2026-01", "2026-08"),
          spend("2026-04-01", 2500n, { direction: "in" }),
        ],
        { settlements: [repay("2026-05-01", 4000n), repay("2025-05-01", 9n)] },
      ),
      "2026",
    );
    expect(year.totalSpent).toBe(80000n);
    expect(year.income).toEqual({ amount: 2500n, count: 1 });
    expect(year.repayments).toEqual({ amount: 4000n, count: 1 });
  });

  it("counts income that came before the first expense", () => {
    const all = eur(
      report([
        spend("2026-06-01", 500n, { direction: "in" }),
        spend("2026-07-01", 100n),
      ]),
      "all",
    );
    expect(all.income).toEqual({ amount: 500n, count: 1 });
  });

  it("counts a repayment made after a finished trip's last expense", () => {
    const all = eur(
      report([spend("2024-06-12", 100n), spend("2024-06-14", 100n)], {
        settlements: [repay("2024-06-30", 60n)],
      }),
      "all",
    );
    expect(all.repayments).toEqual({ amount: 60n, count: 1 });
  });
});

describe("what made it that much", () => {
  const quiet = monthly("2026-01", "2026-08", 1000n);

  it("names the one month that made half of it", () => {
    const year = eur(report([...quiet, spend("2026-07-06", 30000n)]), "2026");
    expect(year.peak).toEqual({ months: ["2026-07-01"], percent: 82 });
  });

  it("names two months together, in the order they came", () => {
    const year = eur(
      report([
        ...quiet,
        spend("2026-07-06", 21000n),
        spend("2026-03-06", 20000n),
      ]),
      "2026",
    );
    expect(year.peak).toEqual({
      months: ["2026-03-01", "2026-07-01"],
      percent: 88,
    });
  });

  it("says nothing when the spending is spread out, or the period short", () => {
    expect(eur(report(quiet), "2026").peak).toBeNull();
    expect(
      eur(report([spend("2026-07-06", 1n), spend("2026-08-06", 900n)]), "12m")
        .peak,
    ).toBeNull();
  });

  it("never rounds up to all of it", () => {
    const year = eur(
      report([...quiet, spend("2026-07-06", 99_000_000n)]),
      "2026",
    );
    expect(year.peak?.percent).toBe(99);
  });
});

describe("against the period before", () => {
  it("reads this year to date against the same dates last year", () => {
    const year = eur(
      report([
        spend("2025-01-02", 1000n),
        // After 21 August, so no part of the comparison.
        spend("2025-10-05", 500000n),
        spend("2026-02-05", 1500n),
      ]),
      "2026",
    );
    expect(year.comparison).toEqual({
      against: "sameDates",
      year: 2025,
      change: "more",
      value: 50,
    });
  });

  it("reads a finished year against the whole one before", () => {
    const year = eur(
      report([spend("2024-01-05", 2000n), spend("2025-12-05", 1000n)]),
      "2025",
    );
    expect(year.comparison).toEqual({
      against: "year",
      year: 2024,
      change: "less",
      value: 50,
    });
  });

  it("speaks in times from double, never in thousands of percent", () => {
    const of = (now: bigint) =>
      eur(
        report([spend("2025-01-05", 1000n), spend("2026-02-05", now)]),
        "2026",
      ).comparison;
    expect(of(2400n)).toMatchObject({ change: "times", value: 2.4 });
    expect(of(33870n)).toMatchObject({ change: "times", value: 34 });
    expect(of(1040n)).toMatchObject({ change: "same" });
  });

  it("stays silent when the group was not there for all of it", () => {
    const year = eur(
      report([spend("2025-03-05", 1000n), spend("2026-02-05", 1000n)]),
      "2026",
    );
    expect(year.comparison).toBeNull();
    expect(eur(report(monthly("2020-01", "2026-08")), "all").comparison).toBe(
      null,
    );
  });

  it("stays silent when nothing was spent then", () => {
    const year = eur(
      report([spend("2024-01-05", 1000n), spend("2026-02-05", 1000n)]),
      "2026",
    );
    expect(year.comparison).toBeNull();
  });
});

describe("who paid", () => {
  it("adds up to the total, somebody who has left included", () => {
    const year = eur(
      report(
        [
          spend("2026-07-05", 3000n),
          spend("2026-07-06", 9000n, {
            payers: [{ participantId: "tomas", amount: 9000n }],
          }),
        ],
        { memberIds: ["nora", "ines"] },
      ),
      "12m",
    );
    expect(year.members.map((one) => [one.name, one.paid])).toEqual([
      ["Tomas", 9000n],
      ["Nora", 3000n],
      ["Inès", 0n],
    ]);
    const sum = (side: "paid" | "share") =>
      year.members.reduce((total, one) => total + one[side], 0n);
    expect(sum("paid")).toBe(year.totalSpent);
    expect(sum("share")).toBe(year.totalSpent);
  });

  it("has figures of the reader's own only when they are in the group", () => {
    const facts = [spend("2026-07-05", 3000n)];
    expect(eur(report(facts), "12m").self).toEqual({
      paid: 3000n,
      share: 1000n,
    });
    expect(
      eur(report(facts, { selfParticipantId: null }), "12m").self,
    ).toBeNull();
  });
});

describe("where it went", () => {
  it("reconciles a category with its subcategories", () => {
    const [home] = eur(
      report([
        spend("2026-07-05", 5000n, { category: "home", subcategory: "rent" }),
        spend("2026-07-06", 700n, { category: "home" }),
        // Retired codes land on what replaced them.
        spend("2026-07-07", 300n, {
          category: "utilities",
          subcategory: "electricity",
        }),
      ]),
      "12m",
    ).categories;
    expect(home).toMatchObject({
      category: "home",
      amount: 6000n,
      percent: 100,
      remainder: 700n,
    });
    expect(home.children.map((child) => child.subcategory)).toEqual([
      "rent",
      "electricity",
    ]);
  });
});

describe("the largest expenses", () => {
  it("lists five, largest first, with who paid and their part of the total", () => {
    const facts = [100n, 700n, 300n, 600n, 200n, 100n].map((amount, index) =>
      spend(`2026-07-0${index + 1}`, amount, { description: `#${index + 1}` }),
    );
    const year = eur(report(facts), "12m");
    expect(year.biggest.map((one) => one.description)).toEqual([
      "#2",
      "#4",
      "#3",
      "#5",
      // Of two the same size, the later.
      "#6",
    ]);
    expect(year.biggest[0]).toMatchObject({
      amount: 700n,
      date: "2026-07-02",
      category: "groceries",
      payers: [{ participantId: "nora", name: "Nora", isSelf: true }],
    });
    expect(year.biggestPercent).toBe(95);
  });
});

describe("several currencies", () => {
  const facts = [
    spend("2026-07-05", 3000n),
    spend("2026-07-05", 90000n, { currency: "JPY" }),
  ];

  it("keeps each apart, busiest first after the lead", () => {
    expect(report(facts).currencies).toEqual(["JPY", "EUR"]);
    expect(report(facts, { leadCurrency: "EUR" }).currencies).toEqual([
      "EUR",
      "JPY",
    ]);
    const year = period(report(facts), "12m");
    expect(
      year.currencies.map((one) => [one.currency, one.totalSpent]),
    ).toEqual([
      ["JPY", 90000n],
      ["EUR", 3000n],
    ]);
  });

  it("leaves out of a period a currency nothing was spent in then", () => {
    const result = report([
      spend("2025-01-05", 3000n),
      spend("2026-07-05", 90000n, { currency: "JPY" }),
    ]);
    expect(
      period(result, "2025").currencies.map((one) => one.currency),
    ).toEqual(["EUR"]);
  });
});

it("crosses to the browser with every amount as a string", () => {
  const view = spendingReportView(report([spend("2026-07-05", 3000n)]));
  expect(() => JSON.stringify(view)).not.toThrow();
  const [first] = view.periods[0].currencies;
  expect(first.totalSpent).toBe("3000");
  expect(first.members[0].paid).toBe("3000");
  expect(first.entryCount).toBe(1);
  expect(first.comparison).toBeNull();
});
