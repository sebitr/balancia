import type { MouseEvent, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { ThemeProvider } from "next-themes";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { expectLabelInName } from "../../../tests/helpers/label-in-name";
import { readOrigin } from "@/components/settings/settings-origin";
import { accentTokens } from "@/modules/profile/accent";
import { UserMenu, type ShellActor } from "./user-menu";

/**
 * The account icon, and the panel it opens: what each is called, that the
 * panel stays while things are tried in it, and what Settings remembers.
 */

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useRouter: () => ({ refresh }),
}));
const setAccent = vi.hoisted(() => vi.fn());
vi.mock("@/modules/profile/actions", () => ({
  setAccentColorAction: setAccent,
}));
const setLocale = vi.hoisted(() => vi.fn());
vi.mock("@/i18n/actions", () => ({ setLocaleAction: setLocale }));
const signOut = vi.hoisted(() => vi.fn());
vi.mock("@/components/settings/sign-out", () => ({ signOut }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

// A plain anchor that keeps the press on this page: jsdom cannot navigate,
// and what is under test is what happens before the router takes over.
vi.mock("next/link", () => ({
  useLinkStatus: () => ({ pending: false }),
  default: ({
    href,
    children,
    onClick,
    transitionTypes,
    ...rest
  }: {
    href: string;
    children: ReactNode;
    onClick?: (event: MouseEvent<HTMLAnchorElement>) => void;
    transitionTypes?: string[];
  }) => (
    <a
      href={href}
      data-transition={transitionTypes?.join(" ")}
      onClick={(event) => {
        onClick?.(event);
        event.preventDefault();
      }}
      {...rest}
    >
      {children}
    </a>
  ),
}));

const ADA: ShellActor = {
  label: "Ada Lovelace",
  isGuest: false,
  account: { email: "ada@example.org", accent: "plum", demo: false },
};

function renderMenu(
  props: Partial<Parameters<typeof UserMenu>[0]> = {},
  options?: Parameters<typeof renderWithIntl>[1],
) {
  return renderWithIntl(
    <ThemeProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      storageKey="balancia-theme"
    >
      <UserMenu actor={ADA} {...props} />
    </ThemeProvider>,
    options,
  );
}

async function openPanel(name = "Your account") {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name }));
  return { user, panel: await screen.findByRole("dialog") };
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  document.documentElement.className = "";
  vi.clearAllMocks();
  setAccent.mockResolvedValue({ ok: true });
  setLocale.mockResolvedValue(undefined);
  signOut.mockResolvedValue(true);
});

afterEach(() => {
  window.history.replaceState(null, "", "/");
  document.documentElement.removeAttribute("style");
});

describe("the account icon", () => {
  it("is named for the account it opens, not for settings", async () => {
    renderMenu();
    expect(screen.queryByRole("button", { name: "Settings" })).toBeNull();

    const { panel } = await openPanel();
    expect(panel).toHaveAccessibleName("Your account");
    expect(within(panel).getByText("Ada Lovelace")).toBeInTheDocument();
    expect(within(panel).getByText("ada@example.org")).toBeInTheDocument();
  });

  it("is named in French in French", () => {
    renderMenu({}, { locale: "fr" });
    expect(
      screen.getByRole("button", { name: "Ton compte" }),
    ).toBeInTheDocument();
  });

  it("opens nothing for a guest, who has no account behind it", () => {
    renderMenu({ actor: { label: "Ada Lovelace", isGuest: true } });
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });
});

