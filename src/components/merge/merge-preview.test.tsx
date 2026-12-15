import { describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import { createTranslator } from "use-intl/core";
import en from "../../../messages/en.json";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { createDateFormatter } from "@/i18n/format";
import type { MergePreview } from "@/modules/groups/merge";
import { MergePreviewBody, type MergeNote } from "./merge-preview";

/**
 * The preview of a merge (F2), and the same body on the request cards (F3),
 * with §10's numbers: Flat, CHF, Dinner split four ways, Benji paid Ben 50.
 *
 * Drawn on the server; here it is awaited and its output mounted with the
 * real English catalogue.
 */

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) =>
    createTranslator({
      locale: "en",
      messages: en,
      namespace: namespace as "mergePlaces",
    }),
}));
vi.mock("@/i18n/preferences", () => ({
  getDateFormatter: async () =>
    createDateFormatter({
      dateFormat: "auto",
      formatLocale: "en-GB",
      timeZone: "UTC",
    }),
  getNumberLocale: async () => "en-GB",
}));

const CONFLICT: MergePreview = {
  groupName: "Flat",
  kept: { id: "ben", name: "Ben" },
  merged: { id: "benji", name: "Benji" },
  keptPositions: [{ currency: "CHF", before: "10000", after: "6000" }],
  mergedPositions: [{ currency: "CHF", before: "-4000", after: "0" }],
  others: [
    {
      id: "ada",
      name: "Ada",
      positions: [{ currency: "CHF", amount: "-2500" }],
    },
    {
      id: "chloe",
      name: "Chloe",
      positions: [{ currency: "CHF", amount: "-3500" }],
    },
  ],
  sharedExpenses: [
    {
      description: "Dinner",
      amount: "12000",
      currency: "CHF",
      splitMethod: "equal",
      keptShare: "3000",
      mergedShare: "3000",
      others: [
        { name: "Ada", share: "3000" },
        { name: "Chloe", share: "3000" },
      ],
    },
  ],
  counts: { expenses: 5, repayments: 1, recurring: 1 },
  conflicts: {
    expenses: ["Dinner"],
    recurring: [],
    repayments: [
      {
        amount: "5000",
        currency: "CHF",
        settledOn: "2026-02-12",
        fromMerged: true,
      },
    ],
  },
  ownerAsked: true,
  ownerName: "Ada",
  readerIsAccount: true,
};

const CLEAN: MergePreview = {
  groupName: "Birthday dinner",
  kept: { id: "benm", name: "Ben Martin" },
  merged: { id: "bm", name: "Ben M." },
  keptPositions: [{ currency: "EUR", before: "3000", after: "1800" }],
  mergedPositions: [{ currency: "EUR", before: "-1200", after: "0" }],
  others: [],
  sharedExpenses: [],
  counts: { expenses: 1, repayments: 0, recurring: 0 },
  conflicts: { expenses: [], recurring: [], repayments: [] },
  ownerAsked: false,
  ownerName: "Katherine",
  readerIsAccount: true,
};

async function draw(
  preview: MergePreview,
  you: string | null,
  note: MergeNote,
  nameChoice = true,
) {
  renderWithIntl(await MergePreviewBody({ preview, you, nameChoice, note }));
}

describe("the preview, read by the account holder (F2)", () => {
  it("shows both places, the name to choose, and the kept place's balance before and after", async () => {
    await draw(CONFLICT, "ben", "ownerWillBeAsked");

    expect(screen.getAllByText("Merged in")).toHaveLength(2);
    expect(screen.getByText("Kept")).toBeInTheDocument();
    const names = screen.getByRole("radiogroup", { name: "Name that stays" });
    expect(
      within(names).getByRole("radio", { name: /Name of the place you keep/ }),
    ).toBeChecked();
    expect(screen.getByText("Name of the place you keep")).toBeInTheDocument();

    const table = screen.getByRole("table");
    const benRow = within(table).getAllByRole("row")[1]!;
    expect(benRow).toHaveTextContent("Ben you");
    expect(benRow).toHaveTextContent("+ CHF 100.00you are owed");
    expect(benRow).toHaveTextContent("+ CHF 60.00you are owed");
  });

  it("says nobody else moves, and shows them unchanged", async () => {
    await draw(CONFLICT, "ben", "ownerWillBeAsked");
    expect(
      screen.getByText("Nobody else's balance changes."),
    ).toBeInTheDocument();
    const ada = screen
      .getAllByRole("row")
      .find((row) => row.textContent?.startsWith("A"))!;
    expect(ada).toHaveTextContent("− CHF 25.00owes");
    expect(ada).toHaveTextContent("− CHF 25.00owes · unchanged");
  });

  it("shows what moves: shares added together, the repayment kept between Ben's own places", async () => {
    await draw(CONFLICT, "ben", "ownerWillBeAsked");
    expect(screen.getByText("5 expenses")).toBeInTheDocument();
    expect(screen.getByText("1 recurring expense")).toBeInTheDocument();
    expect(screen.getByText("Both places")).toBeInTheDocument();
    expect(
      screen.getByText(/Ben CHF 30.00 \+ Benji CHF 30.00/),
    ).toBeInTheDocument();
    expect(screen.getByText("Ben CHF 60.00")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Ada CHF 30.00 · Chloe CHF 30.00 · Everyone else keeps their share.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("1 repayment kept")).toBeInTheDocument();
    expect(screen.getByText("Between your own places")).toBeInTheDocument();
    expect(
      screen.getByText("It changes no one's balance."),
    ).toBeInTheDocument();
  });

  it("names the owner who will be asked, and why", async () => {
    await draw(CONFLICT, "ben", "ownerWillBeAsked");
    expect(
      screen.getByText("Ada, who owns Flat, is asked to confirm, because:"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Dinner has a share for both places"),
    ).toBeInTheDocument();
    expect(screen.getByText("Benji paid Ben CHF 50.00")).toBeInTheDocument();
    expect(screen.getByText("Can be undone for 30 days.")).toBeInTheDocument();
  });

  it("says nobody else is asked when the two places share nothing (F7)", async () => {
    await draw(CLEAN, "benm", "clean");
    expect(
      screen.getByText(
        "The two places share no expense and no repayment, so nobody else needs to confirm.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("1 expense")).toBeInTheDocument();
    expect(
      screen.getByText("Ben M.'s share moves to Ben Martin."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/is asked to confirm/)).not.toBeInTheDocument();
    expect(screen.queryByText("Both places")).not.toBeInTheDocument();
  });
});

describe("the same body on a request card (F3)", () => {
  it("tells the owner why they are asked, in the reader's own words", async () => {
    await draw(CONFLICT, "ada", "askedAsOwner", false);
    expect(
      screen.getByText("You're asked because you own Flat, and:"),
    ).toBeInTheDocument();
    expect(screen.getByText("Between Ben's own places")).toBeInTheDocument();
    // Ada reads her own row as "you owe", Ben's as "gets back".
    const rows = screen.getAllByRole("row");
    expect(
      rows.find((row) => row.textContent?.includes("Ada you")),
    ).toHaveTextContent("you owe");
    expect(rows[1]).toHaveTextContent("gets back");
    // The owner does not choose Ben's name.
    expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
  });

  it("asks the account holder about an owner's merge, with the name to choose", async () => {
    await draw(CONFLICT, "ben", "askedAsAccount");
    expect(
      screen.getByText("You're asked because Ben is your place in Flat."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("radiogroup", { name: "Name that stays" }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/is asked to confirm/)).not.toBeInTheDocument();
  });
});
