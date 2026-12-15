import { describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import { createTranslator } from "use-intl/core";
import en from "../../../messages/en.json";
import { renderWithIntl } from "../../../tests/helpers/intl";
import type { EntryParties } from "@/components/entries/stake";
import { SplitCard, YourStake } from "@/components/entries/stake-blocks";
import { ExpenseGlance } from "./expense-glance";

/**
 * The expense beside its receipt.
 *
 * It is put together from the blocks the detail screen already draws, so
 * these tests mount it the way the screen does — the server blocks awaited
 * against the real catalogue — and check that what it shows is theirs.
 */

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) =>
    createTranslator({
      locale: "en",
      messages: en,
      namespace: namespace as never,
    }),
}));

const party = (participantId: string, amount: bigint, name: string) => ({
  participantId,
  displayName: name,
  amount,
});

/** Ada pays €90.00 for the three of them. */
const DINNER: EntryParties = {
  direction: "out",
  payers: [party("ada", 9000n, "Ada")],
  shares: [
    party("ada", 3000n, "Ada"),
    party("bob", 3000n, "Bob"),
    party("chloe", 3000n, "Chloé"),
  ],
};

async function glance(reader: string) {
  const props = {
    entry: DINNER,
    participantId: reader,
    currency: "EUR",
    locale: "en",
  };
  return renderWithIntl(
    <ExpenseGlance
      title="Dinner at Il Ponte"
      facts={["12 August 2026", "Ada paid"]}
      minorUnits="9000"
      currency="EUR"
      stake={await YourStake(props)}
      splitLabel="Split between"
      split={await SplitCard(props)}
    />,
  );
}

describe("the expense beside its receipt", () => {
  it("names the expense, when, and who paid", async () => {
    await glance("bob");

    expect(
      screen.getByRole("heading", { name: "Dinner at Il Ponte" }),
    ).toBeInTheDocument();
    expect(screen.getByText("12 August 2026")).toBeInTheDocument();
    expect(screen.getByText("Ada paid")).toBeInTheDocument();
  });

  it("states the total plain: no sign, no money colour, never the accent", async () => {
    await glance("bob");

    const total = screen.getByText("€90.00", { selector: ".text-2xl" });
    expect(total.className).not.toMatch(/positive|negative|payer|primary/);
    expect(total.textContent).not.toMatch(/[+−-]/);
  });

  it("says the reader's own part as the screen does, in its money tone", async () => {
    await glance("bob");

    expect(screen.getByText("you owe €30.00")).toHaveClass("text-negative-ink");
  });

  it("lists the split with each person's share and what it did to them", async () => {
    await glance("ada");

    const split = screen
      .getByRole("heading", { name: "Split between" })
      .closest("section") as HTMLElement;
    const rows = within(split).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    // The reader first, spoken to; the others spoken about.
    expect(rows[0]).toHaveTextContent("You");
    expect(rows[0]).toHaveTextContent("You get back €60.00");
    expect(rows[1]).toHaveTextContent("Owes €30.00");
  });

  it("paints nothing with the accent", async () => {
    const { container } = await glance("ada");
    // `--primary` is the "you" avatar's only right here; no figure wears it.
    for (const node of container.querySelectorAll("[class*='text-primary']")) {
      expect(node.textContent).not.toMatch(/\d/);
    }
  });
});
