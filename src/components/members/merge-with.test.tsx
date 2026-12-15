import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { PeopleCard, type PersonView } from "./people-card";

/**
 * "Merge with…" on People (board F1): an owner, on a place with an account,
 * picks which other place in the group is also that person — and is taken to
 * the preview. Nothing is merged, asked or said from here.
 */

const push = vi.fn();
const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: (href: string) => push(href),
    refresh: () => refresh(),
    replace: vi.fn(),
  }),
}));

const { success, error, toastUndoable } = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  toastUndoable: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success, error } }));
vi.mock("@/components/ui/sonner", () => ({ toastUndoable }));

vi.mock("@/modules/groups/actions", () => ({
  addParticipantAction: vi.fn(),
  createInvitationAction: vi.fn(),
  leaveGroupAction: vi.fn(),
  removeParticipantAction: vi.fn(),
  restoreParticipantAction: vi.fn(),
  revokeInvitationAction: vi.fn(),
  updateParticipantAction: vi.fn(async () => ({ ok: true })),
  listKnownPeopleAction: vi.fn(async () => ({
    ok: true,
    data: { people: [] },
  })),
  askToLinkSeatAction: vi.fn(),
  withdrawSeatLinkRequestAction: vi.fn(),
}));

function person(overrides: Partial<PersonView>): PersonView {
  return {
    id: "p",
    name: "Someone",
    email: "",
    isOwner: false,
    access: "none",
    link: null,
    balances: [],
    ...overrides,
  };
}

const ADA = person({
  id: "ada",
  name: "Ada",
  email: "ada@example.com",
  isOwner: true,
  access: "account",
});
const BEN = person({
  id: "ben",
  name: "Ben",
  email: "ben@example.com",
  access: "account",
});
const BENJI = person({
  id: "benji",
  name: "Benji",
  access: "link",
  link: {
    createdAt: "2026-01-10T10:00:00.000Z",
    expiresAt: null,
    lastUsedAt: "2026-01-11T10:00:00.000Z",
  },
});
const CHLOE = person({
  id: "chloe",
  name: "Chloe",
  email: "chloe@example.com",
  access: "account",
});
const FLAT = [ADA, BEN, BENJI, CHLOE];

function renderAs(
  role: "owner" | "member",
  people: PersonView[] = FLAT,
  archived = false,
) {
  return renderWithIntl(
    <PeopleCard
      groupId="g1"
      groupName="Flat"
      archived={archived}
      people={people}
      viewerId={role === "owner" ? "ada" : "chloe"}
      canManage
      canInvite={role === "owner"}
      canRemove={role === "owner"}
      canLeave={role === "member"}
    />,
    { area: "group" },
  );
}

async function openRow(name: string) {
  const user = userEvent.setup();
  const row = screen
    .getAllByRole("button", { expanded: false })
    .find((button) => within(button).queryByText(name, { exact: true }));
  if (!row) throw new Error(`no row for ${name}`);
  await user.click(row);
  return user;
}

beforeEach(() => vi.clearAllMocks());

describe("Merge with…", () => {
  it("lists every other place on an account's row, the ones with an account held shut with the reason, and picks nothing", async () => {
    renderAs("owner");
    await openRow("Ben");

    expect(screen.getByText("Merge with…")).toBeInTheDocument();
    expect(
      screen.getByText(
        "If another place in Flat is also Ben, fold it into Ben's. Nothing moves until Ben agrees.",
      ),
    ).toBeInTheDocument();

    const group = screen.getByRole("radiogroup", { name: "Merge with…" });
    const radios = within(group).getAllByRole("radio");
    // The place that can be folded in first, then the two held shut.
    expect(radios.map((radio) => radio.closest("label")?.textContent)).toEqual([
      expect.stringContaining("Benji"),
      expect.stringContaining("Ada"),
      expect.stringContaining("Chloe"),
    ]);
    expect(radios[0]).toBeEnabled();
    for (const shut of radios.slice(1)) {
      expect(shut).toBeDisabled();
      expect(shut).toHaveAccessibleDescription(
        "Also has an account: two people",
      );
    }
    expect(
      radios.some((radio) => radio.getAttribute("aria-checked") === "true"),
    ).toBe(false);
    expect(
      screen.getByRole("button", { name: "Show what moves" }),
    ).toBeDisabled();
  });

  it("opens the preview for the pair picked, and says nothing on picking", async () => {
    renderAs("owner");
    const user = await openRow("Ben");

    await user.click(screen.getByRole("radio", { name: /Benji/ }));
    expect(success).not.toHaveBeenCalled();
    expect(toastUndoable).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Show what moves" }));
    expect(push).toHaveBeenCalledWith("/groups/g1/merge?place=ben&with=benji");
  });

  it("is not on a place without an account, nor offered to a member, nor in an archived group", async () => {
    const { unmount } = renderAs("owner");
    await openRow("Benji");
    expect(screen.queryByText("Merge with…")).not.toBeInTheDocument();
    unmount();

    const member = renderAs("member");
    await openRow("Chloe");
    expect(screen.queryByText("Merge with…")).not.toBeInTheDocument();
    member.unmount();

    renderAs("owner", FLAT, true);
    await openRow("Ben");
    expect(screen.queryByText("Merge with…")).not.toBeInTheDocument();
  });
});
