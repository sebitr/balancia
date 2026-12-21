import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { RemoveReceiptButton } from "./remove-receipt-button";

/**
 * The bin beside a file: it asks, names the file, says there is no way back,
 * and leaves a plain confirmation rather than an Undo it could not honour.
 */

const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => refresh() }),
}));

const { removeReceiptAction } = vi.hoisted(() => ({
  removeReceiptAction: vi.fn(
    async (): Promise<{ ok: boolean; error?: string }> => ({ ok: true }),
  ),
}));
vi.mock("@/modules/attachments/actions", () => ({ removeReceiptAction }));

const success = vi.fn();
const error = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (...args: unknown[]) => success(...args),
    error: (...args: unknown[]) => error(...args),
  },
}));

function render() {
  return renderWithIntl(
    <RemoveReceiptButton
      groupId="g1"
      expenseId="e1"
      attachmentId="a1"
      name="dinner.jpg"
    />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  removeReceiptAction.mockResolvedValue({ ok: true });
});

describe("removing a file from an entry", () => {
  it("names the file and does nothing until the dialog confirms", async () => {
    const user = userEvent.setup();
    render();

    await user.click(screen.getByRole("button", { name: "Remove dinner.jpg" }));
    const dialog = screen.getByRole("alertdialog");
    expect(
      within(dialog).getByText(/“dinner.jpg” will be taken off/),
    ).toBeVisible();
    // Said in the dialog, because there is nothing after it to say it.
    expect(within(dialog).getByText(/cannot be undone/)).toBeVisible();
    expect(removeReceiptAction).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole("button", { name: "Keep it" }));
    expect(removeReceiptAction).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("removes it under this entry, refreshes, and confirms without an Undo", async () => {
    const user = userEvent.setup();
    render();

    await user.click(screen.getByRole("button", { name: "Remove dinner.jpg" }));
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Remove",
      }),
    );

    expect(removeReceiptAction).toHaveBeenCalledWith("g1", "e1", "a1");
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(success).toHaveBeenCalledTimes(1);
    expect(success).toHaveBeenCalledWith("File removed");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("keeps the dialog open and says why when the server refuses", async () => {
    removeReceiptAction.mockResolvedValue({
      ok: false,
      error: "You cannot edit this entry.",
    });
    const user = userEvent.setup();
    render();

    await user.click(screen.getByRole("button", { name: "Remove dinner.jpg" }));
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Remove",
      }),
    );

    expect(error).toHaveBeenCalledWith("You cannot edit this entry.");
    expect(success).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog")).toBeVisible();
  });
});
