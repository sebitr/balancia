import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { DeviceActorProvider } from "@/components/offline/device-actor";
import type { CommentView } from "@/modules/comments/types";
import { Comments } from "./comments";

/**
 * The comments under an entry, as somebody reads and writes them. What the
 * server allows is `tests/integration/comments.test.ts`.
 */

const { actions, toastError, toastUndoable } = vi.hoisted(() => ({
  actions: {
    addCommentAction: vi.fn(),
    editCommentAction: vi.fn(),
    deleteCommentAction: vi.fn(),
    restoreCommentAction: vi.fn(),
    reactAction: vi.fn(),
    markCommentsSeenAction: vi.fn(),
  },
  toastError: vi.fn(),
  toastUndoable: vi.fn(),
}));
vi.mock("@/modules/comments/actions", () => actions);
vi.mock("sonner", async (original) => ({
  ...(await original<typeof import("sonner")>()),
  toast: { error: toastError, success: vi.fn() },
}));
vi.mock("@/components/ui/sonner", () => ({ toastUndoable }));

const uuid = (digit: number) =>
  `${String(digit).repeat(8)}-0000-4000-8000-000000000000`;
const ada = { id: uuid(1), name: "Ada" };
const grace = { id: uuid(2), name: "Grace" };
const NOW = "2026-12-26T12:00:00.000Z";

const comment = (over: Partial<CommentView> = {}): CommentView => ({
  id: uuid(5),
  body: "Both nights?",
  author: grace,
  mine: false,
  canDelete: false,
  createdAt: "2026-12-25T18:42:00.000Z",
  edited: false,
  replyTo: null,
  mentions: [],
  reactions: [],
  ...over,
});
const own = (over: Partial<CommentView> = {}) =>
  comment({ id: uuid(6), author: ada, mine: true, canDelete: true, ...over });

const fetched = vi.fn<typeof fetch>();
let expenseId = 0;

function show(
  comments: CommentView[],
  props: Partial<React.ComponentProps<typeof Comments>> = {},
) {
  // Another entry each time: what was typed and not sent outlives the screen.
  expenseId += 1;
  return renderWithIntl(
    <Comments
      groupId="g1"
      expenseId={`e${expenseId}`}
      timeZone="UTC"
      now={NOW}
      initial={comments}
      people={[grace, { id: uuid(3), name: "Blaise" }]}
      writable
      {...props}
    />,
    { area: "group" },
  );
}

const field = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Write a comment" });
const answer = (data: CommentView[]) => ({ ok: true as const, data });
const choose = async (options: RegExp, item: string) => {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: options }));
  await user.click(await screen.findByRole("menuitem", { name: item }));
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetched);
  fetched.mockRejectedValue(new TypeError("offline"));
  actions.markCommentsSeenAction.mockResolvedValue({ ok: true });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("reading", () => {
  it("says who said what, when, under the day it was said", () => {
    show([
      comment(),
      own({ body: "Yes", createdAt: "2026-12-26T09:05:00.000Z", edited: true }),
    ]);
    const lines = screen.getAllByRole("listitem");
    expect(lines.map((line) => line.textContent)).toEqual([
      "Yesterday",
      expect.stringMatching(/Grace.*6:42 PM.*Both nights\?/),
      "Today",
      expect.stringMatching(/You.*9:05 AM.*edited.*Yes/),
    ]);
  });

  it("invites the first one", () => {
    show([]);
    expect(screen.getByText(/Nothing said yet/)).toBeInTheDocument();
  });

  it("names a mention by its name now", () => {
    show([
      comment({
        body: `Hi <@${ada.id}> and <@${uuid(9)}>`,
        mentions: [{ ...ada, me: true }],
      }),
    ]);
    expect(screen.getByText("@Ada")).toBeInTheDocument();
    expect(screen.getByText("@Someone")).toBeInTheDocument();
  });

  it("repeats what a reply answers, or says that it is gone", () => {
    show([
      comment(),
      own({ body: "Yes", replyTo: { id: uuid(5) } }),
      own({ id: uuid(7), body: "Hm", replyTo: { id: null } }),
    ]);
    const quote = screen.getByRole("button", {
      name: "Show the comment by Grace",
    });
    expect(quote).toHaveTextContent("Both nights?");
    fireEvent.click(quote);
    expect(document.activeElement).toHaveTextContent("Both nights?");
    expect(screen.getByText("This comment was deleted")).toBeInTheDocument();
  });

  it("offers nothing to write with in an archived group", () => {
    show([own()], { writable: false });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(/This group is archived/)).toBeInTheDocument();
  });
});

