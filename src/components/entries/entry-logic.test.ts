import { describe, expect, it } from "vitest";
import type { ClassificationResult } from "@/modules/categorization";
import {
  amountIn,
  categoryShortlist,
  confirmationKey,
  directionOf,
  equalShare,
  hasAmount,
  noteAfterTypeSwitch,
  primaryActionKey,
  readPastedAmount,
  resetsForType,
  sanitiseAmount,
  summariseSplit,
} from "./entry-logic";

/**
 * Retypes a string one character at a time, the way the field actually fills.
 *
 * Sanitising the finished string is not the same test: every intermediate
 * value is also state the field holds and re-renders, so a rule that only
 * holds for the complete amount would still lose characters while typing.
 */
const type = (keys: string, currency = "CHF"): string =>
  [...keys].reduce(
    (text, key) => sanitiseAmount(text + key, currency, text),
    "",
  );

/** Every value the field holds on the way there, one per key. */
const keystrokes = (keys: string, currency = "CHF"): string[] => {
  const held: string[] = [];
  let text = "";
  for (const key of keys) {
    text = sanitiseAmount(text + key, currency, text);
    held.push(text);
  }
  return held;
};

describe("sanitiseAmount", () => {
  it("builds an amount character by character", () => {
    expect(type("8460")).toBe("8460");
    expect(type("84.60")).toBe("84.60");
  });

  it("keeps a point with nothing behind it yet", () => {
    expect(sanitiseAmount("84.", "CHF")).toBe("84.");
  });

  it("turns a leading point into an explicit zero", () => {
    expect(type(".5")).toBe("0.5");
  });

  /** The decimal key is a comma on most of Europe's keyboards. */
  it("takes a comma for the decimal separator", () => {
    expect(sanitiseAmount("84,60", "CHF")).toBe("84.60");
  });

  it("drops anything that is not a digit or a separator", () => {
    expect(sanitiseAmount("CHF 84.60", "CHF")).toBe("84.60");
    expect(sanitiseAmount("-1e5", "CHF")).toBe("15");
  });

  it("refuses a second decimal point", () => {
    expect(type("1.2.3")).toBe("1.23");
  });

  it("stops at the currency's precision", () => {
    expect(type("1.234")).toBe("1.23");
  });

  /**
   * The prototype hardcodes two decimals. Yen has none, and a form that lets
   * someone type ¥1200.50 only fails once the server sees it.
   */
  it("gives a currency with no minor unit no decimal point at all", () => {
    expect(type("1200.50", "JPY")).toBe("120050");
    expect(sanitiseAmount("1200.50", "JPY")).toBe("1200");
  });

  it("allows the third decimal a currency actually has", () => {
    expect(type("1.234", "BHD")).toBe("1.234");
    expect(type("1.2345", "BHD")).toBe("1.234");
  });

  /**
   * Eight digits was ample in euros. In dong it is a few thousand of them, and
   * the ninth vanished without a word: 150,000,000 was saved as 15,000,000.
   */
  it("takes a figure in a currency of large numbers whole", () => {
    expect(type("150000000", "VND")).toBe("150000000");
    expect(type("1250000000.50", "IDR")).toBe("1250000000.50");
    expect(sanitiseAmount("₫ 150.000.000", "VND")).toBe("150000000");
  });

  it("changes nothing about an amount already there when a key is pressed", () => {
    expect(sanitiseAmount("125000000", "VND", "12500000")).toBe("125000000");
  });

  /** Fifteen digits in all, so the longest figure still fits a narrow phone. */
  it("stops at fifteen digits, the currency's own decimals among them", () => {
    expect(type("1234567890123456", "JPY")).toBe("123456789012345");
    expect(type("12345678901234.56", "CHF")).toBe("1234567890123.56");
    expect(type("1234567890123.567", "BHD")).toBe("123456789012.567");
  });

  /** Shortened, it would be another amount, and one that looks right. */
  it("keeps what was there rather than shortening a figure too long to hold", () => {
    expect(sanitiseAmount("9120000000000000", "CHF", "20.00")).toBe("20.00");
    expect(sanitiseAmount("9120000000000000", "CHF")).toBe("");
  });

  it("replaces a lone leading zero rather than growing it", () => {
    expect(type("05")).toBe("5");
    expect(type("0.5")).toBe("0.5");
  });

  it("survives a backspace back to empty", () => {
    expect(sanitiseAmount("84.6", "CHF")).toBe("84.6");
    expect(sanitiseAmount("8", "CHF")).toBe("8");
    expect(sanitiseAmount("", "CHF")).toBe("");
  });
});

