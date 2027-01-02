import { describe, expect, it } from "vitest";
import en from "../../../messages/en.json";
import fr from "../../../messages/fr.json";
import de from "../../../messages/de.json";
import { balanciaJsonAdapter } from "./balancia-json";
import { spliitJsonAdapter } from "./spliit-json";
import { fnv1a } from "./spliit-shares";
import { splitwiseJsonAdapter } from "./splitwise-json";
import {
  ImportParseError,
  type ParsedImport,
  type StagedExpense,
  type StagedSettlement,
} from "./types";

/**
 * Spliit's JSON export, laid out as its export route writes it.
 */

const PEOPLE = [
  { id: "p-ada", name: "Ada" },
  { id: "p-blaise", name: "Blaise" },
  { id: "p-grace", name: "Grace" },
];

type Overrides = Record<string, unknown>;

function expense(overrides: Overrides = {}): Overrides {
  return {
    id: "exp-1",
    createdAt: "2026-07-01T18:00:00.000Z",
    expenseDate: "2026-07-01T00:00:00.000Z",
    title: "Dinner",
    category: { grouping: "Food and Drink", name: "Dining Out" },
    amount: 9000,
    originalAmount: null,
    originalCurrency: null,
    conversionRate: null,
    paidById: "p-ada",
    paidFor: PEOPLE.map((person) => ({ participantId: person.id, shares: 1 })),
    isReimbursement: false,
    splitMode: "EVENLY",
    recurrenceRule: "NONE",
    notes: null,
    ...overrides,
  };
}

function file(expenses: readonly Overrides[], group: Overrides = {}): string {
  return JSON.stringify({
    id: "group-1",
    name: "Lisbon",
    information: null,
    currency: "€",
    currencyCode: "EUR",
    participants: PEOPLE,
    activities: [],
    expenses,
    ...group,
  });
}

const parse = (expenses: readonly Overrides[], group: Overrides = {}) =>
  spliitJsonAdapter.parse(file(expenses, group));

const expensesOf = (parsed: ParsedImport) =>
  parsed.rows.map((entry) => entry.row as StagedExpense);

const settlementsOf = (parsed: ParsedImport) =>
  parsed.rows.map((entry) => entry.row as StagedSettlement);

const owed = (row: StagedExpense) =>
  Object.fromEntries(
    row.shares.map((share) => [share.sourceName, share.amount]),
  );

const codes = (parsed: ParsedImport) =>
  parsed.warnings.map((warning) => warning.code);

const paidFor = (weights: Record<string, number>) =>
  Object.entries(weights).map(([participantId, shares]) => ({
    participantId,
    shares,
  }));

describe("recognising a Spliit file", () => {
  it("knows its own export and no one else's", () => {
    const content = file([expense()]);
    expect(
      spliitJsonAdapter.detect(content, "Spliit Export - 2026-07-02.json"),
    ).toBe(true);
    expect(splitwiseJsonAdapter.detect(content, "export.json")).toBe(false);
    expect(balanciaJsonAdapter.detect(content, "export.json")).toBe(false);
  });

  it("does not claim a Balancia backup or a Splitwise file", () => {
    expect(
      spliitJsonAdapter.detect(
        JSON.stringify({
          balancia: { exportVersion: 1 },
          participants: [],
          expenses: [],
        }),
        "backup.json",
      ),
    ).toBe(false);
    expect(
      spliitJsonAdapter.detect(
        JSON.stringify({ expenses: [{ cost: "1.00", users: [] }] }),
        "splitwise.json",
      ),
    ).toBe(false);
  });

  it("refuses Spliit's CSV and points at the JSON, rather than reading it as Splitwise", () => {
    const csv =
      '﻿"Date","Description","Category","Currency","Cost","Original cost","Original currency","Conversion rate","Is Reimbursement","Split mode","Ada","Blaise"\n' +
      '"2026-07-01","Dinner","Dining Out","EUR",90,,,,"No","Evenly",45,-45\n';
    const older =
      "Date,Description,Category,Currency,Cost,Is Reimbursement,Split mode,Ada\n";
    // Saved again by a spreadsheet set to a locale that separates with ";".
    const resaved = older.replaceAll(",", ";");
    for (const content of [csv, older, resaved]) {
      expect(spliitJsonAdapter.detect(content, "Spliit Export.csv")).toBe(true);
      expect(() => spliitJsonAdapter.parse(content)).toThrow(
        expect.objectContaining({ code: "importSpliitCsv" }),
      );
    }
    expect(
      spliitJsonAdapter.detect(
        "Date,Description,Category,Cost,Currency,Ada\n",
        "splitwise.csv",
      ),
    ).toBe(false);
  });
});

