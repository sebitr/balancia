import { describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { InAllGroupsRow } from "./in-all-groups-row";

describe("InAllGroupsRow", () => {
  it("names the other groups and what they all come to, to the cent", () => {
    renderWithIntl(
      <InAllGroupsRow
        handle="grace-in-flat"
        otherGroups={["Lisbon trip", "Ski trip"]}
        totals={[
          {
            currency: "CHF",
            youOwe: "0",
            owedToYou: "7850",
            oweIn: [],
            owedIn: ["Flat", "Ski trip"],
          },
        ]}
      />,
    );
    const row = screen.getByRole("link", { name: /In all your groups/ });
    expect(row).toHaveAttribute("href", "/people/grace-in-flat");
    expect(row).toHaveTextContent("Also in Lisbon trip and Ski trip");
    expect(row).toHaveTextContent("CHF 78.50");
    expect(row).toHaveTextContent("you are owed");
  });

  it("says so when there is nothing to settle, and never 'settled up'", () => {
    renderWithIntl(
      <InAllGroupsRow handle="ben" otherGroups={["Ski trip"]} totals={[]} />,
    );
    const row = screen.getByRole("link", { name: /In all your groups/ });
    expect(row).toHaveTextContent("Nothing to settle");
    expect(row).not.toHaveTextContent(/settled up/i);
  });
});
