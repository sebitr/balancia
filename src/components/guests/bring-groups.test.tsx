import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import type { BringableSeat } from "@/modules/guests/bring";
import { BringGroups } from "./bring-groups";

/**
 * "Bring your groups into your account" (boards B1 and B2).
 *
 * Every seat the device holds, ticked by default, and nothing linked until
 * Confirm — which sends the ticked groups and nothing else. A seat in a group
 * the account is already in is shown, disabled, with the reason.
 */

const { bringGroupsIntoAccountAction, putOffBringingGroupsAction, toastError } =
  vi.hoisted(() => ({
    bringGroupsIntoAccountAction: vi.fn(),
    putOffBringingGroupsAction: vi.fn(),
    toastError: vi.fn(),
  }));

vi.mock("@/modules/guests/actions", () => ({
  bringGroupsIntoAccountAction,
  putOffBringingGroupsAction,
}));
vi.mock("sonner", () => ({ toast: { error: toastError, success: vi.fn() } }));

const FLAT: BringableSeat = {
  groupId: "11111111-1111-4111-8111-111111111111",
  name: "Flat",
  icon: null,
  iconColor: null,
  seatName: "Ben",
  positions: [{ currency: "CHF", minorUnits: "-4250" }],
  expenseCount: 6,
  alreadyAs: null,
  found: "device",
};

const SKI: BringableSeat = {
  groupId: "22222222-2222-4222-8222-222222222222",
  name: "Ski trip",
  icon: null,
  iconColor: null,
  seatName: "Ben",
  positions: [
    { currency: "EUR", minorUnits: "11800" },
    { currency: "CHF", minorUnits: "-3600" },
  ],
  expenseCount: 4,
  alreadyAs: null,
  found: "device",
};

const BIRTHDAY: BringableSeat = {
  groupId: "33333333-3333-4333-8333-333333333333",
  name: "Birthday dinner",
  icon: null,
  iconColor: null,
  seatName: "Ben M.",
  positions: [],
  expenseCount: 1,
  alreadyAs: null,
  found: "device",
};

const onDone = vi.fn();
const onNotNow = vi.fn();

beforeEach(() => {
  bringGroupsIntoAccountAction.mockReset();
  putOffBringingGroupsAction.mockReset();
  putOffBringingGroupsAction.mockResolvedValue({ ok: true });
  toastError.mockReset();
  onDone.mockReset();
  onNotNow.mockReset();
});

function renderChecklist(
  seats: BringableSeat[],
  area = "bringGroups" as const,
) {
  return renderWithIntl(
    <BringGroups
      seats={seats}
      accountName="Ben Martin"
      accountEmail="ben@example.com"
      onDone={onDone}
      onNotNow={onNotNow}
    />,
    { area },
  );
}