describe("writing", () => {
  it("sends what was typed and empties the field", async () => {
    show([]);
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    actions.addCommentAction.mockResolvedValue(answer([own({ body: "Hi" })]));
    await userEvent.type(field(), "Hi");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(actions.addCommentAction).toHaveBeenCalledWith(
      expect.objectContaining({ groupId: "g1", body: "Hi" }),
    );
    expect(await screen.findByText("Hi", { selector: "li *" })).toBeVisible();
    expect(field()).toHaveValue("");
    // The words are on screen: nothing needs to be said about them.
    expect(toastError).not.toHaveBeenCalled();
  });

  it("keeps the text and its id when the send fails", async () => {
    show([]);
    actions.addCommentAction.mockRejectedValueOnce(new TypeError("offline"));
    await userEvent.type(field(), "Hi");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
    expect(field()).toHaveValue("Hi");

    actions.addCommentAction.mockResolvedValue({ ok: false, error: "No." });
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(toastError).toHaveBeenLastCalledWith("No."));
    const [first, second] = actions.addCommentAction.mock.calls;
    expect(second![0].id).toBe(first![0].id);

    await userEvent.type(field(), "!");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() =>
      expect(actions.addCommentAction).toHaveBeenCalledTimes(3),
    );
    expect(actions.addCommentAction.mock.calls[2]![0].id).not.toBe(
      first![0].id,
    );
  });

  it("offers people from an @ on, by keyboard", async () => {
    show([]);
    await userEvent.type(field(), "Hi @");
    const list = screen.getByRole("listbox", { name: "People to mention" });
    expect(within(list).getAllByRole("option")).toHaveLength(2);
    await userEvent.type(field(), "bl");
    expect(within(list).getAllByRole("option")).toHaveLength(1);
    await userEvent.keyboard("{Enter}");
    expect(field()).toHaveValue("Hi @Blaise ");
    expect(screen.queryByRole("listbox")).toBeNull();

    actions.addCommentAction.mockResolvedValue(answer([]));
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(actions.addCommentAction.mock.calls[0]![0].body).toBe(
      `Hi <@${uuid(3)}>`,
    );
  });

  it("says when nobody has that name, and closes on Escape", async () => {
    show([]);
    await userEvent.type(field(), "@xy");
    expect(screen.getByText("Nobody here by the name xy")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByText("Nobody here by the name xy")).toBeNull();
    expect(field()).toHaveValue("@xy");
  });

  it("keeps what was not sent for when the reader is back", async () => {
    const { unmount } = show([], { expenseId: "same" });
    await userEvent.type(field(), "Half a sen");
    unmount();
    show([], { expenseId: "same" });
    expect(field()).toHaveValue("Half a sen");
  });

  it("does not hand it to whoever signs in next in the same tab", async () => {
    const as = (userId: string) => (
      <DeviceActorProvider
        userId={userId}
        groupId="g1"
        participantId={`${userId}-seat`}
      >
        <Comments
          groupId="g1"
          expenseId="shared"
          timeZone="UTC"
          now={NOW}
          initial={[]}
          people={[]}
          writable
        />
      </DeviceActorProvider>
    );
    const first = renderWithIntl(as("ada"), { area: "group" });
    await userEvent.type(field(), "Not for Grace");
    first.unmount();

    const second = renderWithIntl(as("grace"), { area: "group" });
    expect(field()).toHaveValue("");
    second.unmount();

    renderWithIntl(as("ada"), { area: "group" });
    expect(field()).toHaveValue("Not for Grace");
  });
});

