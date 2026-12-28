import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { cleanup, screen, within } from "@testing-library/react";
import { renderWithIntl } from "../../../tests/helpers/intl";

/**
 * Which way a tab moves the screen is the subject here, and `transitionTypes`
 * is a router concern that leaves no trace in the DOM. Link is swapped for a
 * plain anchor that writes it to an attribute, so the direction each tab
 * carries can be read back.
 */
const nav = vi.hoisted(() => ({ pathname: "" }));

vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
}));

vi.mock("next/link", () => ({
  useLinkStatus: () => ({ pending: false }),
  default: ({
    href,
    children,
    transitionTypes,
    ...rest
  }: {
    href: string;
    children: ReactNode;
    transitionTypes?: string[];
  }) => (
    <a href={href} data-transition={transitionTypes?.join(" ")} {...rest}>
      {children}
    </a>
  ),
}));

const { GroupNav, GroupTabs } = await import("./group-nav");
const { GroupHeader } = await import("./group-header");

/**
 * The direction the named tab would carry, standing on `pathname`.
 *
 * Several of these run inside one test, and the automatic cleanup only fires
 * between tests, so each call clears the last bar out of the document first.
 */
function directionFrom(pathname: string, tab: string): string | null {
  cleanup();
  nav.pathname = pathname;
  renderWithIntl(<GroupNav groupId="g1" />);
  return screen
    .getByRole("link", { name: tab })
    .getAttribute("data-transition");
}

describe("GroupNav at 320px", () => {
  it("lets every tab shrink and truncate instead of running off the bar", () => {
    // jsdom has no layout, so what is held is the classes that make the five
    // tabs share 304px: sized by their words, allowed to shrink below them,
    // and a label that truncates rather than overflows. The reasoned widths
    // are in the comment in `group-nav.tsx`.
    cleanup();
    nav.pathname = "/groups/g1";
    renderWithIntl(<GroupNav groupId="g1" />);
    for (const link of screen.getAllByRole("link")) {
      expect(link.parentElement?.className).toContain("min-w-0");
      expect(link.parentElement?.className).toContain("flex-auto");
      expect(link.className).toContain("min-w-0");
      expect(link.className).toContain("text-2xs");
      expect(link.querySelector(".truncate")).not.toBeNull();
    }
  });
});

describe("GroupNav", () => {
  it("slides forward towards a tab further along the bar", () => {
    expect(directionFrom("/groups/g1", "Transactions")).toBe("switch-forward");
    expect(directionFrom("/groups/g1", "Settings")).toBe("switch-forward");
  });

  it("slides back towards a tab nearer the start", () => {
    expect(directionFrom("/groups/g1/settings", "Overview")).toBe(
      "switch-back",
    );
    expect(directionFrom("/groups/g1/members", "Transactions")).toBe(
      "switch-back",
    );
  });

  it("reads direction from the tab being left, not from the one tapped", () => {
    expect(directionFrom("/groups/g1", "Settings")).toBe("switch-forward");
    expect(directionFrom("/groups/g1/members", "Settings")).toBe(
      "switch-forward",
    );
    expect(directionFrom("/groups/g1/settings", "Settings")).toBe(
      "switch-back",
    );
  });

  /**
   * Add opens a drawer over the screen it was tapped from, and a drawer is
   * not a navigation: the screen underneath must not move at all, in either
   * direction, so the link carries no type for `<Screen>` to animate.
   */
  it("moves the screen in no direction at all for Add", () => {
    expect(directionFrom("/groups/g1", "Add")).toBeNull();
    expect(directionFrom("/groups/g1/settings", "Add")).toBeNull();
  });

  it("resolves the current tab by the most specific match", () => {
    // /expenses/new sits under both "Transactions" and "Add"; the longer href
    // wins, so leaving it moves back down the bar rather than forward.
    expect(directionFrom("/groups/g1/expenses/new", "Transactions")).toBe(
      "switch-back",
    );
    expect(directionFrom("/groups/g1/expenses/new", "Settings")).toBe(
      "switch-forward",
    );
  });

  /**
   * A repayment is stored in its own table and so lives at its own path, but
   * the reader reached it from the transactions list and has not gone
   * anywhere else. Expenses stays lit, and stays the tab a sideways move is
   * measured from.
   */
  it("keeps Expenses lit on a repayment, which is one of its rows", () => {
    cleanup();
    nav.pathname = "/groups/g1/settlements/s1";
    renderWithIntl(<GroupNav groupId="g1" />);
    expect(screen.getByRole("link", { name: "Transactions" })).toHaveAttribute(
      "aria-current",
      "page",
    );

    expect(directionFrom("/groups/g1/settlements/s1", "Settings")).toBe(
      "switch-forward",
    );
    expect(directionFrom("/groups/g1/settlements/s1", "Overview")).toBe(
      "switch-back",
    );
    // Editing one opens a drawer over it, and does not leave the section.
    expect(directionFrom("/groups/g1/settlements/s1/edit", "Overview")).toBe(
      "switch-back",
    );
  });

  it("treats a tab as the way out of a screen that is on no tab at all", () => {
    for (const tab of ["Overview", "Transactions", "People", "Settings"]) {
      expect(directionFrom("/groups/g1/settle", tab)).toBe("pop");
    }
    expect(directionFrom("/groups/g1/activity", "Overview")).toBe("pop");
  });
});

