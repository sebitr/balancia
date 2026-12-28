import { describe, expect, it, vi } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { GroupDetailsRows } from "./group-details-rows";

/**
 * Editing a group's identity, which is saved as it is edited.
 *
 * There is no Save button and nothing to press: the panel's name, icon and
 * description go together when it closes, and a timezone goes as it is chosen.
 * So these check *when* a write happens, that every write carries what the
 * other row changed, and that the Undo on the confirmation puts back
 * everything the run of edits changed.
 */

const { updateGroupAction, toastUndoable } = vi.hoisted(() => ({
  updateGroupAction: vi.fn(),
  toastUndoable: vi.fn(),
}));

vi.mock("@/modules/groups/actions", () => ({ updateGroupAction }));
// The toast itself is pinned in `sonner.test.tsx`; what matters here is what
// the rows hand it, so this stands in for the real one.
vi.mock("@/components/ui/sonner", () => ({ toastUndoable, UNDO_WINDOW: 8000 }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

function renderForm() {
  updateGroupAction.mockReset();
  updateGroupAction.mockResolvedValue({ ok: true });
  toastUndoable.mockReset();
  const view = renderWithIntl(
    <GroupDetailsRows
      groupId="g1"
      name="Lisbon trip"
      description="Four days"
      icon="plane"
      color="coral"
      timezone="Europe/Zurich"
    />,
  );
  return { ...view, user: userEvent.setup() };
}

/** What one write posted, as plain entries. */
function posted(call = 0) {
  const formData = updateGroupAction.mock.calls[call]?.[1] as FormData;
  return (key: string) => formData.get(key);
}

/** The way back the newest confirmation offered. */
function offeredUndo(): () => void {
  const newest = toastUndoable.mock.calls.at(-1);
  if (!newest) throw new Error("nothing was confirmed");
  return newest[1].onUndo;
}

const nameField = () => screen.getByRole("textbox", { name: "Group name" });
const openPanel = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole("button", { name: /Name, icon/ }));
const closePanel = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole("button", { name: "Done" }));

async function chooseAuckland(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: /Timezone/ }));
  await user.type(screen.getByLabelText("Search timezones"), "Auckland");
  await user.keyboard("{Enter}");
}