describe("reading a Spliit group", () => {
  it("lists everybody in the group, including whoever has no expense", () => {
    const parsed = parse([
      expense({ paidFor: paidFor({ "p-ada": 1, "p-blaise": 1 }) }),
    ]);
    expect(parsed.participants.map((p) => p.sourceName)).toEqual([
      "Ada",
      "Blaise",
      "Grace",
    ]);
  });

  it("reads an expense", () => {
    const parsed = parse([expense({ notes: "by the river" })]);
    expect(expensesOf(parsed)).toEqual([
      {
        kind: "expense",
        description: "Dinner",
        category: "Dining Out",
        notes: "by the river",
        date: "2026-07-01",
        amount: "9000",
        currency: "EUR",
        payers: [{ sourceName: "Ada", amount: "9000" }],
        shares: [
          { sourceName: "Ada", amount: "3000" },
          { sourceName: "Blaise", amount: "3000" },
          { sourceName: "Grace", amount: "3000" },
        ],
      },
    ]);
    expect(parsed.warnings).toEqual([]);
    expect(parsed.currencies).toEqual(["EUR"]);
  });

  it.each([
    ["BY_SHARES", { "p-ada": 100, "p-blaise": 200 }, "3000", "6000"],
    ["BY_PERCENTAGE", { "p-ada": 2500, "p-blaise": 7500 }, "2250", "6750"],
    ["BY_AMOUNT", { "p-ada": 1, "p-blaise": 8999 }, "1", "8999"],
    ["EVENLY", { "p-ada": 7, "p-blaise": 1 }, "4500", "4500"],
  ])("reads a %s split", (splitMode, weights, ada, blaise) => {
    const parsed = parse([expense({ splitMode, paidFor: paidFor(weights) })]);
    expect(owed(expensesOf(parsed)[0])).toEqual({ Ada: ada, Blaise: blaise });
  });

  it("gives the odd cent to whoever Spliit gave it to", () => {
    const parsed = parse([expense({ id: "abc", amount: 100 })]);
    const names = ["Ada", "Blaise", "Grace"];
    expect(owed(expensesOf(parsed)[0])[names[fnv1a("abc") % 3]]).toBe("34");
    expect(codes(parsed)).toEqual([]);
  });

  it("says so when an older file has no expense id to settle the odd cent by", () => {
    const parsed = parse([
      expense({ id: undefined, amount: 100 }),
      expense({ id: undefined, amount: 90 }),
    ]);
    expect(owed(expensesOf(parsed)[0])).toEqual({
      Ada: "34",
      Blaise: "33",
      Grace: "33",
    });
    expect(parsed.warnings).toMatchObject([
      { code: "spliitRounding", params: { count: 1 } },
    ]);
  });

  it("drops a share that came to nothing", () => {
    const parsed = parse([expense({ id: undefined, amount: 2 })]);
    expect(expensesOf(parsed)[0].shares).toHaveLength(2);
  });

  it("reads the oldest layout, without ids, notes or a currency code", () => {
    const content = JSON.stringify({
      id: "g",
      name: "Lisbon",
      currency: "€",
      participants: PEOPLE,
      expenses: [
        {
          expenseDate: "2024-01-20T00:00:00.000Z",
          title: "Taxi",
          category: { grouping: "Transportation", name: "Taxi" },
          amount: 3000,
          paidById: "p-grace",
          paidFor: paidFor({ "p-ada": 1, "p-grace": 1 }),
          isReimbursement: false,
          splitMode: "EVENLY",
        },
      ],
    });
    expect(spliitJsonAdapter.detect(content, "x.json")).toBe(true);
    const parsed = spliitJsonAdapter.parse(content);
    expect(expensesOf(parsed)[0]).toMatchObject({
      date: "2024-01-20",
      currency: "EUR",
      amount: "3000",
    });
  });

  it("numbers namesakes the same way whatever order the file lists them in", () => {
    const twins = [
      { id: "b", name: "Alex" },
      { id: "a", name: "alex " },
    ];
    const rows = [expense({ paidById: "a", paidFor: paidFor({ b: 1 }) })];
    for (const participants of [twins, [...twins].reverse()]) {
      const parsed = parse(rows, { participants });
      expect(expensesOf(parsed)[0].payers[0].sourceName).toBe("alex");
      expect(expensesOf(parsed)[0].shares[0].sourceName).toBe("Alex (2)");
      expect(codes(parsed)).toEqual(["numberedNames"]);
    }
  });

  it("reads money that came in as income", () => {
    const parsed = parse([expense({ id: undefined, amount: -100 })]);
    expect(expensesOf(parsed)[0]).toMatchObject({
      direction: "in",
      amount: "100",
      category: null,
      payers: [{ sourceName: "Ada", amount: "100" }],
    });
    // Spliit floors towards negative infinity, so the odd units go with the
    // two it did not give them to when spending.
    expect(owed(expensesOf(parsed)[0])).toEqual({
      Ada: "33",
      Blaise: "33",
      Grace: "34",
    });
  });

  it("keeps formulae and markup as the text they are", () => {
    const parsed = parse(
      [
        expense({
          title: '=HYPERLINK("http://example.com")',
          category: { grouping: "x", name: "constructor" },
        }),
      ],
      {
        participants: [
          { id: "p-ada", name: "=cmd|' /C calc'!A0" },
          ...PEOPLE.slice(1),
        ],
      },
    );
    expect(expensesOf(parsed)[0].description).toBe(
      '=HYPERLINK("http://example.com")',
    );
    expect(parsed.participants[0].sourceName).toBe("=cmd|' /C calc'!A0");
  });
});

