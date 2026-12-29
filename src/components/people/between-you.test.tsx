import { describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { BetweenYou } from "./between-you";
import type { PersonTotalView } from "./person-view";

const one = (overrides: Partial<PersonTotalView>): PersonTotalView => ({
  currency: "CHF",
  owedToYou: "0",
  youOwe: "0",
  owedIn: [],
  oweIn: [],
  ...overrides,
});

const show = (...totals: PersonTotalView[]) =>
  renderWithIntl(<BetweenYou name="Grace" totals={totals} numberLocale="en" />);

describe("BetweenYou", () => {
  it("says who owes whom under each currency's figure", () => {
    show(
      one({ currency: "EUR", youOwe: "1500", oweIn: ["Lisbon"] }),
      one({ owedToYou: "7850", owedIn: ["Flat", "Ski"] }),
    );
    expect(screen.getByText("€15.00")).toBeVisible();
    expect(screen.getByText("You owe Grace")).toBeVisible();
    expect(screen.getByText("CHF 78.50")).toBeVisible();
    expect(screen.getByText("Grace owes you")).toBeVisible();
  });

  it("explains a total that takes two repayments, and names both", () => {
    show(
      one({
        owedToYou: "4250",
        youOwe: "2500",
        owedIn: ["Flat"],
        oweIn: ["Ski trip"],
      }),
    );
    expect(screen.getByText("CHF 17.50")).toBeVisible();
    expect(screen.getByText("You are owed overall")).toBeVisible();
    expect(
      screen.getByText(
        "This takes two repayments. Grace pays you back CHF 42.50 in Flat, and you pay Grace back CHF 25.00 in Ski trip.",
      ),
    ).toBeVisible();
  });

  it("counts every repayment when it takes more than two", () => {
    show(
      one({
        owedToYou: "2000",
        youOwe: "2500",
        owedIn: ["Flat"],
        oweIn: ["Lisbon", "Ski"],
      }),
    );
    expect(screen.getByText("You owe overall")).toBeVisible();
    expect(
      screen.getByText(
        "This takes 3 repayments. Grace pays you back CHF 20.00 in Flat, and you pay Grace back CHF 25.00 in Lisbon and Ski.",
      ),
    ).toBeVisible();
  });

  it("never calls the same amount each way settled", () => {
    const { container } = show(
      one({
        owedToYou: "3000",
        youOwe: "3000",
        owedIn: ["Flat"],
        oweIn: ["Lisbon"],
      }),
    );
    expect(screen.getByText("CHF 30.00 each way")).toBeVisible();
    expect(
      screen.getByText(
        "Both repayments are still open: Grace pays you back in Flat, and you pay Grace back in Lisbon.",
      ),
    ).toBeVisible();
    expect(container).not.toHaveTextContent(/settled|nothing/i);
  });

  it("says there is nothing to settle only when there is nothing", () => {
    show();
    expect(screen.getByText("Nothing to settle between you")).toBeVisible();
  });
});