/**
 * The tabs a desktop window gets from `lg` up, in the group's header, in place
 * of the bar.
 *
 * They are the same navigation drawn across the top, so what is pinned here
 * is that they say the same things: one landmark under the same name, the
 * bar's places under the same names, the current one marked the same way, and
 * the same motion on every tap. They add the two places the bar has no room
 * for, Statistics and Activity. Add is not among them: from `lg` up it is the
 * sidebar's filled button.
 */
describe("GroupTabs", () => {
  function renderTabs(pathname: string) {
    cleanup();
    nav.pathname = pathname;
    renderWithIntl(<GroupTabs groupId="g1" />);
    return screen.getByRole("navigation", { name: "Group sections" });
  }

  it("is one landmark holding the six places, with where you are marked", () => {
    const tabs = renderTabs("/groups/g1/members");

    const links = within(tabs).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual([
      "Overview",
      "Transactions",
      "People",
      "Statistics",
      "Activity",
      "Settings",
    ]);
    expect(links.filter((link) => link.hasAttribute("aria-current"))).toEqual([
      within(tabs).getByRole("link", { name: "People" }),
    ]);
    expect(within(tabs).getByRole("link", { name: "People" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(within(tabs).queryByRole("link", { name: "Add" })).toBeNull();
  });

  it("moves the screen exactly as the bar would, from wherever it is", () => {
    for (const pathname of [
      "/groups/g1",
      "/groups/g1/members",
      "/groups/g1/settlements/s1",
      "/groups/g1/settle",
    ]) {
      for (const tab of ["Overview", "Transactions", "People", "Settings"]) {
        const tabs = renderTabs(pathname);
        const fromTabs = within(tabs)
          .getByRole("link", { name: tab })
          .getAttribute("data-transition");
        expect(fromTabs, `${tab} from ${pathname}`).toBe(
          directionFrom(pathname, tab),
        );
      }
    }
  });

  function litOn(pathname: string): (string | null)[] {
    return within(renderTabs(pathname))
      .getAllByRole("link")
      .filter((link) => link.hasAttribute("aria-current"))
      .map((link) => link.textContent);
  }

  it.each([
    ["", "Overview"],
    ["/expenses", "Transactions"],
    ["/expenses/e1", "Transactions"],
    ["/settlements/s1", "Transactions"],
    ["/recurring", "Transactions"],
    ["/members/p1", "People"],
    ["/stats", "Statistics"],
    ["/activity", "Activity"],
    ["/settings", "Settings"],
    ["/versions", "Settings"],
    ["/versions/v1", "Settings"],
  ])("lights one tab, and the right one, on %s", (path, tab) => {
    expect(litOn(`/groups/g1${path}`)).toEqual([tab]);
  });

  it("lights none on Settle up, which lights its own button", () => {
    expect(litOn("/groups/g1/settle")).toEqual([]);
  });

  it("counts Statistics and Activity as places along the row", () => {
    const from = (pathname: string, tab: string) =>
      within(renderTabs(pathname))
        .getByRole("link", { name: tab })
        .getAttribute("data-transition");
    expect(from("/groups/g1/members", "Statistics")).toBe("switch-forward");
    expect(from("/groups/g1/settings", "Activity")).toBe("switch-back");
    expect(from("/groups/g1/stats", "Settings")).toBe("switch-forward");
  });

  /**
   * The bar has no Statistics, no Activity and no claim on Recurring, so on a
   * phone those stay screens off the bar, and every tab is the way back out.
   */
  it("leaves the phone's bar as it was", () => {
    for (const path of ["/stats", "/activity", "/recurring", "/versions"]) {
      cleanup();
      nav.pathname = `/groups/g1${path}`;
      renderWithIntl(<GroupNav groupId="g1" />);
      const links = screen.getAllByRole("link");
      expect(links.map((link) => link.textContent)).toEqual([
        "Overview",
        "Transactions",
        "Add",
        "People",
        "Settings",
      ]);
      expect(links.filter((link) => link.hasAttribute("aria-current"))).toEqual(
        [],
      );
      expect(directionFrom(`/groups/g1${path}`, "Overview")).toBe("pop");
    }
  });
});

/**
 * The bar and the tabs are both in the document at every width, and CSS shows
 * one of them: `lg:hidden` on the bar, `hidden lg:block` on the tabs. What
 * matters is the accessibility tree, where `display: none` is the difference
 * between one navigation and two copies of it.
 *
 * jsdom applies no Tailwind and no media queries, so each width is stood in
 * for by the rules Tailwind emits there, in the order it emits them — the
 * `lg:` variants after the base utilities they override.
 */
describe("the bar and the tabs together", () => {
  const PHONE = ".hidden { display: none; }";
  const DESK =
    ".hidden { display: none; } .lg\\:flex { display: flex; } .lg\\:block { display: block; } .lg\\:hidden { display: none; }";
  const WIDTHS = [
    ["a phone", PHONE, "app-nav"],
    ["a desktop", DESK, "app-group-tabs"],
  ] as const;

  /** A group's screen as the layout draws it: the header, then the bar. */
  function renderGroup(pathname: string, css?: string) {
    cleanup();
    nav.pathname = pathname;
    const sheet = document.createElement("style");
    if (css) {
      sheet.textContent = css;
      document.head.append(sheet);
    }
    renderWithIntl(
      <>
        <GroupHeader groupId="g1">
          <p>Lisbon, March</p>
        </GroupHeader>
        <GroupNav groupId="g1" />
      </>,
    );
    return () => sheet.remove();
  }

  // The control: with no rules at all, both are there to be found. So the
  // single landmark below is the stylesheet's doing, not the markup's.
  it("are both in the document, for CSS to choose between", () => {
    const done = renderGroup("/groups/g1");
    try {
      expect(
        screen.getAllByRole("navigation", { name: "Group sections" }),
      ).toHaveLength(2);
    } finally {
      done();
    }
  });

  it.each(WIDTHS)(
    "expose exactly one group navigation on %s",
    (_width, css, shown) => {
      for (const pathname of [
        "/groups/g1",
        "/groups/g1/expenses",
        "/groups/g1/members",
        "/groups/g1/settings",
      ]) {
        const done = renderGroup(pathname, css);
        try {
          const exposed = screen.getAllByRole("navigation", {
            name: "Group sections",
          });
          expect(exposed, pathname).toHaveLength(1);
          expect(exposed[0]).toHaveAttribute("data-slot", shown);
          // And so one link to each place, not two.
          expect(
            screen.getAllByRole("link", { name: "Overview" }),
          ).toHaveLength(1);
        } finally {
          done();
        }
      }
    },
  );

  /**
   * One thing inside the group keeps the group's header at the desk, above
   * its own way back. On a phone the bar is on every screen of the group, as
   * it always was.
   */
  it("keeps the header and its tabs over one thing inside the group", () => {
    for (const pathname of [
      "/groups/g1/expenses/e1",
      "/groups/g1/settlements/s1",
      "/groups/g1/members/p1",
      "/groups/g1/versions/v1",
    ]) {
      for (const css of [DESK, PHONE]) {
        const done = renderGroup(pathname, css);
        try {
          expect(
            screen.getAllByRole("navigation", { name: "Group sections" }),
            pathname,
          ).toHaveLength(1);
        } finally {
          done();
        }
      }
    }
  });

  it("drops the header over a form opened at its own address", () => {
    for (const pathname of [
      "/groups/g1/expenses/new",
      "/groups/g1/expenses/e1/edit",
      "/groups/g1/recurring/r1/edit",
      "/groups/g1/import",
      "/groups/g1/merge",
    ]) {
      const done = renderGroup(pathname, DESK);
      try {
        expect(
          document.querySelector("[data-slot=group-header]"),
          pathname,
        ).toBeNull();
      } finally {
        done();
      }
    }
  });

  /**
   * Settle up is a button, not a tab: lit on its own screen, where no tab is,
   * and absent over the overview, whose card holds the same one. The entry
   * drawer opened there changes neither, its address being under Transactions.
   */
  it("offers Settle up from everywhere but the overview", () => {
    cleanup();
    nav.pathname = "/groups/g1/settle";
    const group = () => (
      <GroupHeader groupId="g1">
        <p>Lisbon, March</p>
      </GroupHeader>
    );
    const { rerender } = renderWithIntl(group());
    const lit = () =>
      screen
        .getAllByRole("link")
        .filter((link) => link.hasAttribute("aria-current"))
        .map((link) => link.textContent);
    expect(lit()).toEqual(["Settle up"]);

    nav.pathname = "/groups/g1/expenses/new";
    rerender(group());
    expect(lit()).toEqual(["Settle up"]);

    nav.pathname = "/groups/g1/members/p1";
    rerender(group());
    expect(lit()).toEqual(["People"]);
    expect(screen.getByRole("link", { name: "Settle up" })).toHaveAttribute(
      "href",
      "/groups/g1/settle",
    );

    nav.pathname = "/groups/g1";
    rerender(group());
    expect(screen.queryByRole("link", { name: "Settle up" })).toBeNull();
  });

  /**
   * The entry drawer opens over the screen it was opened from, and the
   * address changes to the drawer's. The screen under it is still the
   * transactions, so their header — and the tabs that say where the reader
   * is — stay drawn under the drawer rather than vanishing behind it.
   */
  it("keeps the header under the entry drawer opened from a tab", () => {
    cleanup();
    nav.pathname = "/groups/g1/expenses";
    const group = (
      <GroupHeader groupId="g1">
        <p>Lisbon, March</p>
      </GroupHeader>
    );
    const { rerender } = renderWithIntl(group);
    expect(document.querySelector("[data-slot=group-header]")).not.toBeNull();

    nav.pathname = "/groups/g1/expenses/new";
    rerender(
      <GroupHeader groupId="g1">
        <p>Lisbon, March</p>
      </GroupHeader>,
    );
    expect(document.querySelector("[data-slot=group-header]")).not.toBeNull();
    expect(screen.getByRole("link", { name: "Transactions" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });
});

describe("a guest's places", () => {
  it("leave out Settings, and keep Add in the middle of the bar", () => {
    cleanup();
    nav.pathname = "/groups/g1";
    renderWithIntl(<GroupNav groupId="g1" isGuest />);
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(
      ["Overview", "Transactions", "Add", "People", "Activity"],
    );
  });

  it("leave Settings out of the tabs as well", () => {
    cleanup();
    nav.pathname = "/groups/g1";
    renderWithIntl(<GroupTabs groupId="g1" isGuest />);
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(
      ["Overview", "Transactions", "People", "Statistics", "Activity"],
    );
  });
});
