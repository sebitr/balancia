import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { PageHeader, PageHeaderClose } from "./page-header";

/**
 * That the arrow decides the shape.
 *
 * `<PageHeader>` takes no size: a screen says whether it was pushed here from
 * somewhere else, and the title follows. Written down because the two shapes
 * are one ternary apart, and a screen that opens on a `text-2xl` title beside
 * a back arrow is the exact regression the settings hub was drawn to avoid.
 */
describe("a page header", () => {
  it("titles a pushed screen as a row label beside its arrow", () => {
    render(
      <PageHeader
        title="Statistics"
        back={{ href: "/groups/g1", label: "Back to the group" }}
      />,
    );

    expect(screen.getByRole("heading", { level: 1 })).toHaveClass("text-base");
    expect(
      screen.getByRole("link", { name: "Back to the group" }),
    ).toHaveAttribute("href", "/groups/g1");
  });

  it("gives a screen that was not pushed here the room to name itself", () => {
    render(<PageHeader title="Settings" />);

    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading).toHaveClass("text-2xl");
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("lets the title lead from lg where the way back stands beside it", () => {
    // A settings screen: from `lg` up the hub is the pane to its left, so the
    // arrow goes there and the screen is no longer somewhere it was pushed —
    // the title takes the size a header with no arrow gives it. Below `lg`
    // nothing changes.
    render(
      <PageHeader
        title="Appearance & language"
        back={{ href: "/settings", label: "Back to settings", until: "lg" }}
      />,
    );

    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading).toHaveClass("text-base", "lg:text-2xl");
    expect(screen.getByRole("link", { name: "Back to settings" })).toHaveClass(
      "lg:hidden",
    );
  });

  it("sizes a pushed title up from lg under a group's header", () => {
    render(
      <PageHeader
        title="Boat tour"
        underGroup
        back={{ href: "/groups/g1/expenses", label: "Back to transactions" }}
      />,
    );

    expect(screen.getByRole("heading", { level: 1 })).toHaveClass(
      "text-base",
      "lg:text-xl",
    );
  });

  it("keeps the arrow at every width unless told otherwise", () => {
    render(
      <PageHeader
        title="Statistics"
        back={{ href: "/groups/g1", label: "Back to the group" }}
      />,
    );

    expect(screen.getByRole("heading", { level: 1 })).not.toHaveClass(
      "lg:text-2xl",
    );
    expect(
      screen.getByRole("link", { name: "Back to the group" }),
    ).not.toHaveClass("lg:hidden");
  });

  it("keeps the row's height when the screen names itself below", () => {
    // A screen whose own hero carries its name leaves the header with the
    // arrow and nothing else — and it still has to hold its line.
    const { container } = render(
      <PageHeader back={{ href: "/groups/g1", label: "Back to the group" }} />,
    );

    expect(screen.queryByRole("heading")).toBeNull();
    expect(container.querySelector(".min-h-8\\.5")).not.toBeNull();
  });

  it("keeps a badge against the words rather than at the far end", () => {
    // A member's screen titles itself with a person and badges them "You" or
    // "Owner" — which says what the title names, so it reads as part of the
    // title, and the truncation stays the name's alone.
    render(
      <PageHeader
        title="Ada Lovelace"
        back={{ href: "/groups/g1", label: "Back to the group" }}
        badge={<span>You</span>}
      />,
    );

    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading).toHaveClass("truncate");
    expect(heading).not.toHaveClass("flex-1");
    expect(heading.nextElementSibling).toHaveTextContent("You");
  });

  it("states a line of facts under the title on a desk, and not on a phone", () => {
    // The phone's header is one row; the screen under it says each of these
    // facts in its own place. A desk header carries them where the eye lands.
    render(
      <PageHeader
        title="Dinner"
        back={{ href: "/groups/g1/expenses", label: "Back to transactions" }}
        meta={<span>12 August 2026</span>}
      />,
    );

    const line = screen.getByText("12 August 2026").parentElement;
    expect(line).toHaveClass("hidden", "lg:flex");
    // Under the title, inside the block the title heads.
    expect(
      screen.getByRole("heading", { level: 1 }).closest("div")
        ?.nextElementSibling,
    ).toBe(line);
  });

  it("puts a trailing control at the far end of the same row", () => {
    render(
      <PageHeader
        title="Settings"
        trailing={<PageHeaderClose href="/dashboard" label="Close settings" />}
      />,
    );

    expect(
      screen.getByRole("link", { name: "Close settings" }),
    ).toHaveAttribute("href", "/dashboard");
  });
});

/**
 * A screen whose tab already says its name, from `lg`: the words leave the
 * eye and stay for a screen reader.
 */
describe("a title the tabs already say", () => {
  const back = { href: "/groups/g1", label: "Back", until: "lg" as const };

  it("keeps the heading, hidden, and leaves no row behind", () => {
    const { container } = render(
      <PageHeader title="Statistics" back={back} titleUntil="lg" />,
    );

    expect(
      screen.getByRole("heading", { level: 1, name: "Statistics" }),
    ).toHaveClass("lg:sr-only");
    expect(container.querySelector("header")).toHaveClass("lg:sr-only");
  });

  it("keeps the row for a control that shared it", () => {
    const { container } = render(
      <PageHeader
        title="Settle up"
        back={back}
        titleUntil="lg"
        trailing={<button type="button">Record</button>}
      />,
    );

    expect(container.querySelector("header")).not.toHaveClass("lg:sr-only");
  });
});