describe("reimbursements", () => {
  const repayment = (overrides: Overrides = {}) =>
    expense({
      title: "Reimbursement",
      isReimbursement: true,
      paidById: "p-blaise",
      paidFor: paidFor({ "p-ada": 1 }),
      amount: 2500,
      ...overrides,
    });

  it("reads one as a payment", () => {
    expect(settlementsOf(parse([repayment()]))).toEqual([
      {
        kind: "settlement",
        date: "2026-07-01",
        amount: "2500",
        currency: "EUR",
        fromSourceName: "Blaise",
        toSourceName: "Ada",
        notes: "Reimbursement",
      },
    ]);
  });

  it("reads one to several people as one payment each, and leaves out the payer's own part", () => {
    const parsed = parse([
      repayment({
        amount: 3000,
        paidFor: paidFor({ "p-ada": 1, "p-blaise": 1, "p-grace": 1 }),
      }),
    ]);
    expect(
      settlementsOf(parsed).map((row) => [
        row.fromSourceName,
        row.toSourceName,
        row.amount,
      ]),
    ).toEqual([
      ["Blaise", "Ada", "1000"],
      ["Blaise", "Grace", "1000"],
    ]);
    expect(codes(parsed)).toEqual(["paymentPairs"]);
  });

  it("keeps what one was in another currency", () => {
    const parsed = parse([
      repayment({
        amount: 1104,
        originalAmount: 1200,
        originalCurrency: "USD",
        conversionRate: "0.92",
      }),
    ]);
    expect(settlementsOf(parsed)[0].notes).toBe(
      "Reimbursement\nUSD 12.00 × 0.92",
    );
    expect(codes(parsed)).toEqual(["spliitConverted"]);
  });

  it("turns a negative one round", () => {
    const parsed = parse([repayment({ amount: -2500 })]);
    expect(settlementsOf(parsed)[0]).toMatchObject({
      fromSourceName: "Ada",
      toSourceName: "Blaise",
      amount: "2500",
    });
  });

  it("skips one to the payer alone", () => {
    const parsed = parse([repayment({ paidFor: paidFor({ "p-blaise": 1 }) })]);
    expect(parsed.rows).toEqual([]);
    expect(codes(parsed)).toEqual(["paymentSelf"]);
  });
});

