import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { MergeForm, type MergeFormWords, type MergeMode } from "./merge-form";
import { NameChoice } from "./name-choice";

/**
 * What a press on a merge's preview does (F2–F5 of board F): which action it
 * calls, what is said after, and where Undo is offered — to whoever pressed
 * the press that finished it, who is always one of the two who agreed.
 */

const push = vi.fn();
const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: (href: string) => push(href),
    refresh: () => refresh(),
  }),
}));

type Result = { ok: boolean; error?: string; data?: unknown };
const actions = vi.hoisted(() => ({
  startMergeFromDeviceAction: vi.fn<(...args: unknown[]) => Promise<Result>>(),
  startMergeAsOwnerAction: vi.fn<(...args: unknown[]) => Promise<Result>>(),
  confirmMergeAction: vi.fn<(...args: unknown[]) => Promise<Result>>(),
  acceptMergeAction: vi.fn<(...args: unknown[]) => Promise<Result>>(),
  declineMergeAction: vi.fn<(...args: unknown[]) => Promise<Result>>(),
  undoDeclineMergeAction: vi.fn<(...args: unknown[]) => Promise<Result>>(),
  undoMergeAction: vi.fn<(...args: unknown[]) => Promise<Result>>(),
}));
vi.mock("@/modules/merge/actions", () => actions);

const { success, error, toastUndoable } = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  toastUndoable: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success, error } }));
vi.mock("@/components/ui/sonner", () => ({ toastUndoable }));

const GROUP = "11111111-1111-4111-8111-111111111111";
const MERGE = "22222222-2222-4222-8222-222222222222";

const WORDS: MergeFormWords = {
  primary: "Merge them",
  secondary: "Cancel",
  done: "Benji merged into Ben",
  asked: "Nothing moves until Ada, who owns Flat, confirms.",
  keptBoth: "Benji and Ben stay two places",
  undo: "Undo",
  failed: "That merge could not be done.",
};

function draw(
  mode: MergeMode,
  words: Partial<MergeFormWords> = {},
  secondaryHref?: string,
) {
  const user = userEvent.setup();
  renderWithIntl(
    <MergeForm
      mode={mode}
      words={{ ...WORDS, ...words }}
      secondaryHref={secondaryHref}
    >
      <NameChoice
        kept="Ben"
        merged="Benji"
        legend="Name that stays"
        keptCaption="Name of the place you keep"
      />
    </MergeForm>,
  );
  return user;
}

beforeEach(() => {
  vi.clearAllMocks();
  actions.undoMergeAction.mockResolvedValue({ ok: true });
  actions.undoDeclineMergeAction.mockResolvedValue({ ok: true });
});

describe("This is also me (F2 → F4)", () => {
  it("finishes a clean merge on one press, with the name chosen, and offers Undo on the toast", async () => {
    actions.startMergeFromDeviceAction.mockResolvedValue({
      ok: true,
      data: { status: "done", mergeId: MERGE },
    });
    const user = draw({ kind: "device", groupId: GROUP }, {}, "/bring-groups");

    // Choosing a name is the radio moving, and nothing more.
    await user.click(screen.getByRole("radio", { name: "Benji" }));
    expect(success).not.toHaveBeenCalled();
    expect(toastUndoable).not.toHaveBeenCalled();
    expect(actions.startMergeFromDeviceAction).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Merge them" }));
    // The browser names the group and the name, never the guest place.
    expect(actions.startMergeFromDeviceAction).toHaveBeenCalledWith(
      GROUP,
      "Benji",
    );
    expect(toastUndoable).toHaveBeenCalledWith(
      "Benji merged into Ben",
      expect.objectContaining({ label: "Undo" }),
    );
    expect(push).toHaveBeenCalledWith(`/groups/${GROUP}/members`);

    await toastUndoable.mock.calls[0]![1].onUndo();
    expect(actions.undoMergeAction).toHaveBeenCalledWith(GROUP, MERGE);
  });

  it("only asks when an owner has to confirm, and offers no Undo for what has not happened", async () => {
    actions.startMergeFromDeviceAction.mockResolvedValue({
      ok: true,
      data: { status: "awaiting_owner", mergeId: MERGE },
    });
    const user = draw(
      { kind: "device", groupId: GROUP },
      { primary: "Ask Ada to confirm" },
      "/bring-groups",
    );
    await user.click(
      screen.getByRole("button", { name: "Ask Ada to confirm" }),
    );
    expect(success).toHaveBeenCalledWith(
      "Nothing moves until Ada, who owns Flat, confirms.",
    );
    expect(toastUndoable).not.toHaveBeenCalled();
  });

  it("goes back without asking anything on Cancel", () => {
    draw({ kind: "device", groupId: GROUP }, {}, "/bring-groups");
    expect(screen.getByRole("link", { name: "Cancel" })).toHaveAttribute(
      "href",
      "/bring-groups",
    );
  });

  it("says a refusal in the server's words and stays", async () => {
    actions.startMergeFromDeviceAction.mockResolvedValue({
      ok: false,
      error:
        "You can merge a place into yours only on a device that holds its link.",
    });
    const user = draw({ kind: "device", groupId: GROUP }, {}, "/bring-groups");
    await user.click(screen.getByRole("button", { name: "Merge them" }));
    expect(error).toHaveBeenCalledWith(
      "You can merge a place into yours only on a device that holds its link.",
    );
    expect(push).not.toHaveBeenCalled();
    expect(toastUndoable).not.toHaveBeenCalled();
  });
});

