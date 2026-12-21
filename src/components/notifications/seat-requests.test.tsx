import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { SeatRequests, type SeatRequestView } from "./seat-requests";

/**
 * The request card (boards C3–C5): what the invited account reads, and what
 * each of its two buttons does.
 */

const push = vi.fn();
const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: (href: string) => push(href), refresh }),
}));

const {
  acceptSeatRequestAction,
  declineSeatRequestAction,
  undoDeclineSeatRequestAction,
} = vi.hoisted(() => ({
  acceptSeatRequestAction: vi.fn<(id: string) => Promise<unknown>>(
    async () => ({
      ok: true,
      data: { groupId: "g-ski", groupName: "Ski trip", entryCount: 1 },
    }),
  ),
  declineSeatRequestAction: vi.fn<(id: string) => Promise<unknown>>(
    async () => ({
      ok: true,
      data: { groupName: "Ski trip", inviterName: "Ada" },
    }),
  ),
  undoDeclineSeatRequestAction: vi.fn<(id: string) => Promise<unknown>>(
    async () => ({ ok: true }),
  ),
}));
vi.mock("@/modules/join/actions", () => ({
  acceptSeatRequestAction,
  declineSeatRequestAction,
  undoDeclineSeatRequestAction,
}));

const { success, toastUndoable } = vi.hoisted(() => ({
  success: vi.fn(),
  toastUndoable: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success, error: vi.fn() } }));
vi.mock("@/components/ui/sonner", () => ({ toastUndoable }));

const request: SeatRequestView = {
  id: "inv-1",
  groupName: "Ski trip",
  seatName: "Blaise",
  existingSeat: false,
  inviter: "Ada",
  inviterHue: 275,
  createdAt: "2026-12-14T07:00:00.000Z",
};

function renderCard() {
  const user = userEvent.setup();
  renderWithIntl(
    <SeatRequests requests={[request]} now="2026-12-14T09:00:00.000Z" />,
  );
  return user;
}

beforeEach(() => vi.clearAllMocks());

describe("SeatRequests", () => {
  it("says who asked, for which group and as whom, and shows no money", () => {
    renderCard();

    expect(screen.getByText("Waiting for your answer")).toBeInTheDocument();
    expect(screen.getByText("Ada added you to Ski trip")).toBeInTheDocument();
    expect(screen.getByText("Sent by Ada · as Blaise")).toBeInTheDocument();
    // §8, answer 7: nothing about the group's money before Accept.
    expect(document.body.textContent).not.toMatch(/[€$£]|CHF|EUR|owe/);
  });

  it("asks about a guest place already in the group by its name, and still shows no money (D3)", () => {
    renderWithIntl(
      <SeatRequests
        requests={[
          {
            ...request,
            groupName: "Flat",
            seatName: "Ben",
            existingSeat: true,
          },
        ]}
        now="2026-12-14T09:00:00.000Z"
      />,
    );

    expect(
      screen.getByText("Ada asks if you are Ben in Flat"),
    ).toBeInTheDocument();
    expect(screen.getByText("Sent by Ada · as Ben")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/[€$£]|CHF|EUR|owe/);
    expect(screen.getByRole("button", { name: "Accept" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Not me" })).toBeEnabled();
  });

  it("names the group and the day a copy was made from (S5)", () => {
    renderWithIntl(
      <SeatRequests
        requests={[
          {
            ...request,
            groupName: "Ski trip (3 Mar)",
            seatName: "Ben",
            existingSeat: true,
            copyOf: { name: "Ski trip", asOf: "2026-03-03" },
          },
        ]}
        now="2026-12-14T09:00:00.000Z"
      />,
    );

    expect(
      screen.getByText(
        /^Ada made a copy of Ski trip as on March 3, 2026\. Take your place as Ben\?$/,
      ),
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/[€$£]|CHF|EUR|owe/);
    expect(screen.getByRole("button", { name: "Accept" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Not me" })).toBeEnabled();
  });

  it("accepts, says what came with the seat, and goes Home", async () => {
    const user = renderCard();

    await user.click(screen.getByRole("button", { name: "Accept" }));

    expect(acceptSeatRequestAction).toHaveBeenCalledWith("inv-1");
    expect(success).toHaveBeenCalledWith("You're in Ski trip", {
      description: "1 expense was already under your name. It's yours now.",
    });
    expect(push).toHaveBeenCalledWith("/dashboard");
  });

  it("answers Not me with the inviter's name and an Undo", async () => {
    const user = renderCard();

    await user.click(screen.getByRole("button", { name: "Not me" }));

    expect(declineSeatRequestAction).toHaveBeenCalledWith("inv-1");
    expect(toastUndoable).toHaveBeenCalledWith(
      "Ada will be told it isn't you",
      expect.objectContaining({ label: "Undo" }),
      { description: "Nothing in Ski trip was linked to your account." },
    );
    const undo = toastUndoable.mock.calls[0]![1] as { onUndo: () => unknown };
    await undo.onUndo();
    expect(undoDeclineSeatRequestAction).toHaveBeenCalledWith("inv-1");
  });
});
