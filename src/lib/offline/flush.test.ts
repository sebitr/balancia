import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  QueuedEdit,
  QueuedEntry,
  QueuedExpense,
  QueuedRepayment,
} from "./outbox";
import type { DeviceActor, EntryOwner } from "./owner";

/**
 * Draining the queue.
 *
 * The store underneath is mocked rather than faked, which is the point: what
 * is worth pinning here is not that IndexedDB can hold a record — it is what
 * the flush *does* with the answers it gets, and that is decided entirely by
 * the four calls this file makes. An entry removed on the wrong answer is
 * somebody's expense gone; an entry sent without its key is somebody's expense
 * written twice.
 */

const listQueued = vi.fn<() => Promise<QueuedEntry[]>>();
const removeQueued = vi.fn<(clientKey: string) => Promise<void>>();
const recordAttempt =
  vi.fn<(entry: QueuedEntry, update: unknown) => Promise<void>>();

/** What the store holds when the flush looks again before sending. */
const getQueued = vi.fn<(clientKey: string) => Promise<QueuedEntry | null>>();
const markSent = vi.fn<(entry: QueuedEntry, now: number) => Promise<void>>();

vi.mock("./outbox", () => ({
  listQueued: () => listQueued(),
  getQueued: (key: string) => getQueued(key),
  markSent: (entry: QueuedEntry, now: number) => markSent(entry, now),
  removeQueued: (key: string) => removeQueued(key),
  recordAttempt: (entry: QueuedEntry, update: unknown) =>
    recordAttempt(entry, update),
}));

const { flushOutbox } = await import("./flush");

const LISBON = "22222222-2222-4222-8222-222222222222";
const FLAT = "33333333-3333-4333-8333-333333333333";

/** Signed in, in Lisbon, on her own seat there. */
const ADA: DeviceActor = {
  userId: "aaaaaaaa-0000-4000-8000-000000000001",
  groupId: LISBON,
  participantId: "aaaaaaaa-0000-4000-8000-00000000000a",
};

/** Another account in the same group, on the same phone, later. */
const BEN: DeviceActor = {
  userId: "bbbbbbbb-0000-4000-8000-000000000001",
  groupId: LISBON,
  participantId: "bbbbbbbb-0000-4000-8000-00000000000b",
};

const BY_ADA: EntryOwner = { kind: "user", userId: ADA.userId! };

function entry(overrides: Partial<QueuedExpense> = {}): QueuedExpense {
  return {
    clientKey: "11111111-1111-4111-8111-111111111111",
    groupId: LISBON,
    groupName: "Lisbon",
    owner: BY_ADA,
    payload: {
      description: "Pastéis",
      amount: "640",
      currency: "EUR",
      expenseDate: "2026-08-29",
      payers: [{ participantId: "p1", amount: "640" }],
      splitMethod: "equal",
      splitEntries: [{ participantId: "p1" }],
    } as QueuedExpense["payload"],
    queuedAt: 1_000,
    attempts: 0,
    lastAttemptAt: null,
    status: "queued",
    blockedFor: null,
    ...overrides,
  };
}

