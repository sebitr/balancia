import type { ReactElement, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTranslator } from "use-intl/core";
import en from "../../../../../messages/en.json";
import { createDateFormatter } from "@/i18n/format";
import { renderWithIntl } from "../../../../../tests/helpers/intl";
import type { GroupAccess } from "@/lib/security/authorization";

/**
 * Which rows a group's settings show, to whom and in what order.
 *
 * The page is a Server Component, called here and its output mounted. The rows
 * are the real ones; what is stood in for is the server behind them.
 */

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: "settingsPage" | "groupSettings") =>
    createTranslator({ locale: "en", messages: en, namespace }),
}));

vi.mock("next/link", () => ({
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

const DATES = createDateFormatter({
  formatLocale: "en",
  timeZone: "UTC",
  dateFormat: "auto",
});

const { requireGroupAccess, summarize, describeJoinLink, balances, redirect } =
  vi.hoisted(() => ({
    requireGroupAccess: vi.fn<() => Promise<GroupAccess>>(),
    summarize: vi.fn(),
    describeJoinLink: vi.fn(),
    balances: vi.fn(),
    redirect: vi.fn((to: string) => {
      throw new Error(`redirected to ${to}`);
    }),
  }));

vi.mock("next/navigation", () => ({
  redirect,
  usePathname: () => "/groups/g1/settings",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/i18n/preferences", () => ({
  getNumberLocale: async () => "en",
  getDateFormatter: async () => DATES,
}));
vi.mock("@/lib/actions", () => ({ requireGroupAccess }));
vi.mock("@/lib/security/join-link", () => ({ describeJoinLink }));
vi.mock("@/modules/balances/service", () => ({ loadGroupBalances: balances }));
vi.mock("@/modules/groups/service", () => ({
  getGroupProfile: async () => ({
    name: "Lisbon, March",
    description: null,
    icon: null,
    iconColor: null,
  }),
  countUnclaimedParticipants: async () => 0,
}));
vi.mock("@/modules/notifications/service", () => ({
  listMutedGroups: async () => [],
}));
vi.mock("@/modules/recurring/service", () => ({
  runningSeriesByPerson: async () => new Map([["p-ada", ["Rent"]]]),
}));
vi.mock("@/modules/snapshots/service", () => ({
  summarizeEarlierVersions: summarize,
}));
vi.mock("@/modules/groups/actions", () => ({}));
vi.mock("@/modules/join/actions", () => ({}));
vi.mock("@/modules/notifications/actions", () => ({}));

const { default: GroupSettingsPage } = await import("./page");

const PERMISSIONS = {
  owner: {
    manageGroupSettings: true,
    manageInvitations: true,
    manageGroupLink: true,
    importData: true,
    exportData: true,
    viewEarlierVersions: true,
  },
  member: {
    importData: true,
    exportData: true,
    viewEarlierVersions: true,
    leaveGroup: true,
  },
  guest: {},
};

function access(
  role: "owner" | "member" | "guest",
  archivedAt: Date | null = null,
): GroupAccess {
  return {
    groupId: "g1",
    actor:
      role === "guest"
        ? { kind: "guest" }
        : { kind: "user", userId: "u1", name: "Ada" },
    participantId: "p-ada",
    role,
    permissions: PERMISSIONS[role],
    group: {
      id: "g1",
      name: "Lisbon, March",
      currencyMode: "separate",
      baseCurrency: "EUR",
      timezone: "Europe/Lisbon",
      archivedAt,
    },
  } as unknown as GroupAccess;
}

async function renderSettings() {
  const page = (await GroupSettingsPage({
    params: Promise.resolve({ groupId: "g1" }),
  } as PageProps<"/groups/[groupId]/settings">)) as ReactElement;
  return renderWithIntl(page);
}

/** The rows top to bottom, by what each is called and is set to. */
function rows(container: HTMLElement): (string | null)[] {
  return [
    ...container.querySelectorAll("section button, section a, section label"),
  ]
    .filter((row) => row.getAttribute("role") !== "switch")
    .map((row) => row.textContent);
}

const cards = (container: HTMLElement) =>
  [...container.querySelectorAll("section")].map(rows);

beforeEach(() => {
  vi.clearAllMocks();
  summarize.mockResolvedValue({
    count: 3,
    newest: "2026-12-23",
    keeping: true,
  });
  describeJoinLink.mockResolvedValue({
    status: "active",
    url: "https://balancia.test/join/g/T",
    expiresAt: null,
  });
  balances.mockResolvedValue({ currencies: [] });
});

describe("a group's settings", () => {
  it("are eight rows in three cards for its owner", async () => {
    requireGroupAccess.mockResolvedValue(access("owner"));
    const { container } = await renderSettings();

    expect(cards(container)).toEqual([
      [
        expect.stringMatching(/^Lisbon, MarchName, icon and description$/),
        "Group linkNever expires",
        expect.stringMatching(/^Timezone.*Lisbon/),
        "Notifications",
      ],
      ["Export or import", expect.stringMatching(/^Earlier versions.*23/)],
      ["Archive group", "Delete group"],
    ]);
    // Nobody's balance is read for a reader who has no Leave.
    expect(balances).not.toHaveBeenCalled();
  });

  it("are only what is theirs for a member", async () => {
    requireGroupAccess.mockResolvedValue(access("member"));
    const { container } = await renderSettings();

    expect(cards(container)).toEqual([
      ["Notifications"],
      ["Export or import", expect.stringMatching(/^Earlier versions/)],
      ["Leave group"],
    ]);
    expect(describeJoinLink).not.toHaveBeenCalled();
  });

  it("send a guest to the group, having nothing for them", async () => {
    requireGroupAccess.mockResolvedValue(access("guest"));
    await expect(renderSettings()).rejects.toThrow("redirected to /groups/g1");
  });

  it("tell a member who owes why they cannot leave, and offer no button", async () => {
    balances.mockResolvedValue({
      currencies: [
        {
          currency: "EUR",
          balances: [
            { participantId: "p-ada", amount: -4500n },
            { participantId: "p-ben", amount: 4500n },
          ],
        },
        { currency: "CHF", balances: [{ participantId: "p-ada", amount: 0n }] },
      ],
    });
    requireGroupAccess.mockResolvedValue(access("member"));
    await renderSettings();

    expect(screen.getByText(/€45\.00/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Leave group/ })).toBeNull();
  });

  it("tell a member who leaves which recurring expenses will stop", async () => {
    requireGroupAccess.mockResolvedValue(access("member"));
    await renderSettings();

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: /Leave group/ }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent(
      "Rent will stop being added until somebody edits who shares it.",
    );
  });

  it("put the way back first once archived, and offer nothing it refuses", async () => {
    requireGroupAccess.mockResolvedValue(access("owner", new Date()));
    const { container } = await renderSettings();

    const [first, second, third, last] = cards(container);
    expect(first).toEqual([expect.stringMatching(/^Restore group/)]);
    // The link is a fact here, not a row to press.
    expect(second).toHaveLength(3);
    expect(
      screen.getByText("Closed while the group is archived."),
    ).toBeInTheDocument();
    expect(third[0]).toBe("Export");
    expect(last).toEqual(["Delete group"]);
    expect(describeJoinLink).not.toHaveBeenCalled();
  });
});

describe("the way into a group's earlier versions", () => {
  it("opens them", async () => {
    requireGroupAccess.mockResolvedValue(access("member"));
    await renderSettings();
    expect(
      screen.getByRole("link", { name: /Earlier versions/ }),
    ).toHaveAttribute("href", "/groups/g1/versions");
  });

  it("says when the first is kept, before there is one", async () => {
    summarize.mockResolvedValue({ count: 0, newest: null, keeping: true });
    requireGroupAccess.mockResolvedValue(access("member"));
    await renderSettings();
    expect(screen.getByText("From tonight")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Earlier versions/ })).toBeNull();
  });

  it("promises an archived group no first one", async () => {
    summarize.mockResolvedValue({ count: 0, newest: null, keeping: true });
    requireGroupAccess.mockResolvedValue(access("owner", new Date()));
    await renderSettings();
    expect(screen.queryByText("Earlier versions")).toBeNull();
  });

  it("is not there on a server that keeps none", async () => {
    summarize.mockResolvedValue({ count: 0, newest: null, keeping: false });
    requireGroupAccess.mockResolvedValue(access("member"));
    await renderSettings();
    expect(screen.queryByText("Earlier versions")).toBeNull();
  });
});