/**
 * A figure copied out of a banking app or a receipt arrives grouped, and every
 * mark in it used to be read as the decimal: "1.234,56 €" was saved as 1.23.
 */
describe("sanitiseAmount with thousands grouped", () => {
  it("reads the last of two different marks as the decimal", () => {
    expect(sanitiseAmount("1,234.56", "USD")).toBe("1234.56");
    expect(sanitiseAmount("1.234,56", "EUR")).toBe("1234.56");
    expect(sanitiseAmount("1.234.567,89", "EUR")).toBe("1234567.89");
  });

  it("reads one mark between groups of three as grouping", () => {
    expect(sanitiseAmount("1,234,567", "USD")).toBe("1234567");
    expect(sanitiseAmount("1.234.567", "EUR")).toBe("1234567");
  });

  /** None of them can be a decimal, so they never needed telling apart. */
  it("drops spaces and apostrophes, which only ever group", () => {
    expect(sanitiseAmount("1 234,56", "EUR")).toBe("1234.56");
    expect(sanitiseAmount("1\u202f234,56", "EUR")).toBe("1234.56");
    expect(sanitiseAmount("1\u00a0234,56", "EUR")).toBe("1234.56");
    expect(sanitiseAmount("1'234.50", "CHF")).toBe("1234.50");
    // The typographic apostrophe, which is what `Intl` writes for de-CH.
    expect(sanitiseAmount("1\u2019234.50", "CHF")).toBe("1234.50");
    expect(sanitiseAmount("1\u202f234\u202f567,89", "EUR")).toBe("1234567.89");
  });

  it("ignores the currency written around the figure", () => {
    expect(sanitiseAmount("€ 1.234,56", "EUR")).toBe("1234.56");
    expect(sanitiseAmount("1.234,56 €", "EUR")).toBe("1234.56");
    expect(sanitiseAmount("1,234.56 USD", "USD")).toBe("1234.56");
    expect(sanitiseAmount("CHF 1'234.50", "CHF")).toBe("1234.50");
  });

  it("still stops at the currency's precision", () => {
    expect(sanitiseAmount("¥1,234,567", "JPY")).toBe("1234567");
    expect(sanitiseAmount("1.234.567", "JPY")).toBe("1234567");
    expect(sanitiseAmount("1,234.56", "JPY")).toBe("1234");
    expect(sanitiseAmount("1,234.567", "BHD")).toBe("1234.567");
    expect(sanitiseAmount("1.234,5", "BHD")).toBe("1234.5");
    expect(sanitiseAmount("1.234.567", "BHD")).toBe("1234567");
    expect(sanitiseAmount("1,234.5678", "BHD")).toBe("1234.567");
  });

  /** Yen has no decimals, so a mark before three digits can only group. */
  it("reads a single mark as thousands where there are no decimals", () => {
    expect(sanitiseAmount("¥12,000", "JPY")).toBe("12000");
    expect(sanitiseAmount("12.000", "CLP")).toBe("12000");
    // Not three digits, or nothing before them to group: a decimal after all.
    expect(sanitiseAmount("12.5", "JPY")).toBe("12");
    expect(sanitiseAmount("0.500", "JPY")).toBe("0");
    expect(sanitiseAmount("1200.500", "JPY")).toBe("1200");
  });

  /**
   * Three digits after the mark cannot be cents. Typed, the first two of them
   * already are; pasted whole, the figure is somebody else's, thousands and all.
   */
  it("reads a single mark before three digits as thousands when it was pasted", () => {
    expect(readPastedAmount("1,234", "USD", "")).toBe("1234");
    expect(readPastedAmount("€ 1.234", "EUR", "")).toBe("1234");
    expect(readPastedAmount("12,50", "EUR", "")).toBe("12.50");
    expect(readPastedAmount("0.125", "EUR", "")).toBe("0.12");
    // A dinar has three decimals, and there it stays ambiguous.
    expect(readPastedAmount("1.234", "BHD", "")).toBe("1.234");
  });

  /** One convention's decimal is the other's thousand. */
  it("leaves a single mark exactly as ambiguous as before", () => {
    expect(sanitiseAmount("1.234", "CHF")).toBe("1.23");
    expect(sanitiseAmount("1,234", "CHF")).toBe("1.23");
    expect(sanitiseAmount("1,234", "BHD")).toBe("1.234");
  });

  /**
   * The field rewrites itself on every key, so a mark typed by hand is a
   * decimal point from the moment it lands, and what follows is held to that.
   * Nothing typed ever holds a grouped figure for a later key to reread, which
   * is the point: the amount never jumps under the reader's finger.
   */
  it("never jumps while a grouped figure is typed by hand", () => {
    const decimals = ["1", "1.", "1.2", "1.23", "1.23", "1.23", "1.23"];
    expect(keystrokes("1,234.5")).toEqual(decimals);
    expect(keystrokes("1,234.56")).toEqual([...decimals, "1.23"]);
    expect(keystrokes("1.234,56")).toEqual([...decimals, "1.23"]);

    const dinars = ["1", "1.", "1.2", "1.23", "1.234", "1.234", "1.234"];
    expect(keystrokes("1,234.56", "BHD")).toEqual([...dinars, "1.234"]);
    expect(keystrokes("1.234,56", "BHD")).toEqual([...dinars, "1.234"]);
  });

  /** Yen has no decimal, so a typed mark is dropped and the digits carry on. */
  it("lets grouping be typed in a currency with no minor unit", () => {
    const yen = ["1", "1", "12", "123", "1234", "1234", "12345", "123456"];
    expect(keystrokes("1,234,567", "JPY")).toEqual([...yen, "1234567"]);
    expect(keystrokes("1.234.567", "JPY")).toEqual([...yen, "1234567"]);
  });

  /**
   * A comma landing on an amount that already has its point is a stray key,
   * not a German figure. Read as one, "84.6," would become 846.
   */
  it("does not reread a point as grouping when a comma is added to it", () => {
    expect(sanitiseAmount("84.6,", "CHF")).toBe("84.6");
    expect(sanitiseAmount("84.6,0", "CHF")).toBe("84.60");
    expect(sanitiseAmount("1.234,", "BHD")).toBe("1.234");
    expect(type("1.2,3")).toBe("1.23");
  });
});

