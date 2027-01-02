import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import en from "../../../messages/en.json";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { OfflineGroups } from "./offline-groups";

/** The offline screen: what can still be added to, changed and dropped. */

const { listSnapshots, listCopies } = vi.hoisted(() => ({
  listSnapshots: vi.fn(),
  listCopies: vi.fn(),
}));
vi.mock("@/lib/offline/snapshot", () => ({ listSnapshots }));
vi.mock("@/lib/offline/entry-copies", () => ({ listCopies }));
vi.mock("./offline-forms", () => ({
  OfflineAddForm: () => <p>Adding</p>,
  OfflineEditForm: ({ expenseId }: { expenseId: string }) => (
    <p>Editing {expenseId}</p>
  ),
}));
vi.mock("./pending-strip", () => ({ PendingStrip: () => null }));

const snapshot = {
  groupId: "g1",
  groupName: "Lisbon",
  members: [],
  selfId: "seb",
  userId: "u1",
};

beforeEach(() => {
  listSnapshots.mockResolvedValue([snapshot]);
  listCopies.mockResolvedValue([
    {
      expenseId: "e1",
      groupId: "g1",
      groupName: "Lisbon",
      userId: "u1",
      selfId: "seb",
      entry: {
        description: "Boat tour",
        amountText: "90.00",
        currency: "EUR",
      },
    },
  ]);
});

describe("the offline screen", () => {
  it("offers the expenses opened on this device to change", async () => {
    const user = userEvent.setup();
    renderWithIntl(<OfflineGroups messages={en.offline} />);

    await user.click(await screen.findByRole("button", { name: /Boat tour/ }));

    expect(screen.getByText("Editing e1")).toBeInTheDocument();
  });

  it("still opens the group's add form", async () => {
    const user = userEvent.setup();
    renderWithIntl(<OfflineGroups messages={en.offline} />);

    await user.click(await screen.findByRole("button", { name: "Lisbon" }));

    expect(screen.getByText("Adding")).toBeInTheDocument();
  });
});