/** The route's own answers: a write names the entry it made. */
function answers(...statuses: number[]) {
  const fetchMock = vi.fn();
  for (const status of statuses) {
    fetchMock.mockResolvedValueOnce(
      Response.json(status < 300 ? { expenseId: "e1" } : {}, { status }),
    );
  }
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  listQueued.mockReset();
  removeQueued.mockReset();
  recordAttempt.mockReset();
  getQueued.mockReset();
  markSent.mockReset();
  // The store answers with whatever was last listed.
  getQueued.mockImplementation(async (key) => {
    const listed = await listQueued.mock.results.at(-1)?.value;
    return (listed as QueuedEntry[]).find((e) => e.clientKey === key) ?? null;
  });
  removeQueued.mockResolvedValue(undefined);
  recordAttempt.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("flushOutbox", () => {
  it("sends the entry under its own key, to its own group", async () => {
    listQueued.mockResolvedValue([entry()]);
    const fetchMock = answers(201);

    await flushOutbox({ actor: ADA, now: 10_000 });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(
      "/api/groups/22222222-2222-4222-8222-222222222222/expenses",
    );
    // The header is the whole guarantee against a double write. If this
    // assertion ever fails, a lost response becomes a second expense.
    expect((init as RequestInit).headers).toMatchObject({
      "Idempotency-Key": "11111111-1111-4111-8111-111111111111",
    });
    expect(JSON.parse((init as RequestInit).body as string)).toMatchObject({
      description: "Pastéis",
      amount: "640",
    });
  });

  it("drops an entry the server has taken", async () => {
    listQueued.mockResolvedValue([entry()]);
    answers(201);

    const summary = await flushOutbox({ actor: ADA, now: 10_000 });

    expect(removeQueued).toHaveBeenCalledWith(
      "11111111-1111-4111-8111-111111111111",
    );
    expect(summary).toEqual({ written: 1, retrying: 0, blocked: 0 });
  });

  it("drops an entry on a plain 200 as well", async () => {
    // The route answers 201 to a replay as much as to a fresh write, so this
    // is defensive rather than a case that happens today. It is here because
    // the cost of getting it wrong is asymmetric: a status this module fails
    // to recognise as success leaves the entry queued and offered forever.
    listQueued.mockResolvedValue([entry()]);
    answers(200);

    const summary = await flushOutbox({ actor: ADA, now: 10_000 });

    expect(removeQueued).toHaveBeenCalledOnce();
    expect(summary.written).toBe(1);
  });

  it.each([
    ["a sign-in or maintenance page", new Response("<html>", { status: 200 })],
    ["JSON that is not this route's", Response.json({ ok: true })],
    ["an empty body", new Response(null, { status: 201 })],
  ])("keeps an entry when a 200 is %s", async (_what, response) => {
    // A login proxy, a maintenance page, a Wi-Fi portal on a plain-HTTP home
    // server: all of them answer 200, and none of them has the expense. This
    // is the only copy there is.
    listQueued.mockResolvedValue([entry()]);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));

    const summary = await flushOutbox({ actor: ADA, now: 10_000 });

    expect(removeQueued).not.toHaveBeenCalled();
    expect(recordAttempt).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ status: "queued" }),
    );
    expect(summary).toEqual({ written: 0, retrying: 1, blocked: 0 });
  });

  it("does not follow a redirect to somebody else's page", async () => {
    listQueued.mockResolvedValue([entry()]);
    const fetchMock = answers(201);

    await flushOutbox({ actor: ADA, now: 10_000 });

    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ redirect: "error" });
  });

  it("keeps an entry when the request never came back", async () => {
    listQueued.mockResolvedValue([entry()]);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new TypeError("Failed to fetch")),
    );

    const summary = await flushOutbox({ actor: ADA, now: 10_000 });

    expect(removeQueued).not.toHaveBeenCalled();
    expect(recordAttempt).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ status: "queued" }),
    );
    expect(summary).toEqual({ written: 0, retrying: 1, blocked: 0 });
  });

  it("holds an entry back for a person once the server has refused it", async () => {
    listQueued.mockResolvedValue([entry()]);
    answers(422);

    const summary = await flushOutbox({ actor: ADA, now: 10_000 });

    expect(removeQueued).not.toHaveBeenCalled();
    expect(recordAttempt).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ status: "blocked", blockedFor: "refused" }),
    );
    expect(summary).toEqual({ written: 0, retrying: 0, blocked: 1 });
  });

  it("says a group archived meanwhile is archived, by the refusal's code", async () => {
    listQueued.mockResolvedValue([entry()]);
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          Response.json(
            { error: "This group is archived.", code: "groupArchived" },
            { status: 409 },
          ),
        ),
    );

    const summary = await flushOutbox({ actor: ADA, now: 10_000 });

    expect(recordAttempt).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ status: "blocked", blockedFor: "archived" }),
    );
    expect(summary).toEqual({ written: 0, retrying: 0, blocked: 1 });
  });

  it("holds a refusal back even when its body is not the API's", async () => {
    // A proxy's own error page in place of the JSON. No code to read, and
    // still no reason to retry an entry the server has refused.
    listQueued.mockResolvedValue([entry()]);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("<html>", { status: 409 })),
    );

    const summary = await flushOutbox({ actor: ADA, now: 10_000 });

    expect(recordAttempt).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ status: "blocked", blockedFor: "refused" }),
    );
    expect(summary.blocked).toBe(1);
  });

  it("does not keep asking about an entry that is already blocked", async () => {
    listQueued.mockResolvedValue([entry({ status: "blocked" })]);
    const fetchMock = answers(201);

    const summary = await flushOutbox({ actor: ADA, now: 10_000 });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(summary.blocked).toBe(1);
  });

  it("waits out the backoff instead of retrying immediately", async () => {
    listQueued.mockResolvedValue([
      entry({ attempts: 1, lastAttemptAt: 10_000 }),
    ]);
    const fetchMock = answers(201);

    const summary = await flushOutbox({ actor: ADA, now: 11_000 });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(summary.retrying).toBe(1);
  });

  it("stops at the first entry it could not send", async () => {
    // Four expenses from one dinner. Whatever stopped the first will stop the
    // rest, and marching on would burn every one of their backoffs to learn
    // the same thing four times.
    listQueued.mockResolvedValue([
      entry({ clientKey: "a" }),
      entry({ clientKey: "b" }),
      entry({ clientKey: "c" }),
    ]);
    const fetchMock = answers(500);

    const summary = await flushOutbox({ actor: ADA, now: 10_000 });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(summary).toEqual({ written: 0, retrying: 1, blocked: 0 });
  });

  it("sends the whole evening in the order it was typed", async () => {
    listQueued.mockResolvedValue([
      entry({ clientKey: "a", queuedAt: 1 }),
      entry({ clientKey: "b", queuedAt: 2 }),
      entry({ clientKey: "c", queuedAt: 3 }),
    ]);
    answers(201, 201, 201);

    const summary = await flushOutbox({ actor: ADA, now: 10_000 });

    expect(removeQueued.mock.calls.map(([key]) => key)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(summary.written).toBe(3);
  });

  it("carries on past an entry the server refused", async () => {
    // A blocked entry is not a reason to strand the three behind it: it is
    // waiting on a person, and the rest are only waiting on the network.
    listQueued.mockResolvedValue([
      entry({ clientKey: "a" }),
      entry({ clientKey: "b" }),
    ]);
    answers(422, 201);

    const summary = await flushOutbox({ actor: ADA, now: 10_000 });

    expect(removeQueued).toHaveBeenCalledExactlyOnceWith("b");
    expect(summary).toEqual({ written: 1, retrying: 0, blocked: 1 });
  });

  it("does nothing at all with an empty queue", async () => {
    listQueued.mockResolvedValue([]);
    const fetchMock = answers();

    expect(await flushOutbox({ actor: ADA })).toEqual({
      written: 0,
      retrying: 0,
      blocked: 0,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

/**
 * Whose entries go.
 *
 * The request carries whichever session cookie the browser holds, so the
 * flush is the last place that can tell one person's evening from another's.
 * The case these exist for: Ada queues a dinner with no signal, her session
 * lapses, Ben signs in on the same phone — and Ben is in the same group, so
 * the server would have taken Ada's dinner as his.
 */
describe("flushOutbox, for whoever is signed in", () => {
  it("does not send an entry somebody else typed, even in the same group", async () => {
    listQueued.mockResolvedValue([entry()]);
    const fetchMock = answers(201);

    const summary = await flushOutbox({ actor: BEN, now: 10_000 });

    expect(fetchMock).not.toHaveBeenCalled();
    // Untouched, too: not dropped, and no attempt recorded against its
    // backoff. It is waiting for Ada, not for a network.
    expect(removeQueued).not.toHaveBeenCalled();
    expect(recordAttempt).not.toHaveBeenCalled();
    expect(summary).toEqual({ written: 0, retrying: 0, blocked: 0 });
  });

  it("sends its author's entries once they are back", async () => {
    listQueued.mockResolvedValue([entry()]);
    const fetchMock = answers(201);

    const summary = await flushOutbox({ actor: ADA, now: 10_000 });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(summary.written).toBe(1);
  });

  it("sends an account's entries from whichever group it is in", async () => {
    // Typed in the flat's group, drained from Lisbon's screen: an account is
    // the same person everywhere, and the queue drains in the order it was
    // filled rather than group by group.
    listQueued.mockResolvedValue([entry({ groupId: FLAT })]);
    const fetchMock = answers(201);

    await flushOutbox({ actor: ADA, now: 10_000 });

    expect(fetchMock.mock.calls[0]![0]).toBe(`/api/groups/${FLAT}/expenses`);
  });

  it("sends the reader's own and leaves somebody else's where it is", async () => {
    listQueued.mockResolvedValue([
      entry({
        clientKey: "ben's",
        owner: { kind: "user", userId: BEN.userId! },
      }),
      entry({ clientKey: "ada's" }),
    ]);
    answers(201);

    const summary = await flushOutbox({ actor: ADA, now: 10_000 });

    expect(removeQueued).toHaveBeenCalledExactlyOnceWith("ada's");
    expect(summary).toEqual({ written: 1, retrying: 0, blocked: 0 });
  });

  it("sends a guest's entry as that guest's seat, and as nobody else's", async () => {
    const seat: EntryOwner = {
      kind: "participant",
      groupId: LISBON,
      participantId: "cccccccc-0000-4000-8000-00000000000c",
    };
    const guest: DeviceActor = {
      userId: null,
      groupId: LISBON,
      participantId: seat.participantId,
    };
    listQueued.mockResolvedValue([entry({ owner: seat })]);
    const fetchMock = answers(201);

    await flushOutbox({ actor: BEN, now: 10_000 });
    expect(fetchMock).not.toHaveBeenCalled();

    await flushOutbox({ actor: guest, now: 10_000 });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("still sends a guest's entry once that guest has signed up", async () => {
    // Signing up claims the seat: the same participant row, now linked to an
    // account. What the guest typed at dinner is theirs under either name.
    const seat: EntryOwner = {
      kind: "participant",
      groupId: LISBON,
      participantId: "cccccccc-0000-4000-8000-00000000000c",
    };
    listQueued.mockResolvedValue([entry({ owner: seat })]);
    const fetchMock = answers(201);

    await flushOutbox({
      actor: {
        userId: "cccccccc-0000-4000-8000-000000000001",
        groupId: LISBON,
        participantId: seat.participantId,
      },
      now: 10_000,
    });

    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("recognises a seat only inside its own group", async () => {
    // A participant id means nothing in another group, so an entry stamped
    // with one waits until its group is on screen.
    const seat: EntryOwner = {
      kind: "participant",
      groupId: FLAT,
      participantId: ADA.participantId!,
    };
    listQueued.mockResolvedValue([entry({ groupId: FLAT, owner: seat })]);
    const fetchMock = answers(201);

    await flushOutbox({ actor: ADA, now: 10_000 });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("holds an entry from before owners were kept, if the upgrade could not adopt it", async () => {
    // The upgrade stamps every older entry with the seat its group's
    // snapshot named (see `adoptUnowned`). One it could not place belongs to
    // nobody: sending it as whoever happens to be signed in is the bug.
    listQueued.mockResolvedValue([
      entry({ owner: null }),
      { ...entry(), owner: undefined } as unknown as QueuedEntry,
    ]);
    const fetchMock = answers(201, 201);

    await flushOutbox({ actor: ADA, now: 10_000 });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(removeQueued).not.toHaveBeenCalled();
  });
});

const EDIT_KEY = "dddddddd-0000-4000-8000-000000000001";

function edit(overrides: Partial<QueuedEdit> = {}): QueuedEdit {
  return {
    ...entry(),
    clientKey: EDIT_KEY,
    kind: "edit",
    expenseId: "eeeeeeee-0000-4000-8000-000000000001",
    baseVersion: "2026-08-29 10:00:00.000001+00",
    supersedes: [],
    ...overrides,
  };
}

function repayment(overrides: Partial<QueuedRepayment> = {}): QueuedRepayment {
  return {
    ...entry(),
    clientKey: "ffffffff-0000-4000-8000-000000000001",
    kind: "repayment",
    payload: {
      fromParticipantId: "p2",
      toParticipantId: "p1",
      amount: "640",
      currency: "EUR",
      exchangeRate: "",
      settledOn: "2026-08-29",
    } as QueuedRepayment["payload"],
    ...overrides,
  };
}

function answer(status: number, body: unknown) {
  const fetchMock = vi.fn().mockResolvedValue(Response.json(body, { status }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("flushOutbox, for a queued edit", () => {
  it("patches the entry with the version it was made from and its key", async () => {
    listQueued.mockResolvedValue([edit({ supersedes: ["k1", "k2"] })]);
    const fetchMock = answer(200, { ok: true, version: "v2" });

    const summary = await flushOutbox({ actor: ADA, now: 10_000 });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(
      `/api/groups/${LISBON}/expenses/eeeeeeee-0000-4000-8000-000000000001`,
    );
    expect(init).toMatchObject({
      method: "PATCH",
      redirect: "error",
      headers: {
        "Idempotency-Key": EDIT_KEY,
        "If-Match": '"2026-08-29 10:00:00.000001+00"',
        "Balancia-Supersedes": "k1, k2",
      },
    });
    expect(summary.written).toBe(1);
    expect(removeQueued).toHaveBeenCalledWith(EDIT_KEY);
  });

  it("keeps an edit somebody else's change got ahead of", async () => {
    listQueued.mockResolvedValue([edit()]);
    answer(409, { code: "editConflict" });

    await flushOutbox({ actor: ADA, now: 10_000 });

    expect(removeQueued).not.toHaveBeenCalled();
    expect(recordAttempt).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ status: "blocked", blockedFor: "conflict" }),
    );
  });
});

describe("flushOutbox, for a queued repayment", () => {
  it("posts it under its key and asks not to be paid twice", async () => {
    listQueued.mockResolvedValue([repayment()]);
    const fetchMock = answer(201, { settlementId: "s1" });

    const summary = await flushOutbox({ actor: ADA, now: 10_000 });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`/api/groups/${LISBON}/settlements`);
    expect((init as RequestInit).headers).toMatchObject({
      "Idempotency-Key": "ffffffff-0000-4000-8000-000000000001",
      "Balancia-Refuse-Duplicate": "true",
    });
    expect(summary.written).toBe(1);
  });

  it("stops asking once the person has said to record it anyway", async () => {
    listQueued.mockResolvedValue([repayment({ allowDuplicate: true })]);
    const fetchMock = answer(201, { settlementId: "s1" });

    await flushOutbox({ actor: ADA, now: 10_000 });

    expect(
      (fetchMock.mock.calls[0]![1] as RequestInit).headers,
    ).not.toHaveProperty("Balancia-Refuse-Duplicate");
  });
});

describe("flushOutbox, and the queue changing under it", () => {
  it("does not send what was dropped after the list was read", async () => {
    listQueued.mockResolvedValue([entry()]);
    getQueued.mockResolvedValue(null);
    const fetchMock = answers(201);

    const summary = await flushOutbox({ actor: ADA, now: 10_000 });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(summary).toEqual({ written: 0, retrying: 0, blocked: 0 });
  });

  it("notes that a change has gone out before it goes", async () => {
    // So that dropping it afterwards can say the server may already have it.
    listQueued.mockResolvedValue([entry()]);
    const order: string[] = [];
    markSent.mockImplementation(async () => {
      order.push("marked");
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        order.push("sent");
        return Response.json({ expenseId: "e1" }, { status: 201 });
      }),
    );

    await flushOutbox({ actor: ADA, now: 10_000 });

    expect(order).toEqual(["marked", "sent"]);
  });

  it("goes round again when asked to while already sending", async () => {
    // A change queued, or released by the person, while a flush is waiting for
    // an answer would otherwise wait for the next reconnect.
    listQueued
      .mockResolvedValueOnce([entry({ clientKey: "a" })])
      .mockResolvedValueOnce([entry({ clientKey: "b" })])
      .mockResolvedValue([]);
    let second: Promise<unknown> | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        second ??= flushOutbox({ actor: ADA, now: 10_000 });
        return Response.json({ expenseId: "e1" }, { status: 201 });
      }),
    );

    const summary = await flushOutbox({ actor: ADA, now: 10_000 });
    await second;

    expect(removeQueued.mock.calls.map(([key]) => key)).toEqual(["a", "b"]);
    expect(summary.written).toBe(2);
  });
});
