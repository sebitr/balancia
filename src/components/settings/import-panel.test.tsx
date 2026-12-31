import { describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { ImportPanel } from "./import-panel";

/**
 * The button went to whichever group was first in the account's list, and the
 * screen it opened did not say which that was.
 */
describe("ImportPanel", () => {
  const groups = [
    { id: "g1", name: "Lisbon" },
    { id: "g2", name: "Flat" },
  ];

  it("imports into the group that was chosen", async () => {
    renderWithIntl(<ImportPanel groups={groups} />);
    const link = screen.getByRole("link", { name: "Start an import" });
    expect(link).toHaveAttribute("href", "/groups/g1/import");

    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Into this group" }),
      "Flat",
    );
    expect(link).toHaveAttribute("href", "/groups/g2/import");
  });

  it("says there is nowhere to import into without a group", () => {
    renderWithIntl(<ImportPanel groups={[]} />);
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(
      screen.getByText("You are not part of any group yet."),
    ).toBeInTheDocument();
  });
});
