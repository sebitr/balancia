import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import type {
  QueuedEdit,
  QueuedEntry,
  QueuedExpense,
  QueuedRepayment,
} from "@/lib/offline/outbox";
import { DeviceActorProvider } from "./device-actor";
import { PendingStrip } from "./pending-strip";

/**
 * What is waiting to be sent, and what the person can do about each: see it,
 * drop it, and answer the questions only they can answer.
 */

const outbox = vi.hoisted(() => ({
  listQueuedFor: vi.fn(),
  listElsewhere: vi.fn(),
  removeQueued: vi.fn(async () => {}),
  keepMine: vi.fn(async () => {}),
  recordAnyway: vi.fn(async () => {}),
  requestFlush: vi.fn(),
  subscribeToOutbox: vi.fn(() => () => {}),
}));
vi.mock("@/lib/offline/outbox", () => outbox);

const base = {
  groupId: "g1",
  groupName: "Lisbon",
  owner: { kind: "user", userId: "u1" } as const,
  queuedAt: 1,
  attempts: 0,
  lastAttemptAt: null,
  status: "queued" as const,
  blockedFor: null,
};

const dinner = {
  description: "Dinner",
  notes: "",
  category: "",
  subcategory: "",
  amount: "9000",
  currency: "EUR",
  exchangeRate: "",
  expenseDate: "2026-12-25",
  payers: [{ participantId: "ada", amount: "9000" }],
  splitMethod: "equal" as const,
  splitEntries: [{ participantId: "ada" }, { participantId: "ben" }],
};

const expense: QueuedExpense = { ...base, clientKey: "k1", payload: dinner };

const edit: QueuedEdit = {
  ...base,
  clientKey: "k2",
  kind: "edit",
  expenseId: "e1",
  baseVersion: "v1",
  supersedes: [],
  payload: dinner,
  people: { ada: "Ada", ben: "Ben" },
};

const repayment: QueuedRepayment = {
  ...base,
  clientKey: "k3",
  kind: "repayment",
  payload: {
    fromParticipantId: "ben",
    toParticipantId: "ada",
    amount: "2000",
    currency: "EUR",
    exchangeRate: "",
    settledOn: "2026-12-25",
  },
  people: { ada: "Ada", ben: "Ben" },
};

/** What is on the server for the expense the edit was made of. */
const THEIRS = {
  expense: {
    id: "e1",
    description: "Dinner",
    notes: null,
    category: null,
    subcategory: null,
    amount: "12000",
    currency: "EUR",
    exchangeRate: null,
    expenseDate: "2026-12-25",
    splitMethod: "equal",
    payers: [{ participantId: "ada", displayName: "Ada", amount: "12000" }],
    shares: [],
    splitInput: {
      method: "equal",
      entries: [
        { participantId: "ada", value: null },
        { participantId: "ben", value: null },
      ],
    },
    version: "v9",
  },
};

function setOnline(online: boolean): void {
  Object.defineProperty(window.navigator, "onLine", {
    configurable: true,
    get: () => online,
  });
}

async function openList(entries: QueuedEntry[], elsewhere: QueuedEntry[] = []) {
  outbox.listQueuedFor.mockResolvedValue(entries);
  outbox.listElsewhere.mockResolvedValue(elsewhere);
  const user = userEvent.setup();
  renderWithIntl(
    <DeviceActorProvider userId="u1" groupId="g1" participantId="ada">
      <PendingStrip />
    </DeviceActorProvider>,
  );
  await user.click(await screen.findByRole("button", { name: /sync|saved/ }));
  const rows = within(screen.getByRole("dialog")).getAllByRole("listitem");
  return { user, rows };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  setOnline(false);
});

