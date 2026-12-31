import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import type { NavigationGroup } from "@/modules/balances/navigation";

/**
 * The desktop sidebar: what it holds for whom, how it folds, and what its
 * one filled button does in and out of a group.
 *
 * `Link` is a plain anchor that writes `transitionTypes` to an attribute, as
 * in `group-nav.test.tsx`. The toast module is stubbed only to prove it is
 * never called: folding the sidebar is a control that flicks back, and says
 * it for itself (AGENTS.md).
 */
const nav = vi.hoisted(() => ({ pathname: "/dashboard" }));

vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ refresh: vi.fn() }),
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

vi.mock("@/components/theme/theme-toggle", () => ({
  ThemeToggle: () => (
    <button type="button" aria-label="Theme">
      Theme
    </button>
  ),
}));

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

// What the palette asks the server, when one is mounted beside the sidebar.
vi.mock("@/modules/search/actions", () => ({
  searchPaletteAction: async () => ({
    ok: true,
    data: { groups: [], people: [], entries: null },
  }),
}));

const { AppSidebar } = await import("./app-sidebar");

const SEBASTIEN = {
  label: "Sébastien B.",
  isGuest: false as const,
  account: {
    email: "sebastien@example.org",
    accent: "plum" as const,
    demo: false,
  },
};
const { CommandPalette } = await import("./command-palette");
const { SidebarGroupAdd } = await import("./sidebar-group-add");
const { SidebarFrame } = await import("./sidebar-context");
const { SidebarGroups } = await import("./sidebar-groups");
const { KnownGroupsOwner } = await import("./known-groups");

const GROUPS: NavigationGroup[] = [
  {
    id: "g1",
    name: "Lisbon, March",
    icon: null,
    iconColor: null,
    direction: "owes",
    amounts: [
      { minorUnits: "24800", currency: "EUR" },
      { minorUnits: "-6220", currency: "CHF" },
    ],
    lastActivityAt: "2026-08-12T10:00:00.000Z",
  },
  {
    id: "g2",
    name: "Book club",
    icon: null,
    iconColor: null,
    direction: "owed",
    amounts: [{ minorUnits: "1250", currency: "EUR" }],
    lastActivityAt: "2026-08-11T10:00:00.000Z",
  },
];

afterEach(() => {
  document.cookie = "balancia_sidebar=; path=/; max-age=0";
  toast.success.mockClear();
});

/**
 * What the tips on screen say. By their slot and not by `role="tooltip"`,
 * which is the library's to set: a test that looks for none would go on
 * passing under one that sets no role.
 */
function shownTips() {
  return [...document.querySelectorAll("[data-slot=tooltip-content]")].map(
    // The words, and not the arrow after them.
    (tip) => tip.firstChild?.textContent,
  );
}

function renderSidebar({
  isGuest = false,
  group = null,
  pathname = "/dashboard",
  collapsed = false,
  groups = GROUPS,
  deviceGroups,
}: {
  deviceGroups?: { id: string; name: string; icon: null; iconColor: null }[];
  isGuest?: boolean;
  group?: { id: string; name: string } | null;
  pathname?: string;
  collapsed?: boolean;
  groups?: NavigationGroup[];
} = {}) {
  cleanup();
  nav.pathname = pathname;
  // The device's cookie, which the server read into `initialCollapsed` and
  // the browser holds too.
  document.cookie = collapsed
    ? "balancia_sidebar=collapsed; path=/"
    : "balancia_sidebar=; path=/; max-age=0";
  renderWithIntl(
    // Whose groups may be kept, as the layouts say it; see `known-groups.tsx`.
    <KnownGroupsOwner userId={isGuest ? null : "user-sebastien"}>
      <SidebarFrame initialCollapsed={collapsed}>
        <AppSidebar
          actor={isGuest ? { label: "Tomás", isGuest } : SEBASTIEN}
          group={group}
          // What the group layout hands the shell: the group's own Add.
          add={group ? <SidebarGroupAdd groupId={group.id} /> : undefined}
          notifications={
            isGuest ? undefined : <a href="/notifications">Notifications</a>
          }
          groups={
            isGuest ? undefined : (
              <SidebarGroups groups={groups} groupId={group?.id ?? null} />
            )
          }
          guestCard={isGuest ? <p>Keep Lisbon, March</p> : undefined}
          deviceGroups={deviceGroups}
        />
      </SidebarFrame>
    </KnownGroupsOwner>,
  );
  return screen.getByRole("banner");
}