/** An amount the form already holds, whose point is known to be a decimal. */
describe("amountIn", () => {
  it("cuts the decimals the new currency does not have", () => {
    expect(amountIn("84.60", "JPY")).toBe("84");
    expect(amountIn("84.60", "BHD")).toBe("84.60");
  });

  it("never takes the point of three decimals for a thousands mark", () => {
    expect(amountIn("1.234", "JPY")).toBe("1");
    expect(amountIn("1.234", "EUR")).toBe("1.23");
  });
});

describe("hasAmount", () => {
  it("is false for empty, zero and punctuation alone", () => {
    expect(hasAmount("")).toBe(false);
    expect(hasAmount("0")).toBe(false);
    expect(hasAmount("0.00")).toBe(false);
    expect(hasAmount(".")).toBe(false);
  });

  it("is true as soon as there is something to save", () => {
    expect(hasAmount("0.01")).toBe(true);
    expect(hasAmount("84.60")).toBe(true);
  });
});

describe("summariseSplit", () => {
  it("leads with what each person carries on an equal split", () => {
    expect(
      summariseSplit({
        method: "equal",
        participantCount: 3,
        eachFormatted: "28.20",
      }),
    ).toEqual({ key: "equalEach", params: { count: 3, amount: "28.20" } });
  });

  it("names the method on the others", () => {
    expect(summariseSplit({ method: "exact", participantCount: 3 }).key).toBe(
      "exactAmounts",
    );
    expect(
      summariseSplit({ method: "percentage", participantCount: 3 }).key,
    ).toBe("percentages");
    expect(summariseSplit({ method: "shares", participantCount: 3 }).key).toBe(
      "shares",
    );
  });

  it("says so when the split came from the receipt", () => {
    expect(
      summariseSplit({ method: "exact", participantCount: 3, byItem: true })
        .key,
    ).toBe("byItem");
  });

  /** "Mine only" income, and any entry that covers one person. */
  it("does not talk about splitting when there is nobody to split with", () => {
    expect(summariseSplit({ method: "equal", participantCount: 1 }).key).toBe(
      "justOne",
    );
  });

  /**
   * Nobody is not one person. "Nobody else's balance moves" is true of an
   * empty split and tells the reader nothing about why it will not save.
   */
  it("tells an empty split apart from a one-person one", () => {
    expect(summariseSplit({ method: "equal", participantCount: 0 }).key).toBe(
      "nobody",
    );
  });

  /**
   * The sheet can be closed on a split that does not add up, so the row has
   * to carry the sheet's own sentence — not "Split by exact amounts · 3
   * people" over a split €20 out.
   */
  it("carries what the sheet says is wrong, as a warning", () => {
    expect(
      summariseSplit({
        method: "exact",
        participantCount: 3,
        problem: {
          key: "overTheTotal",
          params: { amount: "€20.00" },
          tone: "error",
        },
      }),
    ).toEqual({
      key: "exactOver",
      params: { amount: "€20.00" },
      warning: true,
    });
    expect(
      summariseSplit({
        method: "exact",
        participantCount: 1,
        problem: {
          key: "stillToAssign",
          params: { amount: "€5.00" },
          tone: "error",
        },
      }).key,
    ).toBe("exactLeft");
    expect(
      summariseSplit({
        method: "shares",
        participantCount: 3,
        problem: { key: "sharesAllZero", tone: "error" },
      }).key,
    ).toBe("sharesZero");
    expect(
      summariseSplit({
        method: "percentage",
        participantCount: 3,
        problem: { key: "unreadable", tone: "error" },
      }),
    ).toEqual({
      key: "unreadable",
      params: { method: "percentage" },
      warning: true,
    });
  });

  it("leaves a rounding note to the sheet", () => {
    expect(
      summariseSplit({
        method: "equal",
        participantCount: 3,
        eachFormatted: "28.21",
        problem: { key: "roundedUp", params: {}, tone: "info" },
      }),
    ).toEqual({ key: "equalEach", params: { count: 3, amount: "28.21" } });
  });

  it("marks an empty split as one that cannot be saved", () => {
    expect(
      summariseSplit({ method: "equal", participantCount: 0 }).warning,
    ).toBe(true);
  });

  /** €100 three ways: two people carry 33.33, so "33.34 each" was untrue. */
  it("says about when an equal split is a cent apart", () => {
    expect(
      summariseSplit({
        method: "equal",
        participantCount: 3,
        eachFormatted: "CHF 33.33",
        eachExact: false,
      }),
    ).toEqual({
      key: "equalAbout",
      params: { count: 3, amount: "CHF 33.33" },
    });
  });
});

