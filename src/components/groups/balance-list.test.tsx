import { describe, expect, it } from "vitest";
import { screen, within } from "@testing-library/react";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { BalanceList, type BalanceRowView } from "./balance-list";

/**
 * The bars are a comparison, and one only reads as such while every bar hangs
 * on the same two edges. Each sits on a line of its own, the width of the
 * card, so no name or figure beside it can push it off them — nor can the bar
 * take the name's room, which is what cut names to "Maximili…" on a phone.
 */

function row(overrides: Partial<BalanceRowView> = {}): BalanceRowView {
  return {
    participantId: "p1",
    name: "Cyril",
    currency: "CHF",
    minorUnits: "-2166190",
    isSelf: false,
    remindedAt: null,
    ...overrides,
  };
}

const ROWS: readonly BalanceRowView[] = [
  row(),
  row({ participantId: "p2", name: "Hervé", minorUnits: "855657" }),
  row({
    participantId: "p3",
    name: "Seb",
    minorUnits: "1310533",
    isSelf: true,
  }),
];

function render(props: Partial<Parameters<typeof BalanceList>[0]> = {}) {
  return renderWithIntl(
    <BalanceList rows={ROWS} groupId="g1" limit={5} {...props} />,
  );
}

describe("each row's two lines", () => {
  it("puts the bar under the name and the figure, the width of the row", () => {
    const { container } = render();

    for (const link of screen.getAllByRole("link")) {
      const bar = link.querySelector(
        ":scope > [aria-hidden='true']:last-child",
      );
      expect(bar).toHaveClass("w-full");
      expect(bar).not.toContainElement(link.querySelector(".tabular-nums"));
    }
    expect(container.querySelector("[class*='grid-cols']")).toBeNull();
  });

  it("wraps a long name to two lines before cutting it", () => {
    render({ rows: [row({ name: "Maximilian Oberhofer" })] });

    const name = screen.getByText("Maximilian Oberhofer");
    expect(name).toHaveClass("line-clamp-2");
    expect(name).not.toHaveClass("truncate");
  });
});

/**
 * The direction is said in words a sighted reader can see. It used to be a
 * sign and a colour, with "owes money" read out to a screen reader and kept
 * from everyone else — and the reader's own row printed their own name, cut
 * short, where every other screen says "You".
 */
describe("the words beside each balance", () => {
  /** A person's row, found the way a reader reaches it: by its link. */
  function rowOf(participantId: string): HTMLElement {
    return screen
      .getAllByRole("link")
      .find((link) =>
        link.getAttribute("href")?.endsWith(`/members/${participantId}`),
      )!;
  }

  it("says who owes and who gets back, beside the figure", () => {
    render();

    const cyril = within(rowOf("p1"));
    expect(cyril.getByText("Cyril")).toBeVisible();
    expect(cyril.getByText("owes")).toBeVisible();
    expect(cyril.getByText("owes")).not.toHaveClass("sr-only");

    const herve = within(rowOf("p2"));
    expect(herve.getByText("gets back")).toBeVisible();
  });

  it("marks the reader's row You, and speaks to them", () => {
    render();

    const self = within(rowOf("p3"));
    expect(self.getByText("Seb")).toBeVisible();
    expect(self.getByText("you")).toBeVisible();
    expect(self.getByText("You get back")).toBeVisible();
  });

  it("draws the arrow for the way each balance runs", () => {
    render();

    expect(rowOf("p1").querySelector(".lucide-arrow-up-right")).not.toBeNull();
    expect(rowOf("p2").querySelector(".lucide-arrow-down-left")).not.toBeNull();
  });

  it("leaves the figure unsigned, the arrow and word saying which way", () => {
    render();

    for (const id of ["p1", "p2", "p3"]) {
      expect(rowOf(id)).not.toHaveTextContent("+");
      expect(rowOf(id)).not.toHaveTextContent("−");
    }
    expect(rowOf("p1")).toHaveTextContent("CHF 21,661.90");
  });

  it("keeps the tone on the figure, from TONE", () => {
    render();

    expect(within(rowOf("p1")).getByText("CHF 21,661.90")).toHaveClass(
      "tabular-nums",
    );
    expect(
      within(rowOf("p1")).getByText("CHF 21,661.90").closest('[class*="-ink"]'),
    ).toHaveClass("text-negative-ink");
    expect(
      within(rowOf("p2")).getByText("CHF 8,556.57").closest('[class*="-ink"]'),
    ).toHaveClass("text-positive-ink");
  });

  it("phrases a settled balance instead of printing a zero", () => {
    render({
      rows: [
        row({ minorUnits: "0" }),
        row({ participantId: "p2", name: "Hervé" }),
      ],
    });

    const settled = rowOf("p1");
    expect(within(settled).getByText("Settled up")).toBeVisible();
    expect(settled).not.toHaveTextContent("0.00");
  });

  it("says the reader's words in French as whole messages", () => {
    renderWithIntl(<BalanceList rows={ROWS} groupId="g1" limit={5} />, {
      locale: "fr",
    });

    const self = within(rowOf("p3"));
    expect(self.getByText("Tu récupères")).toBeVisible();
    expect(within(rowOf("p1")).getByText("doit")).toBeVisible();
  });
});

describe("the comparison bars themselves", () => {
  /** The filled part of each bar, in source order. */
  function fills(container: HTMLElement): string[] {
    return [...container.querySelectorAll<HTMLElement>("[style*='width']")].map(
      (fill) => fill.style.width,
    );
  }

  it("measures everyone against the largest balance in their currency", () => {
    const { container } = render();

    // Half the track is the most a bar can take, so the largest fills it and
    // the rest are read off against that.
    expect(fills(container)).toEqual(["50%", "19%", "30%"]);
  });

  it("scales each currency against its own largest", () => {
    const { container } = render({
      rows: [
        row({ minorUnits: "-2000000" }),
        row({ participantId: "p2", name: "Hervé", minorUnits: "1000000" }),
        row({
          participantId: "p3",
          name: "Seb",
          currency: "EUR",
          minorUnits: "1000",
        }),
      ],
    });

    // The lone euro balance is its currency's largest, however small it is
    // beside the francs.
    expect(fills(container)).toEqual(["50%", "25%", "50%"]);
  });

  it("draws nothing for a settled balance", () => {
    const { container } = render({
      rows: [
        row({ minorUnits: "0" }),
        row({ participantId: "p2", name: "Hervé" }),
      ],
    });

    expect(fills(container)).toEqual(["50%"]);
  });
});