describe("the account panel", () => {
  it("changes the theme and stays open, in silence", async () => {
    renderMenu();
    const { user, panel } = await openPanel();
    const themes = within(panel).getByRole("radiogroup", { name: "Theme" });
    expect(within(themes).getByRole("radio", { name: "Auto" })).toBeChecked();

    await user.click(within(themes).getByRole("radio", { name: "Dark" }));

    await waitFor(() => expect(document.documentElement).toHaveClass("dark"));
    expect(localStorage.getItem("balancia-theme")).toBe("dark");
    expect(within(themes).getByRole("radio", { name: "Dark" })).toBeChecked();
    expect(panel).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("paints a colour at once, and keeps it when the panel is opened again", async () => {
    renderMenu();
    const { user, panel } = await openPanel();
    await user.click(within(panel).getByRole("radio", { name: "Ocean" }));

    expect(setAccent).toHaveBeenCalledExactlyOnceWith("ocean");
    const style = document.documentElement.style;
    expect(style.getPropertyValue("--primary")).toBe(
      accentTokens("ocean")["--primary"],
    );
    expect(toast.success).not.toHaveBeenCalled();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const again = await openPanel();
    expect(
      within(again.panel).getByRole("radio", { name: "Ocean" }),
    ).toBeChecked();
  });

  it("shows a colour chosen somewhere else, once the page knows it", async () => {
    const tree = (accent: "plum" | "mint") => (
      <UserMenu
        actor={{
          label: "Ada Lovelace",
          isGuest: false,
          account: { email: "ada@example.org", accent, demo: false },
        }}
      />
    );
    const { rerender } = renderWithIntl(tree("plum"));
    rerender(tree("mint"));
    const { panel } = await openPanel();
    expect(within(panel).getByRole("radio", { name: "Mint" })).toBeChecked();
  });

  it("puts a refused colour back and says so", async () => {
    setAccent.mockResolvedValue({ ok: false });
    renderMenu();
    const { user, panel } = await openPanel();
    await user.click(within(panel).getByRole("radio", { name: "Ocean" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "That colour could not be saved.",
      ),
    );
    expect(within(panel).getByRole("radio", { name: "Plum" })).toBeChecked();
    expect(document.documentElement.style.getPropertyValue("--primary")).toBe(
      accentTokens("plum")["--primary"],
    );
  });

  it("changes the language, each named in itself", async () => {
    renderMenu();
    const { user, panel } = await openPanel();
    const languages = within(panel).getByRole("radiogroup", {
      name: "Language",
    });
    expect(
      within(languages)
        .getAllByRole("radio")
        .map((one) => [one.textContent, one.lang]),
    ).toEqual([
      ["English", "en"],
      ["Français", "fr"],
      ["Deutsch", "de"],
    ]);

    await user.click(within(languages).getByRole("radio", { name: "Deutsch" }));
    expect(setLocale).toHaveBeenCalledExactlyOnceWith("de");
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it("leads to settings, which remembers the screen to come back to", async () => {
    window.history.replaceState(null, "", "/groups/g1/expenses?cat=lodging");
    renderMenu();
    const { user, panel } = await openPanel();
    const link = within(panel).getByRole("link", { name: "Settings" });
    expect(link).toHaveAttribute("href", "/settings");

    expect(readOrigin()).toBeNull();
    await user.click(link);
    expect(readOrigin()).toBe("/groups/g1/expenses?cat=lodging");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("asks before signing out", async () => {
    renderMenu();
    const { user, panel } = await openPanel();
    await user.click(within(panel).getByRole("button", { name: "Sign out" }));

    const sheet = await screen.findByRole("alertdialog");
    expect(signOut).not.toHaveBeenCalled();
    await user.click(within(sheet).getByRole("button", { name: "Sign out" }));
    expect(signOut).toHaveBeenCalledOnce();
  });
});

describe("the menu's account row", () => {
  /*
   * Its name has to hold every word the row shows. The initials used to be
   * written beside the two lines and the lines ran together, so the row read
   * "ALAda LovelaceSettings" to anybody comparing — axe failed the dashboard
   * on it (label-content-name-mismatch).
   */
  it("shows only words its name says", () => {
    renderMenu({ variant: "sidebar" });

    const name = "Ada Lovelace, Your account";
    const row = screen.getByRole("button", { name });
    expectLabelInName(row, name);
    expect(row.querySelector("[data-initials]")).toHaveAttribute(
      "data-initials",
      "AL",
    );
  });
});
