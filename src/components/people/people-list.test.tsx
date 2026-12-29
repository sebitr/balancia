import { describe, expect, it } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { PeopleList } from "./people-list";
import type { PersonRowView, PersonTotalView } from "./person-view";

/**
 * Home, by person. What a row must never do is let one figure hide another:
 * two currencies are two figures, and a repayment the reader still has to
 * make is said even where they are owed more overall.
 */

function total(overrides: Partial<PersonTotalView> = {}): PersonTotalView {
  return {
    currency: "CHF",
    owedToYou: "0",
    youOwe: "0",
    owedIn: [],
    oweIn: [],
    ...overrides,
  };
}

function person(
  name: string,
  overrides: Partial<PersonRowView> = {},
): PersonRowView {
  return {
    handle: `place-${name}`,
    name,
    hue: 0,
    guest: false,
    groups: ["Flat"],
    totals: [],
    ...overrides,
  };
}

const NONE = { needsYou: [], owesYou: [], square: [] };

/** A row's words, with the spaces a layout leaves out. */
const rowOf = (name: string) => screen.getByText(name).closest("li")!;

describe("PeopleList", () => {
  it("makes each row one link to the person, by a place of theirs", () => {
    renderWithIntl(<PeopleList {...NONE} square={[person("Jonas")]} />);
    expect(screen.getByRole("link", { name: /Jonas/ })).toHaveAttribute(
      "href",
      "/people/place-Jonas",
    );
  });

  it("gives every currency its own figure, arrow and words", () => {
    renderWithIntl(
      <PeopleList
        {...NONE}
        needsYou={[
          person("Grace", {
            guest: true,
            groups: ["Flat", "Lisbon trip", "Ski trip"],
            totals: [
              total({
                currency: "EUR",
                youOwe: "1500",
                oweIn: ["Lisbon trip"],
              }),
              total({ owedToYou: "7850", owedIn: ["Flat", "Ski trip"] }),
            ],
          }),
        ]}
      />,
    );

    const row = rowOf("Grace");
    expect(
      within(row).getByText("Guest, in Flat, Lisbon trip, and Ski trip"),
    ).toBeVisible();
    expect(within(row).getByText("€15")).toBeVisible();
    expect(within(row).getByText("you owe")).toBeVisible();
    // Rounded, so it says so.
    expect(within(row).getByText("≈ CHF 79")).toBeVisible();
    expect(within(row).getByText("you are owed")).toBeVisible();
    expect(row.querySelector("svg.lucide-arrow-up-right")).toBeVisible();
    expect(row.querySelector("svg.lucide-arrow-down-left")).toBeVisible();
  });

  it("says what the reader still owes when they are owed more overall", () => {
    renderWithIntl(
      <PeopleList
        {...NONE}
        needsYou={[
          person("Grace", {
            totals: [
              total({
                owedToYou: "4250",
                youOwe: "2500",
                owedIn: ["Flat"],
                oweIn: ["Ski trip"],
              }),
            ],
          }),
        ]}
      />,
    );

    const row = rowOf("Grace");
    expect(within(row).getByText("≈ CHF 18")).toBeVisible();
    expect(within(row).getByText("you are owed overall")).toBeVisible();
    expect(within(row).getByText("CHF 25")).toBeVisible();
    expect(within(row).getByText("you owe in Ski trip")).toBeVisible();
  });

  it("never calls the same amount each way settled", () => {
    renderWithIntl(
      <PeopleList
        {...NONE}
        needsYou={[
          person("Blaise", {
            totals: [
              total({
                owedToYou: "3000",
                youOwe: "3000",
                owedIn: ["Flat"],
                oweIn: ["Lisbon trip"],
              }),
            ],
          }),
        ]}
      />,
    );

    const row = rowOf("Blaise");
    expect(within(row).getByText("CHF 30 each way")).toBeVisible();
    expect(within(row).getByText("you owe in Lisbon trip")).toBeVisible();
    expect(row).not.toHaveTextContent(/settled|nothing/i);
  });

  it("names three groups and counts the rest beyond that", () => {
    renderWithIntl(
      <PeopleList
        {...NONE}
        square={[person("Max", { groups: ["A", "B", "C", "D"] })]}
      />,
    );
    expect(screen.getByText("in A and 3 other groups")).toBeVisible();
  });

  it("offers no search and folds nothing away among a few people", () => {
    renderWithIntl(<PeopleList {...NONE} square={[person("Jonas")]} />);
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
    expect(
      screen.getByRole("heading", {
        name: "Nothing to settle with these people",
      }),
    ).toBeVisible();
    expect(screen.getByText("Jonas")).toBeVisible();
  });

  it("among many, folds away the ones with nothing open until asked", async () => {
    const user = userEvent.setup();
    const square = Array.from({ length: 11 }, (_, at) => person(`Q${at}`));
    renderWithIntl(
      <PeopleList
        {...NONE}
        owesYou={[person("Zoé", { totals: [total({ owedToYou: "500" })] })]}
        square={square}
      />,
    );

    expect(screen.queryByText("Q3")).not.toBeInTheDocument();
    const fold = screen.getByRole("button", {
      name: "Nothing to settle with 11 people",
    });
    expect(fold).toHaveAttribute("aria-expanded", "false");
    await user.click(fold);
    expect(screen.getByText("Q3")).toBeVisible();
  });

  it("finds anybody by name, accents or not, folded away or not", async () => {
    const user = userEvent.setup();
    const square = Array.from({ length: 11 }, (_, at) => person(`Q${at}`));
    renderWithIntl(
      <PeopleList
        {...NONE}
        owesYou={[person("Zoé", { totals: [total({ owedToYou: "500" })] })]}
        square={square}
      />,
    );

    const field = screen.getByRole("searchbox", { name: "Search people" });
    expect(field).toHaveAttribute("placeholder", "Search 12 people");
    await user.type(field, "zoe");
    expect(screen.getByText("Zoé")).toBeVisible();
    await user.clear(field);
    await user.type(field, "q7");
    expect(screen.getByText("Q7")).toBeVisible();
    expect(screen.queryByText("Zoé")).not.toBeInTheDocument();
    await user.clear(field);
    await user.type(field, "nobody");
    expect(screen.getByText("Nobody is called “nobody”")).toBeVisible();
  });
});
