import { describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { EditEntryLink } from "./edit-entry-link";

const edit = vi.hoisted(() => vi.fn());
vi.mock("./offline-entry", () => ({
  useOfflineEntry: () => ({ open: vi.fn(), edit }),
}));

function setOnline(online: boolean): void {
  Object.defineProperty(window.navigator, "onLine", {
    configurable: true,
    get: () => online,
  });
}

/** Whether the press was left for the link to follow. */
async function press(): Promise<boolean> {
  let followed = false;
  const user = userEvent.setup();
  renderWithIntl(
    <div
      onClick={(event) => {
        followed = !event.defaultPrevented;
        event.preventDefault();
      }}
    >
      <EditEntryLink href="/groups/g1/expenses/e1/edit" expenseId="e1">
        Edit
      </EditEntryLink>
    </div>,
  );
  await user.click(screen.getByRole("link", { name: "Edit" }));
  return followed;
}

describe("Edit on an entry", () => {
  it("opens the copy on the device when there is no network", async () => {
    setOnline(false);
    edit.mockClear();

    expect(await press()).toBe(false);
    expect(edit).toHaveBeenCalledWith("e1");
  });

  it("is an ordinary link with one", async () => {
    setOnline(true);
    edit.mockClear();

    await press();

    expect(edit).not.toHaveBeenCalled();
  });
});