describe("currencies", () => {
  it.each([
    // Spliit counts yen and dinars in their own smallest units, as we do.
    ["JPY", 1000, "1000", ["334", "333", "333"]],
    ["KWD", 10000, "10000", ["3334", "3333", "3333"]],
    // And counts forints whole, where Balancia keeps two decimals.
    ["HUF", 1000, "100000", ["33400", "33300", "33300"]],
  ])("reads %s to the unit", (currencyCode, amount, total, shares) => {
    const row = expensesOf(
      parse([expense({ id: undefined, amount })], { currencyCode }),
    )[0];
    expect(row.amount).toBe(total);
    expect(row.shares.map((share) => share.amount)).toEqual(shares);
  });

  it("takes a symbol that names one currency", () => {
    for (const [currency, code] of [
      ["€", "EUR"],
      ["CHF", "CHF"],
    ]) {
      const parsed = parse([expense()], { currency, currencyCode: "" });
      expect(parsed.currencies).toEqual([code]);
    }
  });

  it("refuses a symbol that could be several currencies", () => {
    // "all" and "Bob" spell ISO codes, and are not how anybody types one.
    for (const currency of ["$", "kr", "all", "Bob", ""]) {
      expect(() =>
        parse([expense()], { currency, currencyCode: null }),
      ).toThrow(expect.objectContaining({ code: "importSpliitNoCurrency" }));
    }
  });

  it("refuses a currency this server does not know", () => {
    expect(() => parse([expense()], { currencyCode: "XYZ" })).toThrow(
      expect.objectContaining({ code: "importSpliitCurrency" }),
    );
  });

  it("skips, rather than rounds, an amount finer than the currency holds", () => {
    // A symbol typed as "JPY" is counted in hundredths by Spliit.
    const parsed = parse(
      [expense({ amount: 30000 }), expense({ id: "exp-2", amount: 30050 })],
      { currency: "JPY", currencyCode: null },
    );
    expect(expensesOf(parsed).map((row) => row.amount)).toEqual(["300"]);
    expect(parsed.warnings).toMatchObject([
      { rowNumber: 2, code: "precision", params: { currency: "JPY" } },
    ]);
  });

  it.each([
    ["in minor units, as Spliit writes it now", 1200],
    ["in whole units, as older versions wrote it", 12],
  ])("notes the original amount %s", (_label, originalAmount) => {
    const parsed = parse([
      expense({
        amount: 1104,
        originalAmount,
        originalCurrency: "USD",
        conversionRate: "0.92",
        notes: "taxi",
      }),
    ]);
    expect(expensesOf(parsed)[0]).toMatchObject({
      amount: "1104",
      currency: "EUR",
      notes: "taxi\nUSD 12.00 × 0.92",
    });
    expect(parsed.warnings).toMatchObject([
      { code: "spliitConverted", params: { count: 1 } },
    ]);
  });

  it("leaves out an original amount that does not fit the total", () => {
    const parsed = parse([
      expense({
        originalAmount: 5,
        originalCurrency: "USD",
        conversionRate: "0.92",
      }),
    ]);
    expect(expensesOf(parsed)[0].notes).toBeNull();
  });
});

describe("what cannot be brought across", () => {
  it.each([
    [{ amount: 12.5 }, "amount"],
    [{ amount: "90.00" }, "amount"],
    [{ amount: 0 }, "amount"],
    [{ amount: 2 ** 53 }, "amount"],
    [{ expenseDate: "2026-02-30T00:00:00.000Z" }, "date"],
    [{ expenseDate: null }, "date"],
    [{ paidById: "p-nobody" }, "people"],
    [{ paidFor: paidFor({ "p-nobody": 1 }) }, "people"],
    [{ paidFor: [] }, "nobody"],
    [{ splitMode: "BY_AMOUNT", paidFor: paidFor({ "p-ada": -1 }) }, "people"],
    [{ splitMode: "BY_SHARES", paidFor: paidFor({ "p-ada": 0 }) }, "nobody"],
    [{ splitMode: "BY_WEIGHT" }, "splitUnknown"],
  ])("skips %j and says why", (overrides, code) => {
    const parsed = parse([expense(overrides)]);
    expect(parsed.rows).toEqual([]);
    expect(codes(parsed)).toEqual([code]);
  });

  it("survives values that cannot be turned into text", () => {
    const trap = { toString: 1, valueOf: 1 };
    expect(codes(parse([expense({ splitMode: trap })]))).toEqual([
      "splitUnknown",
    ]);
    const parsed = parse([
      expense({
        originalAmount: 100,
        originalCurrency: "USD",
        conversionRate: trap,
      }),
    ]);
    expect(expensesOf(parsed)[0].notes).toBeNull();
  });

  it("skips an entry that is not an object", () => {
    const parsed = parse([expense(), null as unknown as Overrides]);
    expect(parsed.rows).toHaveLength(1);
    expect(codes(parsed)).toEqual(["unreadable"]);
  });

  it("says that repeating expenses come in without their schedule", () => {
    const parsed = parse([expense({ recurrenceRule: "MONTHLY" })]);
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.warnings).toMatchObject([
      { code: "spliitRecurring", params: { count: 1 } },
    ]);
  });

  it("refuses a file in words every language has", () => {
    const refusals = [
      () => spliitJsonAdapter.parse("{"),
      () => spliitJsonAdapter.parse('{"a":1}'),
      () => spliitJsonAdapter.parse("Date,Is Reimbursement,Split mode\n"),
      () => parse([expense()], { currency: "$", currencyCode: null }),
      () => parse([expense()], { currencyCode: "XYZ" }),
      () => parse([], { participants: [] }),
    ];
    for (const refuse of refusals) {
      let thrown: unknown;
      try {
        refuse();
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(ImportParseError);
      const refusal = thrown as ImportParseError;
      for (const catalogue of [en, fr, de]) {
        const sentence = (catalogue.serverErrors as Record<string, string>)[
          refusal.code
        ];
        expect(sentence, refusal.code).toBeTruthy();
        for (const name of Object.keys(refusal.params ?? {})) {
          expect(sentence).toContain(`{${name}}`);
        }
      }
    }
  });
});
