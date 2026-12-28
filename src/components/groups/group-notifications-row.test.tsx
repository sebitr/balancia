import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { GroupNotificationsRow } from "./group-notifications-row";

/** The mute switch, from inside the group: on means it can still speak. */

const { setGroupMutedAction, toastSuccess, toastError } = vi.hoisted(() => ({
  setGroupMutedAction: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/modules/notifications/actions", () => ({ setGroupMutedAction }));
vi.mock("sonner", () => ({
  toast: { success: toastSuccess, error: toastError },
}));

beforeEach(() => {
  vi.clearAllMocks();
  setGroupMutedAction.mockResolvedValue({ ok: true });
});

const theSwitch = () => screen.getByRole("switch", { name: "Notifications" });

describe("GroupNotificationsRow", () => {
  it("mutes the group in silence", async () => {
    const user = userEvent.setup();
    renderWithIntl(<GroupNotificationsRow groupId="g1" muted={false} />);
    expect(theSwitch()).toBeChecked();

    await user.click(theSwitch());

    expect(setGroupMutedAction).toHaveBeenCalledWith("g1", true);
    expect(theSwitch()).not.toBeChecked();
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("is turned from its label as well", async () => {
    const user = userEvent.setup();
    renderWithIntl(<GroupNotificationsRow groupId="g1" muted />);

    await user.click(screen.getByText("Notifications"));

    expect(setGroupMutedAction).toHaveBeenCalledOnce();
    expect(setGroupMutedAction).toHaveBeenCalledWith("g1", false);
  });

  it("goes back, and says why, when it is refused", async () => {
    setGroupMutedAction.mockResolvedValue({ ok: false, error: "No." });
    const user = userEvent.setup();
    renderWithIntl(<GroupNotificationsRow groupId="g1" muted={false} />);

    await user.click(theSwitch());

    await waitFor(() => expect(toastError).toHaveBeenCalledWith("No."));
    expect(theSwitch()).toBeChecked();
  });
});