describe("equalShare", () => {
  const share = (amount: bigint) => ({
    amount,
    formatted: `CHF ${(Number(amount) / 100).toFixed(2)}`,
  });

  it("is exact when everybody carries the same", () => {
    expect(equalShare([share(2820n), share(2820n), share(2820n)])).toEqual({
      formatted: "CHF 28.20",
      exact: true,
    });
  });

  /** The first allocation is the one that took the spare cent. */
  it("names what most people carry, not the first allocation", () => {
    expect(equalShare([share(3334n), share(3333n), share(3333n)])).toEqual({
      formatted: "CHF 33.33",
      exact: false,
    });
    expect(equalShare([share(6667n), share(6667n), share(6666n)])).toEqual({
      formatted: "CHF 66.67",
      exact: false,
    });
  });

  it("takes the first figure on a tie", () => {
    expect(equalShare([share(1n), share(0n)])).toEqual({
      formatted: "CHF 0.01",
      exact: false,
    });
  });

  it("has nothing to say of nobody", () => {
    expect(equalShare([])).toBeNull();
  });
});

describe("directionOf", () => {
  it("maps the two entry types that reach the ledger", () => {
    expect(directionOf("expense")).toBe("out");
    expect(directionOf("income")).toBe("in");
  });

  it("gives a settlement no direction — it is neither", () => {
    expect(directionOf("settle")).toBeNull();
  });
});