describe("GroupDetailsRows", () => {
  it("shows the group and its timezone, and explains neither", () => {
    renderForm();

    expect(screen.getByRole("button", { name: /Lisbon trip/ })).toBeVisible();
    expect(screen.getByRole("button", { name: /Timezone/ })).toHaveTextContent(
      /Zurich/,
    );
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByText(/what counts as today/)).toBeNull();
    expect(screen.queryByRole("button", { name: /save/i })).toBeNull();
  });

  it("holds what the panel changes until it closes, then writes it once", async () => {
    const { user } = renderForm();

    await openPanel(user);
    await user.type(nameField(), "!");
    await user.type(
      screen.getByRole("textbox", { name: /Description/ }),
      " in May",
    );
    await user.click(screen.getByRole("radio", { name: "Tent" }));
    await user.click(screen.getByRole("radio", { name: "Blue" }));

    // One decision, and the panel is still open.
    expect(updateGroupAction).not.toHaveBeenCalled();

    await closePanel(user);

    expect(updateGroupAction).toHaveBeenCalledOnce();
    const field = posted();
    expect(field("name")).toBe("Lisbon trip!");
    expect(field("description")).toBe("Four days in May");
    expect(field("icon")).toBe("tent");
    expect(field("iconColor")).toBe("blue");
    expect(field("timezone")).toBe("Europe/Zurich");
    expect(screen.getByRole("button", { name: /Lisbon trip!/ })).toBeVisible();
  });

  it("writes nothing for a panel opened and closed", async () => {
    const { user } = renderForm();

    await openPanel(user);
    await closePanel(user);

    expect(updateGroupAction).not.toHaveBeenCalled();
  });

  it("writes a timezone as it is chosen, and says what it decides", async () => {
    const { user } = renderForm();

    await user.click(screen.getByRole("button", { name: /Timezone/ }));
    expect(
      screen.getByText(
        "Decides what counts as today for new entries, when recurring expenses are added, and the times shown in Activity.",
      ),
    ).toBeInTheDocument();
    await user.type(screen.getByLabelText("Search timezones"), "Auckland");
    await user.keyboard("{Enter}");

    expect(updateGroupAction).toHaveBeenCalledOnce();
    expect(posted()("timezone")).toBe("Pacific/Auckland");
  });

  it("does not lose the description to a timezone changed after it", async () => {
    const { user } = renderForm();

    await openPanel(user);
    await user.type(
      screen.getByRole("textbox", { name: /Description/ }),
      " in May",
    );
    await closePanel(user);
    await chooseAuckland(user);

    await waitFor(() => expect(updateGroupAction).toHaveBeenCalledTimes(2));
    expect(posted(1)("description")).toBe("Four days in May");
    expect(posted(1)("timezone")).toBe("Pacific/Auckland");
  });

  it("offers a way back to what the run of edits began with", async () => {
    const { user } = renderForm();

    await openPanel(user);
    await user.type(nameField(), "!");
    await user.click(screen.getByRole("radio", { name: "Tent" }));
    await closePanel(user);
    await chooseAuckland(user);

    await waitFor(() => expect(toastUndoable).toHaveBeenCalledTimes(2));
    // One toast, replaced, rather than a column of them.
    expect(toastUndoable.mock.calls.map((call) => call[2]?.id)).toEqual([
      "group-settings-g1",
      "group-settings-g1",
    ]);

    await act(async () => offeredUndo()());
    await waitFor(() => expect(updateGroupAction).toHaveBeenCalledTimes(3));

    // Both edits, not just the last one.
    const field = posted(2);
    expect(field("name")).toBe("Lisbon trip");
    expect(field("icon")).toBe("plane");
    expect(field("timezone")).toBe("Europe/Zurich");
    expect(screen.getByText("Lisbon trip")).toBeInTheDocument();

    // Undoing is not itself something to undo, so it says nothing.
    expect(toastUndoable).toHaveBeenCalledTimes(2);
  });

  it("says a name is missing, and puts the stored one back on closing", async () => {
    const { user } = renderForm();

    await openPanel(user);
    await user.click(screen.getByRole("radio", { name: "Tent" }));
    await user.clear(nameField());
    expect(screen.getByText("The group needs a name.")).toBeInTheDocument();
    expect(nameField()).toBeInvalid();

    await closePanel(user);

    // The rest of what was changed is kept.
    expect(updateGroupAction).toHaveBeenCalledOnce();
    expect(posted()("name")).toBe("Lisbon trip");
    expect(posted()("icon")).toBe("tent");
    expect(screen.getByRole("button", { name: /Lisbon trip/ })).toBeVisible();
  });

  it.each([
    ["refused", () => Promise.resolve({ ok: false, error: "No." })],
    ["out of reach", () => Promise.reject(new Error("offline"))],
  ])("goes back to what is stored when the write is %s", async (_, answer) => {
    const { user } = renderForm();
    updateGroupAction.mockImplementationOnce(answer);

    await openPanel(user);
    await user.type(nameField(), "!");
    await closePanel(user);

    await waitFor(() =>
      expect(screen.queryByText("Lisbon trip!")).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: /Lisbon trip/ })).toBeVisible();
    expect(toastUndoable).not.toHaveBeenCalled();
  });

  it("does not send a name half typed because a slow timezone landed", async () => {
    const { user } = renderForm();
    let land = undefined as unknown as (answer: { ok: boolean }) => void;
    updateGroupAction.mockImplementationOnce(
      () => new Promise((resolve) => (land = resolve)),
    );

    await chooseAuckland(user);
    await openPanel(user);
    await user.type(nameField(), " to Por");
    await act(async () => land({ ok: true }));

    expect(updateGroupAction).toHaveBeenCalledOnce();

    await user.type(nameField(), "to");
    await closePanel(user);

    await waitFor(() => expect(updateGroupAction).toHaveBeenCalledTimes(2));
    expect(posted(1)("name")).toBe("Lisbon trip to Porto");
    expect(posted(1)("timezone")).toBe("Pacific/Auckland");
  });
});
