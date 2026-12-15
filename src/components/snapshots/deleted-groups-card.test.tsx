import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import en from "../../../messages/en.json";
import { DeletedGroupsCard } from "./deleted-groups-card";

/**
 * Frame T1: Settings → Data → Deleted groups. Each group the reader deleted
 * and this server still holds, with when it went and the days left, opening
 * its earlier versions; and nothing at all for somebody who has none.
 */

const deleted = en.earlierVersions.deleted;
const words = { title: deleted.title, help: deleted.cardHelp };

describe("DeletedGroupsCard", () => {
  it("lists each group with when it was deleted and the days left, opening its versions", () => {
    render(
      <DeletedGroupsCard
        groups={[
          {
            id: "d1",
            name: "Ski trip",
            deletedOn: "Deleted 12 Dec",
            daysLeft: "28 days left",
          },
          {
            id: "d2",
            name: "Flat",
            deletedOn: "Deleted 20 Nov",
            daysLeft: "1 day left",
          },
        ]}
        words={words}
      />,
    );

    expect(
      screen.getByRole("heading", { name: "Deleted groups" }),
    ).toBeInTheDocument();
    expect(screen.getByText(deleted.cardHelp)).toBeInTheDocument();

    const links = screen.getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/settings/data/deleted/d1",
      "/settings/data/deleted/d2",
    ]);
    expect(within(links[0]).getByText("Ski trip")).toBeInTheDocument();
    expect(
      within(links[0]).getByText("Deleted 12 Dec · 28 days left"),
    ).toBeInTheDocument();
    expect(
      within(links[1]).getByText("Deleted 20 Nov · 1 day left"),
    ).toBeInTheDocument();
  });

  it("draws nothing when there is nothing to restore", () => {
    const { container } = render(
      <DeletedGroupsCard groups={[]} words={words} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
