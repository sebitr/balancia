import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { createTranslator } from "use-intl/core";
import en from "../../../../../../messages/en.json";
import { renderWithIntl } from "../../../../../../tests/helpers/intl";

/**
 * The entry detail on a desk, where the header's line already states the date,
 * who paid and the category.
 *
 * The card below used to say the date and the category again, and to carry a
 * "One-off" and an "Expense" that told nobody anything. jsdom draws no
 * breakpoints, so what is asserted is which parts are marked to leave from
 * `lg` up, and that the phone still has all of them.
 */

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) =>
    createTranslator({
      locale: "en",
      messages: en,
      namespace: namespace as never,
    }),
}));

const { getExpense, getRecurrenceCadence } = vi.hoisted(() => ({
  getExpense: vi.fn(),
  getRecurrenceCadence: vi.fn(),
}));

vi.mock("@/lib/actions", () => ({
  requireGroupAccess: async () => ({
    groupId: "g1",
    participantId: "seb",
    permissions: {},
    group: { archivedAt: null, timezone: "UTC" },
  }),
}));
vi.mock("@/i18n/preferences", () => ({
  getDateFormatter: async () => ({ plain: () => "25 Dec 2026" }),
  getNumberLocale: async () => "en",
}));
vi.mock("@/modules/expenses/service", () => ({ getExpense }));
vi.mock("@/modules/recurring/service", () => ({ getRecurrenceCadence }));
vi.mock("@/modules/comments/service", () => ({
  listComments: async () => [],
  listMentionable: async () => [],
}));
vi.mock("@/modules/attachments/service", () => ({
  listAttachmentsForExpense: async () => [],
}));
vi.mock("@/components/comments/comments", () => ({
  Comments: () => <p>Talk</p>,
}));
vi.mock("@/components/entries/stake-blocks", () => ({
  YourStake: () => null,
  SplitCard: () => null,
  SplitTable: () => null,
}));
vi.mock("@/components/entries/delete-entry-button", () => ({
  DeleteEntryButton: () => null,
}));
vi.mock("@/components/live/editing", () => ({ EntryEditors: () => null }));
vi.mock("../../title-access", () => ({ titleAccess: async () => null }));

const { default: ExpensePage } = await import("./page");

const ENTRY = {
  description: "Boat tour",
  direction: "out",
  currency: "EUR",
  amount: 9000n,
  expenseDate: "2026-12-25",
  category: "activities",
  subcategory: null,
  splitMethod: "equal",
  convertedAmount: null,
  convertedCurrency: null,
  exchangeRate: null,
  recurringExpenseId: null,
  notes: null,
  payers: [{ participantId: "seb", displayName: "Seb", amount: 9000n }],
  shares: [{ participantId: "seb", displayName: "Seb", amount: 9000n }],
};

async function show(entry: Partial<typeof ENTRY> | object = {}) {
  getExpense.mockResolvedValue({ ...ENTRY, ...entry });
  renderWithIntl(
    await ExpensePage({
      params: Promise.resolve({ groupId: "g1", expenseId: "e1" }),
      searchParams: Promise.resolve({}),
    }),
  );
}

const chipRow = () => screen.getByText("Expense").closest("div")!;
const strip = () => screen.getByText("Repeats").closest("div")!.parentElement!;

beforeEach(() => {
  getRecurrenceCadence.mockResolvedValue(null);
});

describe("an entry on a desk", () => {
  it("drops from the card what the header says", async () => {
    await show();

    expect(chipRow()).toHaveClass("lg:hidden");
    expect(screen.getByText("Date").parentElement).toHaveClass("lg:hidden");
    expect(strip()).toHaveClass("lg:hidden");
  });

  it("still says that income is income", async () => {
    await show({ direction: "in" });

    expect(screen.getByText("Income").closest("div")).not.toHaveClass(
      "lg:hidden",
    );
  });

  it("still says that an entry repeats, and how", async () => {
    getRecurrenceCadence.mockResolvedValue({
      frequency: "monthly",
      interval: 1,
    });
    await show({ recurringExpenseId: "r1" });

    expect(strip()).not.toHaveClass("lg:hidden");
    expect(screen.getByText("Monthly").closest("div")).not.toHaveClass(
      "lg:hidden",
    );
  });

  it("keeps comments in the second column, after the notes", async () => {
    await show({ notes: "Split the deposit" });

    const talk = screen.getByText("Talk").closest("#comments")!;
    expect(talk.parentElement).toContainElement(
      screen.getByText("Split the deposit"),
    );
    expect(talk.parentElement).not.toContainElement(
      screen.getByText("Repeats"),
    );
    expect(talk.parentElement!.parentElement).toHaveAttribute(
      "data-layout",
      "wide",
    );
  });
});
