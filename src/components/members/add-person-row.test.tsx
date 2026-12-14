import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { AddPersonRow } from "./add-person-row";
import { matchKnownPeople, type KnownPerson } from "./known-people";

/**
 * The add-person row with "From your groups" under its field (boards C1, C2).
 *
 * What these hold is the owner's answer 5 and 6 in the brief's §8: the address
 * and the "Then" choice are for a name typed as somebody new, picking an
 * account is the whole gesture, and it is confirmed with a toast carrying
 * Undo. And what the browser is handed: a handle, never an account id.
 */

const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => refresh() }),
}));

const people: KnownPerson[] = [
  { handle: "h-blaise", name: "Blaise", hue: 200, groups: ["Birthday dinner"] },
  {
    handle: "h-grace",
    name: "Grace",
    hue: 345,
    groups: ["Birthday dinner", "Flat"],
  },
];

const {
  addKnownPersonAction,
  addParticipantAction,
  createInvitationAction,
  listKnownPeopleAction,
  removeParticipantAction,
} = vi.hoisted(() => ({
  addKnownPersonAction: vi.fn<
    (
      groupId: string,
      handle: string,
    ) => Promise<{
      ok: boolean;
      data: { participantId: string; displayName: string };
    }>
  >(async () => ({
    ok: true,
    data: { participantId: "seat-1", displayName: "Blaise" },
  })),
  addParticipantAction: vi.fn(async () => ({
    ok: true,
    data: { participantId: "seat-2" },
  })),
  createInvitationAction: vi.fn(),
  listKnownPeopleAction: vi.fn(),
  removeParticipantAction: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/modules/groups/actions", () => ({
  addKnownPersonAction,
  addParticipantAction,
  createInvitationAction,
  listKnownPeopleAction,
  removeParticipantAction,
}));

const { toastUndoable } = vi.hoisted(() => ({ toastUndoable: vi.fn() }));
vi.mock("@/components/ui/sonner", () => ({ toastUndoable }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function renderRow({ canInvite = true } = {}) {
  const onClose = vi.fn();
  const user = userEvent.setup();
  renderWithIntl(
    <AddPersonRow
      groupId="g-ski"
      open
      onOpen={vi.fn()}
      onClose={onClose}
      onAdded={vi.fn()}
      canInvite={canInvite}
    />,
    { area: "group" },
  );
  return { user, onClose };
}

beforeEach(() => {
  vi.clearAllMocks();
  listKnownPeopleAction.mockResolvedValue({ ok: true, data: { people } });
});

describe("AddPersonRow, with people from the reader's groups", () => {
  it("offers them before anything is typed, with no address or link choice", async () => {
    renderRow();

    expect(
      await screen.findByRole("button", { name: /Blaise/ }),
    ).toBeInTheDocument();
    expect(listKnownPeopleAction).toHaveBeenCalledWith("g-ski");
    expect(screen.getByText("in Birthday dinner, Flat")).toBeInTheDocument();
    expect(screen.queryByLabelText(/Email/)).not.toBeInTheDocument();
    expect(screen.queryByText("Then")).not.toBeInTheDocument();
  });

  it("narrows as a name is typed, and keeps a new name one press away", async () => {
    const { user } = renderRow();
    await screen.findByRole("button", { name: /Blaise/ });

    await user.type(screen.getByLabelText("Name"), "gr");

    expect(screen.queryByRole("button", { name: /Blaise/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Grace/ })).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Add “gr” as someone new" }),
    );
    expect(screen.getByLabelText(/Email/)).toBeInTheDocument();
    expect(screen.getByText("Then")).toBeInTheDocument();
  });

  it("asks for a typed name that matches nobody as a new person", async () => {
    const { user } = renderRow();
    await screen.findByRole("button", { name: /Blaise/ });

    await user.type(screen.getByLabelText("Name"), "Cyril");

    expect(screen.getByLabelText(/Email/)).toBeInTheDocument();
    expect(screen.queryByText("From your groups")).not.toBeInTheDocument();
  });

  it("adds a picked person by handle, and offers Undo", async () => {
    const { user, onClose } = renderRow();

    await user.click(await screen.findByRole("button", { name: /Blaise/ }));

    expect(addKnownPersonAction).toHaveBeenCalledWith("g-ski", "h-blaise");
    expect(addParticipantAction).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
    expect(toastUndoable).toHaveBeenCalledWith(
      "Blaise added — waiting for their answer",
      expect.objectContaining({ label: "Undo" }),
    );

    const undo = toastUndoable.mock.calls[0]![1] as { onUndo: () => unknown };
    await undo.onUndo();
    expect(removeParticipantAction).toHaveBeenCalledWith("g-ski", "seat-1");
  });

  it("offers nobody to a reader who cannot send requests", async () => {
    renderRow({ canInvite: false });

    expect(screen.getByLabelText(/Email/)).toBeInTheDocument();
    await waitFor(() => expect(listKnownPeopleAction).not.toHaveBeenCalled());
    expect(screen.queryByText("From your groups")).not.toBeInTheDocument();
  });
});

describe("matchKnownPeople", () => {
  it("matches names case- and accent-blind, and never group names", () => {
    const zoe: KnownPerson = {
      handle: "h-zoe",
      name: "Zoé",
      hue: 225,
      groups: ["Grenoble"],
    };
    expect(matchKnownPeople([zoe], "ZOE")).toEqual([zoe]);
    expect(matchKnownPeople([zoe], "gren")).toEqual([]);
    expect(matchKnownPeople([zoe], "  ")).toEqual([zoe]);
  });
});