describe("the pending list", () => {
  it("says what each change would do", async () => {
    const { rows } = await openList([expense, edit, repayment]);

    expect(rows[0]).toHaveTextContent("New expense");
    expect(rows[1]).toHaveTextContent("Change to an expense");
    expect(rows[2]).toHaveTextContent("Ben paid Ada back");
    expect(rows[2]).toHaveTextContent("€20.00");
  });

  it("drops a waiting change only once it is confirmed", async () => {
    const { user, rows } = await openList([expense]);

    await user.click(within(rows[0]!).getByRole("button", { name: "Discard" }));
    expect(outbox.removeQueued).not.toHaveBeenCalled();
    expect(rows[0]).toHaveTextContent("has not reached your server");

    await user.click(
      within(rows[0]!).getByRole("button", { name: "Yes, discard" }),
    );
    expect(outbox.removeQueued).toHaveBeenCalledWith("k1");
  });

  it("does not promise a change that went out never arrived", async () => {
    const { user, rows } = await openList([{ ...expense, sentAt: 5 }]);

    await user.click(within(rows[0]!).getByRole("button", { name: "Discard" }));

    expect(rows[0]).toHaveTextContent("may already have reached your server");
  });

  it("asks whether a held repayment is a second payment", async () => {
    const { user, rows } = await openList([
      { ...repayment, status: "blocked", blockedFor: "duplicate" },
    ]);

    expect(rows[0]).toHaveTextContent("already recorded");
    await user.click(
      within(rows[0]!).getByRole("button", { name: "Record it too" }),
    );

    expect(outbox.recordAnyway).toHaveBeenCalledWith(
      expect.objectContaining({ clientKey: "k3" }),
    );
    expect(outbox.requestFlush).toHaveBeenCalled();
  });

  it("shows what somebody else saved beside a refused edit", async () => {
    setOnline(true);
    const fetchMock = vi.fn(async () => Response.json(THEIRS));
    vi.stubGlobal("fetch", fetchMock);
    const { user, rows } = await openList([
      { ...edit, status: "blocked", blockedFor: "conflict" },
    ]);

    expect(
      await within(rows[0]!).findAllByText("€120.00", { exact: false }),
    ).not.toHaveLength(0);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/groups/g1/expenses/e1",
      expect.anything(),
    );

    await user.click(
      within(rows[0]!).getByRole("button", { name: "Use mine" }),
    );

    // Over the version just shown, so a third change is refused again.
    expect(outbox.keepMine).toHaveBeenCalledWith(
      expect.objectContaining({ clientKey: "k2" }),
      "v9",
    );
    expect(outbox.requestFlush).toHaveBeenCalled();
  });

  it("lets theirs stand", async () => {
    setOnline(true);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(THEIRS)),
    );
    const { user, rows } = await openList([
      { ...edit, status: "blocked", blockedFor: "conflict" },
    ]);

    await user.click(
      await within(rows[0]!).findByRole("button", { name: "Keep theirs" }),
    );

    expect(outbox.removeQueued).toHaveBeenCalledWith("k2");
    expect(outbox.keepMine).not.toHaveBeenCalled();
  });

  it("waits for a network to compare", async () => {
    const { rows } = await openList([
      { ...edit, status: "blocked", blockedFor: "conflict" },
    ]);

    expect(rows[0]).toHaveTextContent("Connect to compare");
    expect(
      within(rows[0]!).queryByRole("button", { name: "Use mine" }),
    ).not.toBeInTheDocument();
  });

  it("offers only to discard an edit of a deleted expense", async () => {
    const { rows } = await openList([
      { ...edit, status: "blocked", blockedFor: "gone" },
    ]);

    expect(rows[0]).toHaveTextContent("has been deleted");
    expect(
      within(rows[0]!)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Discard"]);
  });

  it("lists every group's changes on Home", async () => {
    outbox.listQueuedFor.mockResolvedValue([]);
    outbox.listElsewhere.mockResolvedValue([expense]);
    renderWithIntl(
      <DeviceActorProvider userId="u1" groupId="" participantId={null}>
        <PendingStrip elsewhere="all" />
      </DeviceActorProvider>,
    );

    expect(
      await screen.findByRole("button", { name: /waiting to sync/ }),
    ).toBeInTheDocument();
    expect(outbox.listElsewhere).toHaveBeenCalledWith(expect.anything(), {
      waitingToo: true,
    });
  });

  it("shows a refused change from a group no longer reachable", async () => {
    const { rows } = await openList(
      [],
      [
        {
          ...expense,
          groupId: "g2",
          groupName: "Flat",
          status: "blocked",
          blockedFor: "noAccess",
        },
      ],
    );

    expect(rows[0]).toHaveTextContent("Flat");
    expect(rows[0]).toHaveTextContent("no longer available to you");
  });
});
