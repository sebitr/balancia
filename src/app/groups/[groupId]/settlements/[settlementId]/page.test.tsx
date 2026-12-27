import { describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { createTranslator } from "use-intl/core";
import en from "../../../../../../messages/en.json";
import { renderWithIntl } from "../../../../../../tests/helpers/intl";

/**
 * A repayment on a desk, where the header's line already states the day it was
 * made and how.
 *
 * jsdom draws no breakpoints, so what is asserted is which parts of the card
 * are marked to leave from `lg` up.
 */

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) =>
    createTranslator({
      locale: "en",
      messages: en,
      namespace: namespace as never,
    }),
}));
vi.mock("@/lib/actions", () => ({
  requireGroupAccess: async () => ({
    groupId: "g1",
    participantId: "seb",
    group: { currencyMode: "converted", baseCurrency: "EUR" },
  }),
}));
vi.mock("@/i18n/preferences", () => ({
  getDateFormatter: async () => ({ plain: () => "26 Dec 2026" }),
  getNumberLocale: async () => "en",
}));
vi.mock("@/modules/balances/service", () => ({
  loadGroupBalances: async () => ({ currencies: [] }),
}));
vi.mock("@/modules/settlements/service", () => ({
  getSettlement: async () => ({
    notes: null,
    fromParticipantId: "marta",
    fromName: "Marta",
    toParticipantId: "seb",
    toName: "Seb",
    amount: 5000n,
    currency: "EUR",
    settledOn: "2026-12-26",
    paymentMethod: "cash",
    convertedAmount: null,
    convertedCurrency: null,
    exchangeRate: null,
  }),
}));
vi.mock("@/components/entries/delete-entry-button", () => ({
  DeleteEntryButton: () => null,
}));
vi.mock("@/components/live/editing", () => ({ EntryEditors: () => null }));
vi.mock("../../title-access", () => ({ titleAccess: async () => null }));

const { default: SettlementPage } = await import("./page");

describe("a repayment on a desk", () => {
  it("drops the date and the method, and keeps who paid whom", async () => {
    renderWithIntl(
      await SettlementPage({
        params: Promise.resolve({ groupId: "g1", settlementId: "s1" }),
        searchParams: Promise.resolve({}),
      }),
    );

    expect(screen.getByText("Date").parentElement).toHaveClass("lg:hidden");
    // Once in the header's line, once as the card's chip.
    const [, chip] = screen.getAllByText("Cash");
    expect(chip!.closest("div")).toHaveClass("lg:hidden");
    expect(screen.getByText("From → to").parentElement).not.toHaveClass(
      "lg:hidden",
    );
    expect(screen.getByText("Repayment").closest("div")).not.toHaveClass(
      "lg:hidden",
    );
  });
});
