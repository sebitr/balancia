import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { LiveSharingSwitch } from "./live-sharing-switch";

const { save, toastSuccess, toastError } = vi.hoisted(() => ({
  save: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock("@/modules/profile/actions", () => ({
  setSharesLiveEntriesAction: save,
}));
vi.mock("sonner", () => ({
  toast: { success: toastSuccess, error: toastError },
}));

const control = () =>
  screen.getByRole("switch", { name: "Show my groups what I am adding" });

beforeEach(() => vi.clearAllMocks());

describe("LiveSharingSwitch", () => {
  it("is written as it moves, and says nothing", async () => {
    save.mockResolvedValue({ ok: true });
    renderWithIntl(<LiveSharingSwitch initialOn />);
    await userEvent.click(control());
    await waitFor(() => expect(save).toHaveBeenCalledWith(false));
    expect(control()).not.toBeChecked();
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("goes back when it was refused, and says why", async () => {
    save.mockResolvedValue({ ok: false, error: "No." });
    renderWithIntl(<LiveSharingSwitch initialOn />);
    await userEvent.click(control());
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("No."));
    expect(control()).toBeChecked();
  });
});
