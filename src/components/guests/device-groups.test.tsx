import { describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import type { DeviceGroupView } from "@/modules/guests/device";
import { DeviceGroups } from "./device-groups";

/**
 * "Your groups on this device" (boards A1, A3, A4).
 *
 * Removing a group is a toast with Undo and nothing before it: the seat and
 * its link are untouched, so a confirm sheet would be asking about a loss
 * that is not one. The card leaves at once and comes back on Undo.
 */

const {
  removeGroupFromDeviceAction,
  restoreGroupToDeviceAction,
  toastUndoable,
  toastError,
} = vi.hoisted(() => ({
  removeGroupFromDeviceAction: vi.fn(),
  restoreGroupToDeviceAction: vi.fn(),
  toastUndoable: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/modules/guests/actions", () => ({
  removeGroupFromDeviceAction,
  restoreGroupToDeviceAction,
}));
vi.mock("@/components/ui/sonner", () => ({ toastUndoable, UNDO_WINDOW: 8000 }));
vi.mock("sonner", () => ({ toast: { error: toastError, success: vi.fn() } }));

const FLAT: DeviceGroupView = {
  groupId: "11111111-1111-4111-8111-111111111111",
  name: "Flat",
  icon: null,
  iconColor: null,
  seatName: "Ben",
  participantCount: 4,
  positions: [{ currency: "CHF", minorUnits: "-4250" }],
};

const SKI: DeviceGroupView = {
  groupId: "22222222-2222-4222-8222-222222222222",
  name: "Ski trip",
  icon: null,
  iconColor: null,
  seatName: "Ben",
  participantCount: 5,
  positions: [
    { currency: "EUR", minorUnits: "11800" },
    { currency: "CHF", minorUnits: "-3600" },
  ],
};

const BIRTHDAY: DeviceGroupView = {
  groupId: "33333333-3333-4333-8333-333333333333",
  name: "Birthday dinner",
  icon: null,
  iconColor: null,
  seatName: "Ben M.",
  participantCount: 5,
  positions: [],
};

function renderList(groups = [FLAT, SKI, BIRTHDAY]) {
  removeGroupFromDeviceAction.mockReset();
  removeGroupFromDeviceAction.mockResolvedValue({ ok: true });
  restoreGroupToDeviceAction.mockReset();
  restoreGroupToDeviceAction.mockResolvedValue({ ok: true });
  toastUndoable.mockReset();
  toastError.mockReset();
  return renderWithIntl(<DeviceGroups groups={groups} registrationAllowed />, {
    area: "guestDevice",
  });
}

function card(name: string): HTMLElement {
  const item = screen
    .getAllByRole("listitem")
    .find((li) => within(li).queryByText(name));
  if (!item) throw new Error(`No card for ${name}`);
  return item;
}

describe("DeviceGroups", () => {
  it("gives each group a card with the seat, a line per currency, and Open", () => {
    renderList();

    expect(
      screen.getByRole("heading", { name: "Your groups on this device" }),
    ).toBeVisible();

    const ski = card("Ski trip");
    expect(within(ski).getByText(/You're Ben here/)).toBeVisible();
    expect(within(ski).getByText(/5 people/)).toBeVisible();
    // Never a total: one line per currency, each with its own word.
    expect(within(ski).getByText("you are owed")).toBeVisible();
    expect(within(ski).getByText("you owe")).toBeVisible();
    expect(within(ski).getByRole("link", { name: "Open" })).toHaveAttribute(
      "href",
      `/groups/${SKI.groupId}`,
    );

    expect(
      within(card("Birthday dinner")).getByText("Settled up"),
    ).toBeVisible();
  });

  it("takes a group off at once, asks nothing first, and offers Undo", async () => {
    const user = userEvent.setup();
    renderList();

    await user.click(
      within(card("Flat")).getAllByRole("button", {
        name: "Options for Flat",
      })[0]!,
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "Remove from this device" }),
    );

    await waitFor(() =>
      expect(removeGroupFromDeviceAction).toHaveBeenCalledWith(FLAT.groupId),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByText("Flat")).not.toBeInTheDocument();
    expect(toastUndoable).toHaveBeenCalledWith(
      "Flat removed from this device",
      expect.objectContaining({ label: "Undo" }),
    );

    const [, undo] = toastUndoable.mock.calls[0]!;
    await undo.onUndo();
    expect(restoreGroupToDeviceAction).toHaveBeenCalledWith(
      FLAT.groupId,
      "Flat",
    );
    expect(await screen.findByText("Flat")).toBeVisible();
  });

  it("puts the card back when the device refuses to let it go", async () => {
    const user = userEvent.setup();
    renderList();
    removeGroupFromDeviceAction.mockResolvedValue({
      ok: false,
      error: "Something went wrong.",
    });

    await user.click(
      within(card("Flat")).getAllByRole("button", {
        name: "Options for Flat",
      })[0]!,
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "Remove from this device" }),
    );

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Something went wrong."),
    );
    expect(screen.getByText("Flat")).toBeVisible();
    expect(toastUndoable).not.toHaveBeenCalled();
  });

  it("says how to come back once the last group is gone", async () => {
    const user = userEvent.setup();
    renderList([FLAT]);

    await user.click(
      within(card("Flat")).getAllByRole("button", {
        name: "Options for Flat",
      })[0]!,
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "Remove from this device" }),
    );

    expect(
      await screen.findByRole("heading", { name: "No groups on this device" }),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/sign-in",
    );
    expect(
      screen.getByRole("link", { name: "Create an account" }),
    ).toHaveAttribute("href", "/register");
  });
});