describe("primaryActionKey", () => {
  it("changes with the type and with recurrence", () => {
    expect(primaryActionKey("expense", false)).toBe("addExpense");
    expect(primaryActionKey("expense", true)).toBe("saveRecurringExpense");
    expect(primaryActionKey("income", false)).toBe("addIncome");
    expect(primaryActionKey("income", true)).toBe("saveRecurringIncome");
  });

  it("ignores recurrence on a settlement, which cannot repeat", () => {
    expect(primaryActionKey("settle", false)).toBe("recordPayment");
    expect(primaryActionKey("settle", true)).toBe("recordPayment");
  });
});

describe("confirmationKey", () => {
  it("matches what was actually saved", () => {
    expect(confirmationKey("expense")).toBe("expenseAdded");
    expect(confirmationKey("income")).toBe("incomeAdded");
    expect(confirmationKey("settle")).toBe("paymentRecorded");
  });

  it("says an edit was saved, whatever the entry", () => {
    expect(confirmationKey("expense", true)).toBe("changesSaved");
    expect(confirmationKey("settle", true)).toBe("changesSaved");
  });
});

describe("resetsForType", () => {
  it("keeps a scan only on an expense", () => {
    expect(resetsForType("expense").clearScan).toBe(false);
    expect(resetsForType("income").clearScan).toBe(true);
    expect(resetsForType("settle").clearScan).toBe(true);
  });

  /** A repayment is one movement, in the group's own currency, with no paperwork. */
  it("strips recurrence, files and currency choice from a settlement only", () => {
    expect(resetsForType("settle")).toEqual({
      clearScan: true,
      clearRecurrence: true,
      clearAttachments: true,
      resetCurrency: true,
      clearCategory: false,
    });
    expect(resetsForType("income").clearRecurrence).toBe(false);
    expect(resetsForType("income").clearAttachments).toBe(false);
    expect(resetsForType("income").resetCurrency).toBe(false);
  });

  /**
   * Expense and income keep separate category lists, and the codes are not
   * interchangeable even where they spell the same word.
   */
  it("clears the category when the vocabulary changes, and only then", () => {
    expect(resetsForType("income", "expense").clearCategory).toBe(true);
    expect(resetsForType("expense", "income").clearCategory).toBe(true);

    // Settle has no category of its own, so passing through it is a detour
    // rather than a change of vocabulary.
    expect(resetsForType("settle", "expense").clearCategory).toBe(false);
    expect(resetsForType("expense", "settle").clearCategory).toBe(false);

    // Nor does re-picking the type you are already on.
    expect(resetsForType("expense", "expense").clearCategory).toBe(false);

    // And a caller that does not say where it came from cannot know.
    expect(resetsForType("income").clearCategory).toBe(false);
  });
});

/**
 * The one field the settle tab has no room for, and where it goes instead.
 *
 * The title is the thing a reader has actually typed by the time they discover
 * the entry was a repayment, so losing it is the expensive half of changing
 * their mind.
 */
describe("noteAfterTypeSwitch", () => {
  it("carries the title into the repayment's note", () => {
    expect(
      noteAfterTypeSwitch({
        from: "expense",
        to: "settle",
        description: "  Dinner  ",
        notes: "",
      }),
    ).toBe("Dinner");
    expect(
      noteAfterTypeSwitch({
        from: "income",
        to: "settle",
        description: "Rent",
        notes: "",
      }),
    ).toBe("Rent");
  });

  /** An imported note says something the title does not, and outranks it. */
  it("leaves a note that is already there alone", () => {
    expect(
      noteAfterTypeSwitch({
        from: "expense",
        to: "settle",
        description: "Dinner",
        notes: "Paid in cash at the till",
      }),
    ).toBe("Paid in cash at the till");
  });

  /** Otherwise a look at the settle tab writes the title into a hidden column. */
  it("takes the title back out on the way to an expense", () => {
    expect(
      noteAfterTypeSwitch({
        from: "settle",
        to: "expense",
        description: "Dinner",
        notes: "Dinner",
      }),
    ).toBe("");
  });

  it("keeps a note the reader edited while it was a repayment", () => {
    expect(
      noteAfterTypeSwitch({
        from: "settle",
        to: "expense",
        description: "Dinner",
        notes: "Dinner, minus the wine",
      }),
    ).toBe("Dinner, minus the wine");
  });

  /** Expense and income share every field, so neither one moves anything. */
  it("moves nothing between the two tabs that have a description", () => {
    expect(
      noteAfterTypeSwitch({
        from: "expense",
        to: "income",
        description: "Rent",
        notes: "Rent",
      }),
    ).toBe("Rent");
  });
});