describe("AppSidebar", () => {
  it("holds search, add, the places, the groups and the account", () => {
    const side = renderSidebar();

    expect(
      within(side).getByRole("link", { name: "Balancia home" }),
    ).toHaveAttribute("href", "/dashboard");
    // No palette is mounted beside this sidebar, as the shell mounts one:
    // the button is there and named, and not pressable for nothing.
    const search = within(side).getByRole("button", {
      name: /Search or jump to/,
    });
    expect(search).toBeDisabled();
    expect(search).toHaveAttribute("data-shortcut", "mod+k");

    const places = within(side).getByRole("navigation", { name: "Balancia" });
    expect(
      within(places)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Home", "Notifications"]);
    expect(within(places).getByRole("link", { name: "Home" })).toHaveAttribute(
      "aria-current",
      "page",
    );

    expect(
      within(side).getByRole("link", { name: "New group" }),
    ).toHaveAttribute("href", "/dashboard?new");
    expect(
      within(side).getByRole("navigation", { name: "Your groups" }),
    ).toBeInTheDocument();
    expect(
      within(side).getByRole("button", {
        name: "Sébastien B., Your account",
      }),
    ).toHaveAttribute("aria-haspopup", "dialog");
  });

  /** A person's page is one of Home's lists opened, with no row of its own. */
  it("keeps Home lit on a person's page, without calling it the page", () => {
    cleanup();
    renderSidebar({ pathname: "/people/3f0c1d52-9a5e-4c55-8f0f-6b1d2c3e4f50" });
    expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute(
      "aria-current",
      "true",
    );
  });

  it("opens the command palette the shell mounts beside it", async () => {
    cleanup();
    nav.pathname = "/dashboard";
    renderWithIntl(
      <SidebarFrame initialCollapsed={false}>
        <AppSidebar actor={SEBASTIEN} group={null} />
        <CommandPalette group={null} isGuest={false} />
      </SidebarFrame>,
    );

    const search = screen.getByRole("button", { name: /Search or jump to/ });
    expect(search).toBeEnabled();
    expect(search).toHaveAttribute("aria-haspopup", "dialog");
    await userEvent.click(search);
    expect(
      await screen.findByRole("dialog", { name: "Search or jump to" }),
    ).toBeInTheDocument();
  });

  it("asks which group to add to, outside a group", async () => {
    const side = renderSidebar();

    await userEvent.click(
      within(side).getByRole("button", { name: "Add expense" }),
    );
    const chooser = await screen.findByRole("dialog", {
      name: "Add to which group?",
    });
    // The chooser's own order, most recently active first.
    expect(
      within(chooser)
        .getAllByRole("link")
        .map((link) => link.getAttribute("href")),
    ).toEqual(["/groups/g1/expenses/new", "/groups/g2/expenses/new"]);
  });

  it("offers a group instead when there is none to add to", () => {
    const side = renderSidebar({ groups: [] });

    // Rendered once with the list to publish it, then read back.
    expect(
      within(side).queryByRole("button", { name: "Add expense" }),
    ).toBeNull();
    const links = within(side).getAllByRole("link", { name: "New group" });
    expect(links[0]).toHaveAttribute("href", "/dashboard?new");
    expect(
      within(side).getByText(/No groups yet\. A group you create or join/),
    ).toBeInTheDocument();
  });

  it("adds to the group being read, as the bar's own Add does", () => {
    const side = renderSidebar({
      group: { id: "g1", name: "Lisbon, March" },
      pathname: "/groups/g1/members",
    });

    const add = within(side).getByRole("link", { name: "Add expense" });
    expect(add).toHaveAttribute("href", "/groups/g1/expenses/new");
    // Into a drawer over the screen: no direction for the screen to move in.
    expect(add).not.toHaveAttribute("data-transition");
    // And out of the group is back up a level.
    expect(within(side).getByRole("link", { name: "Home" })).toHaveAttribute(
      "data-transition",
      "pop",
    );
  });

  // The fallback is what keeps a real instance, which sets no
  // `--demo-banner-h`, at the whole window.
  it("is as tall as the window less the demo banner", () => {
    renderSidebar();
    expect(document.querySelector('[data-slot="app-sidebar"]')).toHaveClass(
      "lg:top-[var(--demo-banner-h,0px)]",
      "lg:h-[calc(100dvh-var(--demo-banner-h,0px))]",
    );
  });

  /*
   * The button's picture changes as the menu folds, and that is a change to
   * the document like the ones the menu measures itself again for.
   */
  it("measures itself once to fold, and again when a place changes", async () => {
    const side = renderSidebar({ group: { id: "g1", name: "Lisbon, March" } });
    const measured = vi.spyOn(
      side.querySelector(".tide-list")!,
      "getBoundingClientRect",
    );
    await userEvent.click(
      within(side).getByRole("button", { name: "Collapse the sidebar" }),
    );
    expect(measured).toHaveBeenCalledTimes(1);

    side.querySelector("[data-tide-row]")!.setAttribute("aria-current", "page");
    await waitFor(() => expect(measured.mock.calls.length).toBeGreaterThan(1));
  });

  /*
   * What the stylesheet used to read off the body's `style` for itself, at the
   * cost of asking again for every inline style written anywhere.
   */
  it("says on the root when a dialog has locked the page", async () => {
    renderSidebar();
    const root = document.documentElement;
    const { style } = document.body;
    // Base UI's own trial, a moment before it locks.
    style.overflowY = "hidden";
    await Promise.resolve();
    expect(root).not.toHaveAttribute("data-page-locked");
    style.overflowX = "hidden";
    await waitFor(() => expect(root).toHaveAttribute("data-page-locked"));
    style.overflowX = "";
    style.overflowY = "";
    await waitFor(() => expect(root).not.toHaveAttribute("data-page-locked"));
  });

  it("folds to its icons and back, keeping every name, in silence", async () => {
    const side = renderSidebar({ group: { id: "g1", name: "Lisbon, March" } });
    const frame = document.querySelector("[data-slot=app-frame]")!;
    expect(frame).toHaveAttribute("data-sidebar", "expanded");

    const fold = within(side).getByRole("button", {
      name: "Collapse the sidebar",
    });
    await userEvent.click(fold);

    expect(frame).toHaveAttribute("data-sidebar", "collapsed");
    expect(document.cookie).toContain("balancia_sidebar=collapsed");
    // The same button, still focused, now says what it will do next.
    const unfold = within(side).getByRole("button", {
      name: "Expand the sidebar",
    });
    expect(unfold).toBe(fold);
    expect(unfold).toHaveFocus();

    // Every control keeps its name, though the words are off the screen.
    expect(within(side).getByRole("link", { name: "Home" })).toBeTruthy();
    expect(
      within(side).getByRole("link", {
        // The figure and its currency are held together by a no-break space.
        name: /^Lisbon, March, you are owed €248\.00, you owe CHF\s62\.20$/,
      }),
    ).toBeTruthy();
    // Still laid out where they were, and faded by the stylesheet.
    expect(
      within(within(side).getByRole("link", { name: "Home" })).getByText(
        "Home",
      ),
    ).toHaveClass("tide-label");

    await userEvent.click(unfold);
    expect(frame).toHaveAttribute("data-sidebar", "expanded");
    expect(document.cookie).not.toContain("balancia_sidebar=collapsed");
    expect(toast.success).not.toHaveBeenCalled();
  });

  /*
   * It stood on the page, past the menu's edge and against the title there: a
   * control of the menu's that looked like the page's.
   */
  it("holds its fold button in the wordmark's row, and in its place folded", async () => {
    const side = renderSidebar();
    const fold = within(side).getByRole("button", {
      name: "Collapse the sidebar",
    });
    const mark = within(side).getByRole("link", { name: "Balancia home" });
    // On the menu's own colour, so in its inks, and next after the wordmark.
    expect(fold.closest(".on-tide")).toContainElement(mark);
    expect(
      mark.compareDocumentPosition(fold) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(mark.closest("[inert]")).toBeNull();

    // A folded menu is as wide as one of the two, and Home is a row below.
    await userEvent.click(fold);
    expect(mark.closest("[inert]")).not.toBeNull();
    expect(fold.closest("[inert]")).toBeNull();
  });

  it("lights a group's tile in the copy the bay uncovers", () => {
    const side = renderSidebar({ group: { id: "g1", name: "Lisbon, March" } });
    const tile = (row: string) =>
      side.querySelector(`${row} [data-slot=group-icon-tile]`);
    expect(tile('[data-tide-ink="g1"]')).toHaveClass("bg-primary");
    expect(tile('[data-tide-row="g1"]')).not.toHaveClass("bg-primary");
  });

  it("keeps a heading written while the bay passes over it", () => {
    const side = renderSidebar();
    // Once in the menu, once in the ink the bay uncovers.
    expect(within(side).getAllByText("Groups")).toHaveLength(2);
    expect(
      within(side).getAllByRole("link", { name: "New group" }),
    ).toHaveLength(1);
  });

  it("draws folded from the first paint when the device asked for it", () => {
    const side = renderSidebar({ collapsed: true });
    expect(document.querySelector("[data-slot=app-frame]")).toHaveAttribute(
      "data-sidebar",
      "collapsed",
    );
    expect(
      within(side).getByRole("button", { name: "Expand the sidebar" }),
    ).toBeTruthy();
  });

  /**
   * Home and a group are two layouts, so moving between them mounts a new
   * frame, and the router may hand it a render kept from before the toggle
   * was last pressed. The browser's cookie is the newer word.
   */
  it("takes the device's cookie over a render made before it changed", () => {
    cleanup();
    document.cookie = "balancia_sidebar=collapsed; path=/";
    renderWithIntl(
      <SidebarFrame initialCollapsed={false}>
        <p>screen</p>
      </SidebarFrame>,
    );
    expect(document.querySelector("[data-slot=app-frame]")).toHaveAttribute(
      "data-sidebar",
      "collapsed",
    );
  });

  it("shows a folded control's name as a tip on focus", async () => {
    const side = renderSidebar({ collapsed: true });

    await act(async () => {
      within(side).getByRole("button", { name: "Add expense" }).focus();
    });
    // The button is named the same, so the tip has no role of its own.
    await waitFor(() =>
      expect(
        document.querySelector("[data-slot=tooltip-content]"),
      ).toHaveTextContent("Add expense"),
    );
  });

  /**
   * An open menu shows no tips, so nothing on screen says a control still
   * thinks it is hovered — until the menu folds and every one the pointer
   * crossed on its way to the toggle says its name at once.
   */
  it("folds without the tips of controls the pointer has left", async () => {
    const side = renderSidebar();
    for (const control of [
      within(side).getByRole("link", { name: "Balancia home" }),
      within(side).getByRole("button", { name: /Search or jump to/ }),
      within(side).getByRole("button", { name: "Add expense" }),
    ]) {
      await userEvent.hover(control);
      // Past the provider's delay, so the tip has asked to open.
      await act(() => new Promise((resolve) => setTimeout(resolve, 250)));
      await userEvent.unhover(control);
    }

    await userEvent.click(
      within(side).getByRole("button", { name: "Collapse the sidebar" }),
    );
    expect(shownTips()).toEqual([]);
  });

  it("does not bring back a tip that was up when the menu opened", async () => {
    const side = renderSidebar({ collapsed: true });
    const add = within(side).getByRole("button", { name: "Add expense" });
    await userEvent.hover(add);
    await waitFor(() => expect(shownTips()).toEqual(["Add expense"]));

    // As ⌘\ does it: the toggle pressed with the pointer still elsewhere.
    const toggle = within(side).getByRole("button", { name: /the sidebar$/ });
    act(() => toggle.click());
    expect(shownTips()).toEqual([]);
    await userEvent.unhover(add);

    act(() => toggle.click());
    expect(document.querySelector("[data-slot=app-frame]")).toHaveAttribute(
      "data-sidebar",
      "collapsed",
    );
    expect(shownTips()).toEqual([]);
  });

  /**
   * The menu draws its list three times: itself, in ink for the page to flow
   * over, and the names it pours out when folded. Only the first may be
   * anything to a keyboard or a screen reader, and all three have to hold the
   * same places for the shapes to land on them.
   */
  it("draws its places again for the page to flow over, out of reach", () => {
    const side = renderSidebar({
      group: { id: "g1", name: "Lisbon, March" },
      pathname: "/groups/g1",
    });
    const keys = (name: string) =>
      [...side.querySelectorAll(`[data-tide-${name}]`)].map((row) =>
        row.getAttribute(`data-tide-${name}`),
      );
    expect(keys("row")).toEqual(["/dashboard", "g1", "g2"]);
    expect(keys("ink")).toEqual(keys("row"));
    expect(keys("name")).toEqual(keys("row"));

    for (const copy of side.querySelectorAll(
      "[data-tide-ink], [data-tide-name]",
    )) {
      const layer = copy.closest("[inert]");
      expect(layer).toHaveAttribute("aria-hidden", "true");
      expect(layer!.querySelector("a[data-tide-row], button")).toBeNull();
    }
    // Where the reader is, said by the one real copy.
    expect(side.querySelectorAll("[data-tide-row][aria-current]")).toHaveLength(
      1,
    );
  });

  it("pours a folded group's name with where the reader stands in it", () => {
    const side = renderSidebar({ collapsed: true });
    const poured = side.querySelector<HTMLElement>("[data-tide-name=g1]")!;
    expect(poured).toHaveTextContent(
      /Lisbon, March you are owed €248\.00 you owe CHF\s62\.20/,
    );
    // In the tones' own inks, which the menu re-points and never the accent.
    expect(within(poured).getByText("you are owed €248.00")).toHaveClass(
      "text-positive-ink",
    );
  });

  it("gives every place a picture that can wiggle", () => {
    const side = renderSidebar();
    for (const row of side.querySelectorAll("[data-tide-row]")) {
      expect(row.querySelector(".tide-wiggle")).not.toBeNull();
    }
    for (const name of [/Search or jump to/, "Add expense", /sidebar/]) {
      const control = within(side).getByRole("button", { name });
      expect(control).toHaveClass("tide-control");
      expect(control.querySelector(".tide-wiggle svg")).not.toBeNull();
    }
  });

  it("gives a guest their group, the case for an account and the theme", () => {
    const side = renderSidebar({
      isGuest: true,
      group: { id: "g1", name: "Lisbon, March" },
      pathname: "/groups/g1",
    });

    expect(within(side).getByText("Lisbon, March")).toBeInTheDocument();
    expect(
      within(side).getByRole("button", { name: /Search this group/ }),
    ).toBeDisabled();
    expect(
      within(side).getByRole("link", { name: "Add expense" }),
    ).toHaveAttribute("href", "/groups/g1/expenses/new");
    expect(within(side).getByText("Keep Lisbon, March")).toBeInTheDocument();
    expect(within(side).getByRole("button", { name: "Theme" })).toBeTruthy();
    expect(within(side).getByText("guest")).toBeInTheDocument();

    // One group and no account: nowhere else to go, nothing to be told.
    expect(within(side).queryByRole("link", { name: "Home" })).toBeNull();
    expect(
      within(side).queryByRole("link", { name: "Balancia home" }),
    ).toBeNull();
    expect(within(side).queryByRole("navigation")).toBeNull();
    expect(within(side).queryByRole("link", { name: /Settings/ })).toBeNull();
  });

  it("gives a guest with several groups on this device a rail of them", () => {
    const side = renderSidebar({
      isGuest: true,
      group: { id: "g1", name: "Lisbon, March" },
      pathname: "/groups/g1",
      deviceGroups: [
        { id: "g2", name: "Flat", icon: null, iconColor: null },
        { id: "g1", name: "Lisbon, March", icon: null, iconColor: null },
        { id: "g3", name: "Birthday dinner", icon: null, iconColor: null },
      ],
    });

    // Board A1 at 1280: the way home is the device's list, and every group
    // on the device is a row under "On this device".
    expect(within(side).getByRole("link", { name: "Home" })).toHaveAttribute(
      "href",
      "/groups",
    );
    const rail = within(side).getByRole("navigation", {
      name: "On this device",
    });
    const rows = within(rail).getAllByRole("link");
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveAccessibleName("Flat");
    expect(rows[1]).toHaveAccessibleName("Lisbon, March");
    expect(rows[2]).toHaveAccessibleName("Birthday dinner");
    expect(rows[1]).toHaveAttribute("href", "/groups/g1");
    expect(rows[1]).toHaveAttribute("aria-current", "page");
    expect(rows[0]).not.toHaveAttribute("aria-current");
    // Still a guest's sidebar: the case for an account, and no inbox.
    expect(within(side).getByText("Keep Lisbon, March")).toBeInTheDocument();
    expect(
      within(side).queryByRole("link", { name: /Notifications/ }),
    ).toBeNull();
  });
});
