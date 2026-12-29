import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { HomeViews } from "./home-views";

// Next's own hook follows `history.replaceState`; this reads the same place.
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

const view = () => (
  <HomeViews groups={<p>the groups</p>} people={<p>the people</p>} />
);

describe("HomeViews", () => {
  beforeEach(() => window.history.replaceState(null, "", "/dashboard"));

  it("opens on the groups, as Home always has", () => {
    renderWithIntl(view());
    expect(
      screen.getByRole("tablist", { name: "Show your balance by" }),
    ).toBeVisible();
    expect(screen.getByRole("tab", { name: "Groups" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByText("the groups")).toBeVisible();
    expect(screen.queryByText("the people")).not.toBeInTheDocument();
  });

  it("opens on the people from an address that says so", () => {
    window.history.replaceState(null, "", "/dashboard?view=people");
    renderWithIntl(view());
    expect(screen.getByRole("tabpanel", { name: "People" })).toHaveTextContent(
      "the people",
    );
    expect(screen.queryByText("the groups")).not.toBeInTheDocument();
  });

  it("keeps the choice in the address, and leaves the rest of it alone", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/dashboard?new");
    const { rerender } = renderWithIntl(view());

    await user.click(screen.getByRole("tab", { name: "People" }));
    const params = new URLSearchParams(window.location.search);
    expect(params.get("view")).toBe("people");
    expect(params.has("new")).toBe(true);
    rerender(view());
    expect(screen.getByText("the people")).toBeVisible();

    await user.keyboard("{ArrowLeft}");
    expect(new URLSearchParams(window.location.search).has("view")).toBe(false);
  });
});