describe("a comment's menu", () => {
  it("replies", async () => {
    show([comment()]);
    await choose(/comment by Grace/, "Reply");
    expect(screen.getByText("Replying to Grace")).toBeVisible();
    await waitFor(() => expect(field()).toHaveFocus());
    actions.addCommentAction.mockResolvedValue(answer([]));
    await userEvent.type(field(), "Yes");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(actions.addCommentAction.mock.calls[0]![0].replyToId).toBe(uuid(5));
    await waitFor(() =>
      expect(screen.queryByText("Replying to Grace")).toBeNull(),
    );
  });

  it("gives up a reply on Escape", async () => {
    show([comment()]);
    await choose(/comment by Grace/, "Reply");
    await waitFor(() => expect(field()).toHaveFocus());
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByText("Replying to Grace")).toBeNull();
  });

  it("offers Edit and Delete only where they are allowed", async () => {
    show([comment()]);
    await userEvent.click(
      screen.getByRole("button", { name: /comment by Grace/ }),
    );
    expect(
      (await screen.findAllByRole("menuitem")).map((item) => item.textContent),
    ).toEqual(["Reply"]);
  });

  it("edits in place", async () => {
    show([
      own({ body: `Hi <@${grace.id}>`, mentions: [{ ...grace, me: false }] }),
    ]);
    await choose(/your comment/, "Edit");
    const edit = await screen.findByRole("textbox", {
      name: "Edit your comment",
    });
    expect(edit).toHaveValue("Hi @Grace");
    await waitFor(() => expect(edit).toHaveFocus());
    await userEvent.type(edit, "!");
    actions.editCommentAction.mockResolvedValue(
      answer([own({ body: "Changed" })]),
    );
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(actions.editCommentAction).toHaveBeenCalledWith(
      expect.objectContaining({ body: `Hi <@${grace.id}>!` }),
    );
    expect(await screen.findByText("Changed")).toBeVisible();
  });

  it("deletes, with a way back", async () => {
    show([own({ body: "Oops" })]);
    actions.deleteCommentAction.mockResolvedValue(answer([]));
    await choose(/your comment/, "Delete");
    await waitFor(() => expect(screen.queryByText("Oops")).toBeNull());
    expect(toastUndoable).toHaveBeenCalledWith(
      "Comment deleted",
      expect.objectContaining({ label: "Undo" }),
    );
    actions.restoreCommentAction.mockResolvedValue(
      answer([own({ body: "Oops" })]),
    );
    await act(() => toastUndoable.mock.lastCall![1].onUndo());
    expect(screen.getByText("Oops")).toBeVisible();
  });

  it("reacts, and takes it off from the chip", async () => {
    show([comment()]);
    const on = comment({
      reactions: [{ emoji: "👍", mine: true, names: ["Ada", "Blaise"] }],
    });
    actions.reactAction.mockResolvedValue(answer([on]));
    await userEvent.click(
      screen.getByRole("button", { name: /comment by Grace/ }),
    );
    await userEvent.click(
      await screen.findByRole("menuitemcheckbox", { name: "React with 👍" }),
    );
    expect(actions.reactAction).toHaveBeenLastCalledWith(
      expect.objectContaining({ emoji: "👍", on: true }),
    );
    const chip = await screen.findByRole("button", { name: "👍 Ada, Blaise" });
    expect(chip).toHaveAttribute("aria-pressed", "true");
    expect(chip).toHaveTextContent("2");
    await userEvent.click(chip);
    expect(actions.reactAction).toHaveBeenLastCalledWith(
      expect.objectContaining({ emoji: "👍", on: false }),
    );
    expect(toastError).not.toHaveBeenCalled();
  });
});

describe("what others write meanwhile", () => {
  const reply = (comments: CommentView[]) =>
    new Response(JSON.stringify({ comments }));

  it("appears by itself", async () => {
    vi.useFakeTimers();
    show([]);
    fetched.mockResolvedValue(reply([comment()]));
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(screen.getByText("Both nights?")).toBeInTheDocument();
    expect(fetched.mock.lastCall![0]).toBe(
      `/api/groups/g1/expenses/e${expenseId}/comments`,
    );
  });

  it("is not asked for while nobody is looking", async () => {
    vi.useFakeTimers();
    show([]);
    fetched.mockClear();
    const hidden = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(fetched).not.toHaveBeenCalled();
    hidden.mockRestore();
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  it("never undoes what the reader just did", async () => {
    vi.useFakeTimers();
    show([own({ body: "Mine" })]);
    let arrive!: (response: Response) => void;
    fetched.mockReturnValue(new Promise((resolve) => (arrive = resolve)));
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    vi.useRealTimers();
    actions.deleteCommentAction.mockResolvedValue(answer([]));
    await choose(/your comment/, "Delete");
    await waitFor(() => expect(screen.queryByText("Mine")).toBeNull());
    await act(async () => arrive(reply([own({ body: "Mine" })])));
    expect(screen.queryByText("Mine")).toBeNull();
  });

  it("is marked as seen once it is on the screen", async () => {
    show([]);
    expect(actions.markCommentsSeenAction).not.toHaveBeenCalled();
    show([comment()]);
    await waitFor(() =>
      expect(actions.markCommentsSeenAction).toHaveBeenCalledTimes(1),
    );
  });
});
