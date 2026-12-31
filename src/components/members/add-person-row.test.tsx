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
  {
    handle: "h-ben",
    name: "Ben",
    hue: 30,
    guest: true,
    groups: ["Flat", "Ski trip"],
  },
  {
    handle: "h-blaise",
    name: "Blaise",
    hue: 200,
    guest: false,
    groups: ["Birthday dinner"],
  },
  {
    handle: "h-grace",
    name: "Grace",
    hue: 345,
    guest: false,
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
      data: { participantId: string; displayName: string; asked: boolean };
    }>
  >(async () => ({
    ok: true,
    data: { participantId: "seat-1", displayName: "Blaise", asked: true },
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
const { toastSuccess } = vi.hoisted(() => ({ toastSuccess: vi.fn() }));
vi.mock("sonner", () => ({
  toast: { success: toastSuccess, error: vi.fn() },
}));

function renderRow({
  canInvite = true,
  canRemove = true,
  canEmail = true,
} = {}) {
  const onClose = vi.fn();
  const user = userEvent.setup();
  renderWithIntl(
    <AddPersonRow
      groupId="g-ski"
      onClose={onClose}
      onAdded={vi.fn()}
      canInvite={canInvite}
      canRemove={canRemove}
      canEmail={canEmail}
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

  it("marks a guest, and adds one without saying anybody was asked", async () => {
    addKnownPersonAction.mockResolvedValueOnce({
      ok: true,
      data: { participantId: "seat-3", displayName: "Ben", asked: false },
    });
    const { user, onClose } = renderRow();

    const ben = await screen.findByRole("button", { name: /Ben/ });
    expect(ben).toHaveTextContent("Guest · in Flat, Ski trip");
    expect(
      screen.getByRole("button", { name: /Blaise/ }),
    ).not.toHaveTextContent("Guest");
    await user.click(ben);

    expect(addKnownPersonAction).toHaveBeenCalledWith("g-ski", "h-ben");
    expect(onClose).toHaveBeenCalled();
    expect(toastUndoable).toHaveBeenCalledWith(
      "Ben added — no access yet",
      expect.objectContaining({ label: "Undo" }),
    );
  });

  it("offers a member their guests, and no Undo they could not press", async () => {
    addKnownPersonAction.mockResolvedValueOnce({
      ok: true,
      data: { participantId: "seat-3", displayName: "Ben", asked: false },
    });
    // What the server answers for somebody who may not send requests.
    listKnownPeopleAction.mockResolvedValue({
      ok: true,
      data: { people: people.filter((person) => person.guest) },
    });
    const { user } = renderRow({ canInvite: false, canRemove: false });

    await user.click(await screen.findByRole("button", { name: /Ben/ }));

    expect(toastSuccess).toHaveBeenCalledWith("Ben added — no access yet");
    expect(toastUndoable).not.toHaveBeenCalled();
  });

  it("asks a guest for a name alone", async () => {
    listKnownPeopleAction.mockResolvedValue({ ok: true, data: { people: [] } });
    renderRow({ canInvite: false, canRemove: false, canEmail: false });

    await waitFor(() => expect(listKnownPeopleAction).toHaveBeenCalled());
    expect(screen.queryByLabelText(/Email/)).not.toBeInTheDocument();
  });

  it("is the plain form for a reader with nobody to offer", async () => {
    listKnownPeopleAction.mockResolvedValue({ ok: true, data: { people: [] } });
    renderRow({ canInvite: false });

    await waitFor(() => expect(listKnownPeopleAction).toHaveBeenCalled());
    expect(screen.getByLabelText(/Email/)).toBeInTheDocument();
    expect(screen.queryByText("From your groups")).not.toBeInTheDocument();
  });
});

describe("matchKnownPeople", () => {
  it("matches names case- and accent-blind, and never group names", () => {
    const zoe: KnownPerson = {
      handle: "h-zoe",
      name: "Zoé",
      hue: 225,
      guest: false,
      groups: ["Grenoble"],
    };
    expect(matchKnownPeople([zoe], "ZOE")).toEqual([zoe]);
    expect(matchKnownPeople([zoe], "gren")).toEqual([]);
    expect(matchKnownPeople([zoe], "  ")).toEqual([zoe]);
  });
});