describe("the request cards (F3)", () => {
  it("lets an owner confirm, and offers the owner Undo", async () => {
    actions.confirmMergeAction.mockResolvedValue({
      ok: true,
      data: { status: "done", mergeId: MERGE },
    });
    const user = draw(
      { kind: "confirm", groupId: GROUP, mergeId: MERGE },
      { secondary: "Keep both" },
    );
    await user.click(screen.getByRole("button", { name: "Merge them" }));
    expect(actions.confirmMergeAction).toHaveBeenCalledWith(GROUP, MERGE);
    expect(toastUndoable).toHaveBeenCalledWith(
      "Benji merged into Ben",
      expect.objectContaining({ label: "Undo" }),
    );
  });

  it("lets the account holder accept with the name chosen", async () => {
    actions.acceptMergeAction.mockResolvedValue({
      ok: true,
      data: { status: "done", mergeId: MERGE },
    });
    const user = draw(
      { kind: "accept", groupId: GROUP, mergeId: MERGE },
      { primary: "Accept", secondary: "Keep both" },
    );
    await user.click(screen.getByRole("button", { name: "Accept" }));
    expect(actions.acceptMergeAction).toHaveBeenCalledWith(GROUP, MERGE, "Ben");
  });

  it("keeps both: nothing is merged, the card goes, and its toast carries Undo", async () => {
    actions.declineMergeAction.mockResolvedValue({ ok: true });
    const user = draw(
      { kind: "accept", groupId: GROUP, mergeId: MERGE },
      { primary: "Accept", secondary: "Keep both" },
    );
    await user.click(screen.getByRole("button", { name: "Keep both" }));
    expect(actions.declineMergeAction).toHaveBeenCalledWith(GROUP, MERGE);
    expect(actions.acceptMergeAction).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalled();
    expect(toastUndoable).toHaveBeenCalledWith(
      "Benji and Ben stay two places",
      expect.objectContaining({ label: "Undo" }),
    );
    await toastUndoable.mock.calls[0]![1].onUndo();
    expect(actions.undoDeclineMergeAction).toHaveBeenCalledWith(MERGE);
  });
});

describe("Undo refused (F5)", () => {
  it("says which expense stops it, in the server's words", async () => {
    actions.confirmMergeAction.mockResolvedValue({
      ok: true,
      data: { status: "done", mergeId: MERGE },
    });
    actions.undoMergeAction.mockResolvedValue({
      ok: false,
      error:
        "Dinner was changed on 3 March 2027, so this can't be put back as it was",
    });
    const user = draw(
      { kind: "confirm", groupId: GROUP, mergeId: MERGE },
      { secondary: "Keep both" },
    );
    await user.click(screen.getByRole("button", { name: "Merge them" }));
    await toastUndoable.mock.calls[0]![1].onUndo();
    expect(error).toHaveBeenCalledWith(
      "Dinner was changed on 3 March 2027, so this can't be put back as it was",
    );
  });
});
