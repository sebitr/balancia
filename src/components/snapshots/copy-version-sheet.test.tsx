import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CopyPreviewView } from "@/modules/snapshots/copy-request";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { CopyVersionSheet } from "./copy-version-sheet";

/**
 * Frame S3: making a copy of the group as it stood on an earlier day. The
 * restorer's own sheet, plus who will be asked to take their place.
 */

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, refresh: vi.fn(), replace: vi.fn() }),
}));

const {
  previewVersionCopyAction,
  copyVersionAction,
  previewDeletedVersionCopyAction,
  copyDeletedVersionAction,
} = vi.hoisted(() => ({
  previewVersionCopyAction: vi.fn(),
  copyVersionAction: vi.fn(),
  previewDeletedVersionCopyAction: vi.fn(),
  copyDeletedVersionAction: vi.fn(),
}));
vi.mock("@/modules/snapshots/actions", () => ({
  previewVersionCopyAction,
  copyVersionAction,
  previewDeletedVersionCopyAction,
  copyDeletedVersionAction,
}));

const PREVIEW: CopyPreviewView = {
  ok: true,
  groupName: "Ski trip",
  coversDay: "2026-03-03",
  entryCount: 14,
  peopleCount: 4,
  receipts: { total: 14, available: 12 },
  recurring: 1,
  recurringSkipped: 0,
  you: { id: "p-ada", displayName: "Ada" },
  places: [
    { id: "p-ada", displayName: "Ada" },
    { id: "p-ben", displayName: "Ben" },
    { id: "p-cleo", displayName: "Cleo" },
    { id: "p-dana", displayName: "Dana" },
  ],
  asked: [
    { id: "p-ben", displayName: "Ben" },
    { id: "p-cleo", displayName: "Cleo" },
  ],
};

function renderSheet() {
  const onOpenChange = vi.fn();
  const user = userEvent.setup();
  renderWithIntl(
    <CopyVersionSheet
      source={{ kind: "group", groupId: "g1" }}
      versionId="v1"
      groupName="Ski trip"
      coversDay="2026-03-03"
      entryCount={14}
      peopleCount={4}
      open
      onOpenChange={onOpenChange}
    />,
    { area: "group" },
  );
  return { user, onOpenChange };
}

const confirm = () => screen.getByRole("button", { name: "Make a copy" });

beforeEach(() => {
  vi.clearAllMocks();
});

describe("CopyVersionSheet", () => {
  it("says what comes back, finds the reader's place and names who is asked", async () => {
    previewVersionCopyAction.mockResolvedValue({ ok: true, data: PREVIEW });
    renderSheet();

    expect(
      await screen.findByRole("alertdialog", {
        name: /^Make a copy of Ski trip as on March 3, 2026$/,
      }),
    ).toBeInTheDocument();
    await waitFor(() => expect(confirm()).toBeEnabled());
    expect(
      screen.getByText("You come back as Ada, linked to your account."),
    ).toBeInTheDocument();
    // No question when the answer is known.
    expect(screen.queryByLabelText("Which one is you?")).toBeNull();
    expect(
      screen.getByText(/^Asked to take their places: Ben and Cleo\./),
    ).toBeInTheDocument();
    expect(screen.getByText(/^14 entries/)).toBeInTheDocument();
    expect(screen.getByText(/2 of 14 receipts/)).toBeInTheDocument();
  });

  it("makes the copy only when the answer is yes, and opens it", async () => {
    previewVersionCopyAction.mockResolvedValue({ ok: true, data: PREVIEW });
    copyVersionAction.mockResolvedValue({
      ok: true,
      data: { ok: true, groupId: "copy-1", asked: 2 },
    });
    const { user } = renderSheet();

    await waitFor(() => expect(confirm()).toBeEnabled());
    expect(copyVersionAction).not.toHaveBeenCalled();
    await user.click(confirm());

    expect(copyVersionAction).toHaveBeenCalledWith("g1", "v1", {
      you: "p-ada",
      name: expect.stringContaining("Ski trip"),
    });
    await waitFor(() => expect(push).toHaveBeenCalledWith("/groups/copy-1"));
  });

  it("asks which one is you when the version does not have the reader", async () => {
    previewVersionCopyAction.mockResolvedValue({
      ok: true,
      data: { ...PREVIEW, you: null },
    });
    renderSheet();

    const you = await screen.findByLabelText("Which one is you?");
    expect(you).toHaveValue("p-ada");
  });

  it("says a version that is no longer kept, and offers no copy", async () => {
    previewVersionCopyAction.mockResolvedValue({
      ok: true,
      data: { ok: false, code: "gone" },
    });
    renderSheet();

    expect(
      await screen.findByText("That version is no longer kept."),
    ).toBeInTheDocument();
    expect(confirm()).toBeDisabled();
  });
});

/**
 * Frame T2: the same sheet over a group the reader deleted. It restores as a
 * new group, asks nobody — who was in a group that no longer exists is not
 * known — and counts the receipts that went with it.
 */
describe("CopyVersionSheet over a deleted group", () => {
  const DELETED: CopyPreviewView = {
    ...PREVIEW,
    receipts: { total: 3, available: 0 },
    asked: [],
  };

  function renderDeleted() {
    const user = userEvent.setup();
    renderWithIntl(
      <CopyVersionSheet
        source={{ kind: "deleted", deletedGroupId: "d1" }}
        versionId="v1"
        groupName="Ski trip"
        coversDay="2026-03-03"
        entryCount={14}
        peopleCount={4}
        open
        onOpenChange={vi.fn()}
      />,
      { area: "deletedGroups" },
    );
    return user;
  }

  const restore = () =>
    screen.getByRole("button", { name: "Restore as a new group" });

  it("restores as a new group, says nobody is asked, and that the receipts are gone", async () => {
    previewDeletedVersionCopyAction.mockResolvedValue({
      ok: true,
      data: DELETED,
    });
    renderDeleted();

    expect(
      await screen.findByRole("alertdialog", {
        name: /^Restore Ski trip as on March 3, 2026$/,
      }),
    ).toBeInTheDocument();
    await waitFor(() => expect(restore()).toBeEnabled());
    expect(previewDeletedVersionCopyAction).toHaveBeenCalledWith("d1", "v1");
    expect(previewVersionCopyAction).not.toHaveBeenCalled();
    expect(
      screen.getByText(/^Nobody\. The group no longer exists/),
    ).toHaveTextContent("invite them from People");
    expect(screen.getByText(/3 of 3 receipts/)).toBeInTheDocument();
  });

  it("makes the new group through the deleted group's action, and opens it", async () => {
    previewDeletedVersionCopyAction.mockResolvedValue({
      ok: true,
      data: DELETED,
    });
    copyDeletedVersionAction.mockResolvedValue({
      ok: true,
      data: { ok: true, groupId: "copy-2", asked: 0 },
    });
    const user = renderDeleted();

    await waitFor(() => expect(restore()).toBeEnabled());
    await user.click(restore());
    expect(copyDeletedVersionAction).toHaveBeenCalledWith("d1", "v1", {
      you: "p-ada",
      name: expect.stringContaining("Ski trip"),
    });
    expect(copyVersionAction).not.toHaveBeenCalled();
    await waitFor(() => expect(push).toHaveBeenCalledWith("/groups/copy-2"));
  });
});