describe("the checklist", () => {
  it("lists every seat, ticked, with what would move, and links nothing yet", () => {
    renderChecklist([FLAT, SKI, BIRTHDAY]);

    expect(
      screen.getByRole("heading", {
        name: "Bring your groups into your account",
      }),
    ).toBeVisible();
    expect(screen.getByText(/signed in as/)).toHaveTextContent(
      "You're signed in as Ben Martin.",
    );
    for (const name of ["Flat", "Ski trip", "Birthday dinner"]) {
      expect(
        screen.getByRole("checkbox", { name: new RegExp(name) }),
      ).toBeChecked();
    }
    // A line per currency, never a total.
    const ski = screen.getByRole("checkbox", { name: /Ski trip/ });
    const skiRow = ski.closest("label")!;
    expect(skiRow).toHaveTextContent("4 expenses");
    expect(skiRow).toHaveTextContent("as Ben");
    expect(skiRow).toHaveTextContent(/118\.00/);
    expect(skiRow).toHaveTextContent(/36\.00/);
    expect(
      screen
        .getByRole("checkbox", { name: /Birthday dinner/ })
        .closest("label"),
    ).toHaveTextContent("Settled up");
    expect(
      screen.getByRole("button", { name: "Bring 3 groups in" }),
    ).toBeEnabled();
    expect(bringGroupsIntoAccountAction).not.toHaveBeenCalled();
  });

  it("sends only the ticked groups, and only on Confirm", async () => {
    const user = userEvent.setup();
    bringGroupsIntoAccountAction.mockResolvedValue({
      ok: true,
      data: [
        { status: "claimed", groupId: FLAT.groupId },
        { status: "claimed", groupId: BIRTHDAY.groupId },
      ],
    });
    renderChecklist([FLAT, SKI, BIRTHDAY]);

    await user.click(screen.getByRole("checkbox", { name: /Ski trip/ }));
    expect(bringGroupsIntoAccountAction).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Bring 2 groups in" }));

    expect(bringGroupsIntoAccountAction).toHaveBeenCalledWith([
      FLAT.groupId,
      BIRTHDAY.groupId,
    ]);
    await waitFor(() =>
      expect(onDone).toHaveBeenCalledWith([
        { status: "claimed", groupId: FLAT.groupId },
        { status: "claimed", groupId: BIRTHDAY.groupId },
      ]),
    );
  });

  it("cannot confirm with nothing ticked", async () => {
    const user = userEvent.setup();
    renderChecklist([FLAT]);

    expect(
      screen.getByRole("button", { name: "Bring 1 group in" }),
    ).toBeEnabled();
    await user.click(screen.getByRole("checkbox", { name: /Flat/ }));
    expect(
      screen.getByRole("button", { name: "Nothing ticked" }),
    ).toBeDisabled();
  });

  it("shows a group the account is already in, disabled, with the reason, and never sends it", async () => {
    const user = userEvent.setup();
    bringGroupsIntoAccountAction.mockResolvedValue({
      ok: true,
      data: [{ status: "claimed", groupId: FLAT.groupId }],
    });
    renderChecklist([FLAT, { ...BIRTHDAY, alreadyAs: "Ben Martin" }]);

    const blocked = screen.getByRole("checkbox", { name: /Birthday dinner/ });
    expect(blocked).toBeDisabled();
    expect(blocked).not.toBeChecked();
    expect(blocked).toHaveAccessibleDescription(
      "You're already Ben Martin in this group",
    );
    expect(blocked.closest("label")).toHaveTextContent(
      "Its guest place stays on this device.",
    );

    await user.click(screen.getByRole("button", { name: "Bring 1 group in" }));
    expect(bringGroupsIntoAccountAction).toHaveBeenCalledWith([FLAT.groupId]);
  });

  it("offers This is also me on that row, which opens the preview and merges nothing (F1)", () => {
    renderChecklist([FLAT, { ...BIRTHDAY, alreadyAs: "Ben Martin" }]);

    const also = screen.getByRole("link", { name: "This is also me" });
    // The preview reads the guest place from the cookie on the server, so
    // the address names the group and nothing else.
    expect(also).toHaveAttribute("href", `/groups/${BIRTHDAY.groupId}/merge`);
    expect(
      screen.getAllByRole("link", { name: "This is also me" }),
    ).toHaveLength(1);
    expect(bringGroupsIntoAccountAction).not.toHaveBeenCalled();
  });

  it("offers it on no row the account could bring in", () => {
    renderChecklist([FLAT, SKI]);
    expect(
      screen.queryByRole("link", { name: "This is also me" }),
    ).not.toBeInTheDocument();
  });

  it("offers places found by the account's address apart, unticked, until the reader ticks them", async () => {
    const user = userEvent.setup();
    bringGroupsIntoAccountAction.mockResolvedValue({ ok: true, data: [] });
    const found: BringableSeat = {
      ...SKI,
      seatName: "Ben D.",
      found: "address",
    };
    renderChecklist([FLAT, found]);

    // The device's seat is proved by its link and starts ticked; the one
    // somebody else typed the address on waits for the reader's own tick.
    expect(screen.getByRole("checkbox", { name: /Flat/ })).toBeChecked();
    const ski = screen.getByRole("checkbox", { name: /Ski trip/ });
    expect(ski).not.toBeChecked();
    expect(
      screen.getByRole("group", { name: "On this device" }),
    ).toContainElement(screen.getByRole("checkbox", { name: /Flat/ }));
    expect(
      screen.getByRole("group", { name: "Added with your address" }),
    ).toContainElement(ski);
    expect(screen.getByText(/Someone added/)).toHaveTextContent(
      "Someone added ben@example.com to this group, under a name with no account. Tick it if it's you. Nothing moves until you confirm.",
    );
    // D1 keeps its balances: the offer goes only to the address's owner.
    expect(ski.closest("label")).toHaveTextContent("as Ben D.");
    expect(ski.closest("label")).toHaveTextContent(/118\.00/);
    expect(
      screen.getByText("A group you leave unticked keeps the name as it is."),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Bring 1 group in" }));
    expect(bringGroupsIntoAccountAction).toHaveBeenLastCalledWith([
      FLAT.groupId,
    ]);

    await user.click(ski);
    await user.click(screen.getByRole("button", { name: "Bring 2 groups in" }));
    expect(bringGroupsIntoAccountAction).toHaveBeenLastCalledWith([
      FLAT.groupId,
      SKI.groupId,
    ]);
  });

  it("says it found the reader when every row was found by address", () => {
    renderChecklist([
      { ...FLAT, found: "address" },
      { ...SKI, found: "address" },
    ]);

    expect(
      screen.getByRole("heading", { name: "We found you in 2 other groups" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("group", { name: "On this device" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Nothing ticked" }),
    ).toBeDisabled();
  });

  it("puts it off without linking anything", async () => {
    const user = userEvent.setup();
    renderChecklist([FLAT, SKI]);

    await user.click(screen.getByRole("button", { name: "Not now" }));

    expect(putOffBringingGroupsAction).toHaveBeenCalled();
    expect(bringGroupsIntoAccountAction).not.toHaveBeenCalled();
    await waitFor(() => expect(onNotNow).toHaveBeenCalled());
  });

  it("says a refusal, and stays", async () => {
    const user = userEvent.setup();
    bringGroupsIntoAccountAction.mockResolvedValue({
      ok: false,
      error: "Sign in to continue.",
    });
    renderChecklist([FLAT]);

    await user.click(screen.getByRole("button", { name: "Bring 1 group in" }));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Sign in to continue."),
    );
    expect(onDone).not.toHaveBeenCalled();
  });

  it("is drawn in French with the board's words", () => {
    renderWithIntl(
      <BringGroups
        seats={[FLAT, SKI]}
        accountName="Ben Martin"
        accountEmail="ben@example.com"
        onDone={onDone}
        onNotNow={onNotNow}
      />,
      { area: "onboarding", locale: "fr" },
    );

    expect(
      screen.getByRole("heading", { name: "Ajoute tes groupes à ton compte" }),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Ajouter les 2 groupes" }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Plus tard" })).toBeVisible();
  });
});
