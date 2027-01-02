import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  QueuedEdit,
  QueuedEntry,
  QueuedExpense,
  QueuedRepayment,
} from "./outbox";
import type { DeviceActor } from "./owner";

/**
 * The pending rows a group shows, and whose they are.
 *
 * The store is mocked: the question is only which of the entries it holds are
 * listed for the reader on screen.
 */

const idbGetAll = vi.fn<(store: string) => Promise<unknown[]>>();
const idbGet = vi.fn<(store: string, key: string) => Promise<unknown>>();
const idbDelete = vi.fn<(store: string, key: string) => Promise<void>>();

vi.mock("./idb", () => ({
  OUTBOX_STORE: "outbox",
  idbGetAll: (store: string) => idbGetAll(store),
  idbGet: (store: string, key: string) => idbGet(store, key),
  idbPut: (...args: unknown[]) => idbPut(...args),
  idbUpdate: (...args: unknown[]) => idbUpdate(...args),
  idbDelete: (store: string, key: string) => idbDelete(store, key),
  randomKey: () => "new-key",
}));

const idbPut = vi.fn();
const idbUpdate = vi.fn();

const {
  enqueueEdit,
  keepMine,
  listElsewhere,
  listQueuedFor,
  recordAnyway,
  recordAttempt,
} = await import("./outbox");

const LISBON = "22222222-2222-4222-8222-222222222222";
const FLAT = "33333333-3333-4333-8333-333333333333";

const ADA: DeviceActor = {
  userId: "aaaaaaaa-0000-4000-8000-000000000001",
  groupId: LISBON,
  participantId: "aaaaaaaa-0000-4000-8000-00000000000a",
};

function entry(
  clientKey: string,
  groupId: string,
  owner: QueuedEntry["owner"],
  queuedAt: number,
): QueuedExpense {
  return {
    clientKey,
    groupId,
    groupName: "",
    owner,
    payload: {} as QueuedExpense["payload"],
    queuedAt,
    attempts: 0,
    lastAttemptAt: null,
    status: "queued",
    blockedFor: null,
  };
}

beforeEach(() => {
  idbGetAll.mockReset();
  idbGet.mockReset();
  idbPut.mockReset();
  idbDelete.mockReset();
});

const MINE = { kind: "user", userId: "aaaaaaaa-0000-4000-8000-000000000001" };

function queuedEdit(overrides: Partial<QueuedEdit> = {}): QueuedEdit {
  return {
    ...entry("old-key", LISBON, MINE as QueuedEntry["owner"], 1),
    kind: "edit",
    expenseId: "x1",
    baseVersion: "v1",
    supersedes: ["older-key"],
    ...overrides,
  };
}

describe("listQueuedFor", () => {
  it("lists the reader's own entries in this group, oldest first", async () => {
    const mine = { kind: "user", userId: ADA.userId! } as const;
    idbGetAll.mockResolvedValue([
      entry("later", LISBON, mine, 2),
      entry("elsewhere", FLAT, mine, 1),
      entry("ben's", LISBON, { kind: "user", userId: "ben" }, 0),
      entry("nobody's", LISBON, null, 0),
      entry("first", LISBON, mine, 1),
    ]);

    const listed = await listQueuedFor(ADA);

    // Somebody else's entry in the same group is not a row here: it will not
    // be sent from this session, so a "syncing" line about it never ends.
    expect(listed.map((queued) => queued.clientKey)).toEqual([
      "first",
      "later",
    ]);
  });
});

describe("recordAttempt", () => {
  it("only rewrites an entry that is still there", async () => {
    // Signing out can wipe the queue while a flush is waiting for its answer,
    // and a plain put would file the entry again on the emptied device.
    const queued = entry("k1", LISBON, null, 1);

    await recordAttempt(queued, {
      status: "queued",
      blockedFor: null,
      now: 5,
    });

    expect(idbPut).not.toHaveBeenCalled();
    expect(idbUpdate).toHaveBeenCalledWith("outbox", "k1", {
      ...queued,
      attempts: 1,
      lastAttemptAt: 5,
    });
  });
});

describe("enqueueEdit", () => {
  const again = {
    clientKey: "second-key",
    groupId: LISBON,
    groupName: "Lisbon",
    owner: MINE as QueuedEntry["owner"],
    payload: {} as QueuedExpense["payload"],
    expenseId: "x1",
    baseVersion: "v1",
    people: {},
    now: 9,
  };

  it("names the queued edit it replaces, and what that one replaced", async () => {
    // Either may already have reached the server unheard, and the server has
    // to know that finding their result there is not somebody else's change.
    idbGet.mockResolvedValue(queuedEdit());

    await enqueueEdit({ ...again, replaces: "old-key" });

    expect(idbPut).toHaveBeenCalledWith(
      "outbox",
      expect.objectContaining({
        clientKey: "second-key",
        kind: "edit",
        baseVersion: "v1",
        supersedes: ["older-key", "old-key"],
      }),
    );
    expect(idbDelete).toHaveBeenCalledWith("outbox", "old-key");
  });

  it("replaces nothing unless the form was seeded from a queued edit", async () => {
    // Two edits typed over the same server copy do not include each other, so
    // dropping either one would drop what was typed in it.
    await enqueueEdit(again);

    expect(idbDelete).not.toHaveBeenCalled();
    expect(idbPut).toHaveBeenCalledWith(
      "outbox",
      expect.objectContaining({ supersedes: [] }),
    );
  });
});

describe("keepMine", () => {
  it("queues the edit afresh over the version the person has now seen", async () => {
    await keepMine(queuedEdit({ status: "blocked" }), "v7", 20);

    expect(idbPut).toHaveBeenCalledWith(
      "outbox",
      expect.objectContaining({
        clientKey: "new-key",
        baseVersion: "v7",
        supersedes: [],
        status: "queued",
        blockedFor: null,
        attempts: 0,
        lastAttemptAt: null,
      }),
    );
    expect(idbDelete).toHaveBeenCalledWith("outbox", "old-key");
  });
});

describe("recordAnyway", () => {
  it("releases a repayment held as a possible duplicate", async () => {
    const held: QueuedRepayment = {
      ...entry("r1", LISBON, null, 1),
      kind: "repayment",
      payload: {} as QueuedRepayment["payload"],
      status: "blocked",
      blockedFor: "duplicate",
      attempts: 1,
      lastAttemptAt: 5,
    };

    await recordAnyway(held);

    expect(idbUpdate).toHaveBeenCalledWith(
      "outbox",
      "r1",
      expect.objectContaining({
        allowDuplicate: true,
        status: "queued",
        blockedFor: null,
        lastAttemptAt: null,
      }),
    );
  });
});

describe("listElsewhere", () => {
  it("lists the account's refused changes in other groups", async () => {
    // A group they were removed from has no screen left to show them on.
    const held = (key: string, groupId: string, owner: unknown) => ({
      ...entry(key, groupId, owner as QueuedEntry["owner"], 1),
      status: "blocked" as const,
    });
    idbGetAll.mockResolvedValue([
      held("here", LISBON, MINE),
      held("gone", FLAT, MINE),
      held("ben's", FLAT, { kind: "user", userId: "ben" }),
      entry("waiting", FLAT, MINE as QueuedEntry["owner"], 1),
    ]);

    const listed = await listElsewhere(ADA);

    expect(listed.map((queued) => queued.clientKey)).toEqual(["gone"]);
    expect(
      (await listElsewhere(ADA, { waitingToo: true })).map((q) => q.clientKey),
    ).toEqual(["gone", "waiting"]);
  });
});