/**
 * The shortlist over the picker.
 *
 * The heading it carries is a claim about where the chips came from, so what
 * matters in these is not only the order but whether `fromDescription` can end
 * up saying "because it says…" over categories the description never produced.
 */
function classified(
  overrides: Partial<ClassificationResult> = {},
): ClassificationResult {
  return {
    transactionType: "expense",
    confidence: 0.95,
    decision: "auto_assigned",
    source: "merchant",
    alternatives: [],
    signals: [],
    ...overrides,
  };
}

describe("categoryShortlist", () => {
  it("leads with the detected category, then what the group uses", () => {
    const shortlist = categoryShortlist({
      suggestion: classified({ category: "restaurants" }),
      frequent: ["groceries", "transport", "home"],
    });

    expect(shortlist.categories).toEqual([
      "restaurants",
      "groceries",
      "transport",
    ]);
    expect(shortlist.fromDescription).toBe(true);
  });

  it("falls back to the group's own habit when nothing was detected", () => {
    const shortlist = categoryShortlist({
      suggestion: null,
      frequent: ["groceries", "restaurants", "transport", "home"],
    });

    expect(shortlist.categories).toEqual([
      "groceries",
      "restaurants",
      "transport",
    ]);
    // Nothing was read off the description, so nothing may claim it was.
    expect(shortlist.fromDescription).toBe(false);
  });

  it("offers the runners-up of a guess it was not sure about", () => {
    const shortlist = categoryShortlist({
      suggestion: classified({
        decision: "suggested",
        confidence: 0.68,
        category: "restaurants",
        alternatives: [
          { category: "groceries", confidence: 0.61 },
          // Below the offering threshold: the classifier would not put this
          // one forward itself, so neither does the sheet.
          { category: "shopping", confidence: 0.2 },
        ],
      }),
      frequent: ["transport"],
    });

    expect(shortlist.categories).toEqual([
      "restaurants",
      "groceries",
      "transport",
    ]);
  });

  it("keeps the alternatives of a decided answer out", () => {
    const shortlist = categoryShortlist({
      suggestion: classified({
        category: "restaurants",
        alternatives: [{ category: "groceries", confidence: 0.9 }],
      }),
      frequent: [],
    });

    // It was sure: the runner-up is what it rejected, not a second opinion.
    expect(shortlist.categories).toEqual(["restaurants"]);
  });

  it("never repeats a category between the two sources", () => {
    const shortlist = categoryShortlist({
      suggestion: classified({ category: "groceries" }),
      frequent: ["groceries", "restaurants"],
    });

    expect(shortlist.categories).toEqual(["groceries", "restaurants"]);
  });

  it("has nothing to say about a group with no history and no guess", () => {
    expect(categoryShortlist({ suggestion: null, frequent: [] })).toEqual({
      categories: [],
      fromDescription: false,
    });
  });
});

describe("summariseSplit with adjustments", () => {
  it("says the split is equal with adjustments", () => {
    expect(
      summariseSplit({ method: "adjustment", participantCount: 3 }),
    ).toEqual({ key: "adjustments", params: { count: 3 } });
  });

  it("warns as the sheet does", () => {
    expect(
      summariseSplit({
        method: "adjustment",
        participantCount: 3,
        problem: {
          key: "adjustmentsOver",
          params: { amount: "€2.00" },
          tone: "error",
        },
      }),
    ).toEqual({
      key: "adjustmentsOver",
      params: { amount: "€2.00" },
      warning: true,
    });
    expect(
      summariseSplit({
        method: "adjustment",
        participantCount: 3,
        problem: {
          key: "adjustmentBelowZero",
          params: { you: "no", name: "Ana" },
          tone: "error",
        },
      }).key,
    ).toBe("adjustmentBelowZero");
  });
});
