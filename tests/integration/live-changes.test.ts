import { Client } from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { GET } from "@/app/api/groups/[groupId]/live/route";
import { getDb, getPool } from "@/lib/db/client";
import { groupMembers, participants } from "@/lib/db/schema";
import {
  authorizeGroup,
  type GroupAccess,
  type UserActor,
} from "@/lib/security/authorization";
import {
  GUEST_COOKIE_NAME,
  redeemInvitation,
  resolveGuestSession,
} from "@/lib/security/guest-session";
import { serializeGuestCookie } from "@/lib/security/guest-device";
import {
  createSession,
  revokeSession,
  SESSION_COOKIE_NAME,
} from "@/modules/auth/sessions";
import { recordActivity } from "@/modules/activity/service";
import { createApiToken } from "@/modules/api-tokens/service";
import { convertExpenseToSettlement } from "@/modules/expenses/convert";
import { createExpense } from "@/modules/expenses/service";
import {
  createInvitation,
  removeParticipant,
  revokeInvitation,
} from "@/modules/groups/service";
import { readGroupMark } from "@/modules/live/mark";
import { LIVE_CHANNEL } from "@/modules/live/notice";
import { closeLiveStreams } from "@/modules/live/state";
import {
  LIVE_LIMITS,
  openLiveStream,
  type LiveTiming,
} from "@/modules/live/streams";
import {
  addTestParticipant,
  createTestGroup,
  createTestUser,
  isoToday,
  type TestGroup,
} from "../helpers/factories";

/**
 * Hearing that somebody else changed the group, from the write to the wire.
 *
 * Against a real PostgreSQL, because what is promised here is PostgreSQL's to
 * keep: a notice that leaves when the change commits and never when it does
 * not, on a connection that can die and has to come back.
 */

/** Short enough to wait for, and otherwise the timing the app runs on. */
const QUICK: LiveTiming = { beatMs: 200, coalesceMs: 20, lifetimeMs: 60_000 };

interface Reader {
  readonly access: GroupAccess;
  readonly held: { session?: string; guest?: string };
}

async function signedIn(actor: UserActor, groupId: string): Promise<Reader> {
  const session = await createSession(actor.userId);
  return {
    access: await authorizeGroup(actor, groupId),
    held: { session: session.token },
  };
}

async function member(
  group: TestGroup,
  name: string,
): Promise<Reader & { actor: UserActor; participantId: string }> {
  const actor = await createTestUser({ name });
  const participantId = await addTestParticipant(group.groupId, name);
  await getDb()
    .update(participants)
    .set({ userId: actor.userId })
    .where(eq(participants.id, participantId));
  await getDb().insert(groupMembers).values({
    groupId: group.groupId,
    userId: actor.userId,
    participantId,
    role: "member",
  });
  return {
    ...(await signedIn(actor, group.groupId)),
    actor,
    participantId,
  };
}

async function guest(
  group: TestGroup,
  name: string,
): Promise<Reader & { participantId: string }> {
  const participantId = await addTestParticipant(group.groupId, name);
  const invitation = await createInvitation(group.access, { participantId });
  const redeemed = await redeemInvitation(invitation.token);
  const session = await resolveGuestSession(redeemed.token);
  if (!session) throw new Error("Expected a live guest session");
  return {
    access: await authorizeGroup(
      {
        kind: "guest",
        groupId: session.groupId,
        participantId: session.participantId,
        displayName: session.displayName,
        sessionId: session.sessionId,
      },
      group.groupId,
    ),
    held: { guest: serializeGuestCookie([redeemed.token]) },
    participantId,
  };
}

const spend = (access: GroupAccess, participantId: string) =>
  createExpense(access, {
    description: "Dinner for the four of us",
    notes: "",
    category: "",
    amount: "3000",
    currency: "EUR",
    exchangeRate: "",
    expenseDate: isoToday(),
    payers: [{ participantId, amount: "3000" }],
    splitMethod: "equal",
    splitEntries: [{ participantId }],
  });

/** What a page would hear: every message, in order, and whether it ended. */
function hear(body: ReadableStream<Uint8Array>) {
  const heard: { text: string; ended: boolean } = { text: "", ended: false };
  const reader = body.getReader();
  void (async () => {
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      heard.text += decoder.decode(value, { stream: true });
    }
    heard.ended = true;
  })();
  return {
    get text() {
      return heard.text;
    },
    get ended() {
      return heard.ended;
    },
    counts: () =>
      [...heard.text.matchAll(/^data: (\d+)$/gm)].map((match) =>
        Number(match[1]),
      ),
    leave: () => reader.cancel(),
  };
}

async function until(what: string, holds: () => boolean, ms = 5_000) {
  const deadline = Date.now() + ms;
  while (!holds()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function markOf(access: GroupAccess): Promise<string> {
  const mark = await readGroupMark(access, "all");
  if (mark === null) throw new Error("Expected a mark");
  return mark;
}

async function open(
  reader: Reader,
  mark: string,
  timing: Partial<LiveTiming> = {},
) {
  const opened = await openLiveStream({
    groupId: reader.access.groupId,
    mark,
    held: reader.held,
    timing: { ...QUICK, ...timing },
  });
  if (!opened.ok) throw new Error(`Refused: ${opened.reason}`);
  return hear(opened.body);
}

/** The process ids of the connections listening for notices, asked of PostgreSQL. */
async function listeners(): Promise<number[]> {
  const { rows } = await getPool().query<{ pid: number }>(
    `select pid from pg_stat_activity
      where application_name = 'balancia-live' and datname = current_database()`,
  );
  return rows.map((row) => row.pid);
}

async function listening(): Promise<number> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const { rows } = await getPool().query<{ pid: number }>(
      `select pid from pg_stat_activity
        where application_name = 'balancia-live'
          and datname = current_database()
          and state = 'idle' and query ilike 'listen%'`,
    );
    if (rows[0]) return rows[0].pid;
    await pause(25);
  }
  throw new Error("Nothing is listening");
}

let owner: Reader & { actor: UserActor };
let group: TestGroup;

beforeEach(async () => {
  const actor = await createTestUser({ name: "Ada" });
  group = await createTestGroup(actor);
  owner = { ...(await signedIn(actor, group.groupId)), actor };
});

afterEach(async () => {
  await closeLiveStreams();
});

afterAll(async () => {
  await closeLiveStreams();
});

describe("the notice a change sends", () => {
  let ear: Client;
  let notices: string[];

  beforeEach(async () => {
    notices = [];
    ear = new Client({ connectionString: process.env.DATABASE_URL });
    await ear.connect();
    ear.on("notification", ({ payload }) => notices.push(payload ?? ""));
    await ear.query(`listen ${LIVE_CHANNEL}`);
  });

  afterEach(async () => {
    await ear.end();
  });

  const event = () => ({
    groupId: group.groupId,
    action: "expense.created" as const,
    entityType: "expense",
    metadata: { description: "Dinner for the four of us", amount: "3000" },
    actorType: "user" as const,
    actorUserId: owner.actor.userId,
    actorParticipantId: group.ownerParticipantId,
    actorLabel: "Ada",
  });

  it("leaves when the change commits, and names the group and who did it", async () => {
    await getDb().transaction(async (tx) => {
      await recordActivity(tx, event());
      await pause(100);
      expect(notices).toEqual([]);
    });
    await until("the notice", () => notices.length > 0);
    expect(notices).toEqual([`${group.groupId} ${owner.actor.userId}`]);
  });

  it("never leaves for a change that was rolled back", async () => {
    await expect(
      getDb().transaction(async (tx) => {
        await recordActivity(tx, event());
        throw new Error("no");
      }),
    ).rejects.toThrow("no");
    await pause(150);
    expect(notices).toEqual([]);
  });

  it("is one notice for a thousand changes in one transaction", async () => {
    await getDb().transaction(async (tx) => {
      for (let index = 0; index < 1_000; index += 1) {
        await recordActivity(tx, event());
      }
    });
    await until("the notice", () => notices.length > 0);
    await pause(100);
    expect(notices).toHaveLength(1);
  });
});

describe("what a listener is told", () => {
  it("is how many changes others made, and never their own", async () => {
    const blaise = await member(group, "Blaise");
    const mark = await markOf(owner.access);
    const page = await open(owner, mark, { beatMs: 60_000 });
    await listening();
    expect(page.counts()[0]).toBe(0);

    await spend(owner.access, group.ownerParticipantId);
    await pause(200);
    expect(page.counts().at(-1)).toBe(0);

    await spend(blaise.access, blaise.participantId);
    await until("the change", () => page.counts().at(-1) === 1);
    await spend(blaise.access, blaise.participantId);
    await until("the second change", () => page.counts().at(-1) === 2);

    // A count and nothing else: no name, no amount, no description.
    expect(page.text).toMatch(/^(?:data: \d+\n\n)+$/);
  });

  it("does not miss a change made between the render and the connection", async () => {
    const blaise = await member(group, "Blaise");
    const mark = await markOf(owner.access);
    await spend(blaise.access, blaise.participantId);

    const page = await open(owner, mark);
    expect(page.counts()[0]).toBe(1);
  });

  it("does not miss a change that was being written when the page was read", async () => {
    // Its row carries a moment before the page's, and it was not yet
    // committed: anything that compared times alone would call it seen.
    const blaise = await member(group, "Blaise");
    const mark = await getDb().transaction(async (tx) => {
      await recordActivity(tx, {
        groupId: group.groupId,
        action: "group.updated",
        entityType: "group",
        actorType: "user",
        actorUserId: blaise.actor.userId,
      });
      await pause(20);
      return markOf(owner.access);
    });
    const page = await open(owner, mark);
    expect(page.counts()[0]).toBe(1);
  });

  it("says nothing about what the page already shows", async () => {
    const blaise = await member(group, "Blaise");
    await spend(blaise.access, blaise.participantId);
    const page = await open(owner, await markOf(owner.access));
    expect(page.counts()[0]).toBe(0);
  });

  it("counts an entry that changed kind once, as Activity lists it", async () => {
    const blaise = await member(group, "Blaise");
    const id = await spend(blaise.access, blaise.participantId);
    const mark = await markOf(owner.access);
    await convertExpenseToSettlement(blaise.access, id, {
      fromParticipantId: blaise.participantId,
      toParticipantId: group.ownerParticipantId,
      amount: "3000",
      currency: "EUR",
      exchangeRate: "",
      settledOn: isoToday(),
      notes: "",
    });
    const page = await open(owner, mark);
    expect(page.counts()[0]).toBe(1);
  });

  it("counts a recurring rule where its row is, and not with the figures", async () => {
    const blaise = await member(group, "Blaise");
    const [all, money, transactions] = await Promise.all(
      (["all", "money", "transactions"] as const).map((scope) =>
        readGroupMark(owner.access, scope),
      ),
    );
    for (const action of [
      "recurring.created",
      "recurring.updated",
      "recurring.deleted",
      "recurring.restored",
    ] as const) {
      await recordActivity(getDb(), {
        groupId: group.groupId,
        action,
        entityType: "recurring_expense",
        actorType: "user",
        actorUserId: blaise.actor.userId,
      });
    }
    expect((await open(owner, all!)).counts()[0]).toBe(4);
    expect((await open(owner, transactions!)).counts()[0]).toBe(4);
    expect((await open(owner, money!)).counts()[0]).toBe(0);
  });

  it("leaves out, on a money screen, what only Activity shows", async () => {
    const blaise = await member(group, "Blaise");
    const money = await readGroupMark(owner.access, "money");
    const all = await markOf(owner.access);
    await recordActivity(getDb(), {
      groupId: group.groupId,
      action: "reminder.sent",
      entityType: "participant",
      actorType: "user",
      actorUserId: blaise.actor.userId,
    });
    expect((await open(owner, money!)).counts()[0]).toBe(0);
    expect((await open(owner, all)).counts()[0]).toBe(1);
  });

  it("reaches a guest, whose own changes are left out too", async () => {
    const grace = await guest(group, "Grace");
    const page = await open(grace, await markOf(grace.access), {
      beatMs: 60_000,
    });
    await listening();

    await spend(grace.access, grace.participantId);
    await pause(200);
    expect(page.counts().at(-1)).toBe(0);

    await spend(owner.access, group.ownerParticipantId);
    await until("the change", () => page.counts().at(-1) === 1);
  });

  it("is only ever about their own group", async () => {
    const page = await open(owner, await markOf(owner.access), {
      beatMs: 60_000,
    });
    await listening();
    const elsewhere = await createTestUser({ name: "Else" });
    const other = await createTestGroup(elsewhere);
    await spend(other.access, other.ownerParticipantId);
    await pause(200);
    expect(page.counts().at(-1)).toBe(0);
  });
});

describe("who may listen", () => {
  function request(
    held: Reader["held"],
    mark: string,
    groupId: string,
    more: Record<string, string> = {},
  ) {
    const cookies = [
      held.session && `${SESSION_COOKIE_NAME}=${held.session}`,
      held.guest && `${GUEST_COOKIE_NAME}=${held.guest}`,
    ].filter(Boolean);
    const controller = new AbortController();
    return {
      leave: () => controller.abort(),
      response: GET(
        new NextRequest(
          `http://localhost/api/groups/${groupId}/live?since=${mark}`,
          {
            headers: {
              ...more,
              ...(cookies.length ? { cookie: cookies.join("; ") } : {}),
            },
            signal: controller.signal,
          },
        ),
        { params: Promise.resolve({ groupId }) },
      ),
    };
  }

  it("opens a stream no proxy or compressor should hold back", async () => {
    const { response, leave } = request(
      owner.held,
      await markOf(owner.access),
      group.groupId,
    );
    const answer = await response;
    expect(answer.status).toBe(200);
    expect(answer.headers.get("content-type")).toMatch(/^text\/event-stream/);
    expect(answer.headers.get("cache-control")).toContain("no-transform");
    expect(answer.headers.get("cache-control")).toContain("no-store");
    expect(answer.headers.get("x-accel-buffering")).toBe("no");
    const page = hear(answer.body!);
    await until("the first message", () => page.counts().length === 1);
    leave();
    await until("the end", () => page.ended);
  });

  it("refuses a stranger as if the group did not exist, and nobody at all", async () => {
    const mark = await markOf(owner.access);
    const stranger = await createTestUser({ name: "Eve" });
    const { token } = await createSession(stranger.userId);
    expect(
      (await request({ session: token }, mark, group.groupId).response).status,
    ).toBe(404);
    expect((await request({}, mark, group.groupId).response).status).toBe(401);
    expect(
      (await request(owner.held, mark, "not-a-group").response).status,
    ).toBe(404);
  });

  it("refuses a mark it did not write", async () => {
    const reader = (await markOf(owner.access)).split(".").at(-1)!;
    for (const mark of [
      "",
      "yesterday",
      "1.2",
      "1.2.all",
      `1.-2.all.${reader}`,
      `1.2.everything.${reader}`,
    ]) {
      expect(
        (await request(owner.held, mark, group.groupId).response).status,
      ).toBe(400);
    }
  });

  it("does not say in the address whose page it is", async () => {
    // The mark is part of the stream's address, which every proxy logs.
    const grace = await guest(group, "Grace");
    expect(await markOf(owner.access)).not.toContain(owner.actor.userId);
    expect(await markOf(grace.access)).not.toContain(grace.participantId);
  });

  it("refuses a mark made for somebody else", async () => {
    // A guest's page, and the account they have since become in another tab:
    // what the guest did would be counted as somebody else's.
    const grace = await guest(group, "Grace");
    const mark = await markOf(grace.access);
    await spend(grace.access, grace.participantId);
    expect(
      (await request(owner.held, mark, group.groupId).response).status,
    ).toBe(400);
    const page = request(grace.held, mark, group.groupId);
    expect((await page.response).status).toBe(200);
    page.leave();
  });

  it("refuses an API key as documented, with a session beside it or without", async () => {
    const mark = await markOf(owner.access);
    const key = await createApiToken(owner.actor.userId, {
      name: "Script",
      scope: "write",
    });
    for (const [bearer, held] of [
      [key.token, {}],
      [key.token, owner.held],
      ["junk", {}],
      ["junk", owner.held],
    ] as const) {
      const { response } = request(held, mark, group.groupId, {
        authorization: `Bearer ${bearer}`,
      });
      const answer = await response;
      expect(answer.status).toBe(403);
      expect(await answer.json()).toMatchObject({
        error: expect.stringContaining("activity"),
      });
    }
  });

  it("refuses a guest whose link was revoked", async () => {
    const grace = await guest(group, "Grace");
    const mark = await markOf(grace.access);
    await revokeInvitation(owner.access, grace.participantId);
    expect(
      (await request(grace.held, mark, group.groupId).response).status,
    ).toBe(401);
  });

  it("stops telling somebody who is taken out of the group", async () => {
    const grace = await guest(group, "Grace");
    const page = await open(grace, await markOf(grace.access), {
      beatMs: 60_000,
    });
    await listening();
    await removeParticipant(owner.access, grace.participantId);
    await until("the end", () => page.ended);
    expect(page.counts().at(-1)).toBe(0);
  });

  it("stops within a beat of the link being revoked", async () => {
    const grace = await guest(group, "Grace");
    const page = await open(grace, await markOf(grace.access));
    await revokeInvitation(owner.access, grace.participantId);
    await until("the end", () => page.ended);
  });

  it("stops within a beat of the session ending", async () => {
    const page = await open(owner, await markOf(owner.access));
    await until("a second beat", () => page.counts().length > 1);
    await revokeSession(owner.held.session!);
    await until("the end", () => page.ended);
  });
});

describe("how much of the server a stream may hold", () => {
  it("ends after its lifetime, so the page asks again from the start", async () => {
    const page = await open(owner, await markOf(owner.access), {
      lifetimeMs: 100,
    });
    await until("the end", () => page.ended);
  });

  it("caps the streams of one person, and gives a place back", async () => {
    const mark = await markOf(owner.access);
    const pages = [];
    for (let index = 0; index < LIVE_LIMITS.perReader; index += 1) {
      pages.push(await open(owner, mark));
    }
    const input = {
      groupId: group.groupId,
      mark,
      held: owner.held,
      timing: QUICK,
    };
    expect(await openLiveStream(input)).toEqual({
      ok: false,
      reason: "tooMany",
    });

    // Somebody else is not affected.
    const blaise = await member(group, "Blaise");
    await open(blaise, await markOf(blaise.access));

    await pages[0]!.leave();
    const again = await openLiveStream(input);
    expect(again.ok).toBe(true);
  });

  it("caps the streams of the process", async () => {
    const mark = await markOf(owner.access);
    await open(owner, mark);
    expect(
      await openLiveStream({
        groupId: group.groupId,
        mark,
        held: owner.held,
        timing: QUICK,
        limits: { ...LIVE_LIMITS, perProcess: 1 },
      }),
    ).toEqual({ ok: false, reason: "busy" });
  });
});

describe("the one connection that listens", () => {
  it("is opened by the first stream, shared, and closed on shutdown", async () => {
    expect(await listeners()).toEqual([]);
    const mark = await markOf(owner.access);
    const page = await open(owner, mark);
    await open(owner, mark);
    await listening();
    expect(await listeners()).toHaveLength(1);

    await closeLiveStreams();
    await until("the page to be let go", () => page.ended);
    for (let attempt = 0; (await listeners()).length > 0; attempt += 1) {
      expect(attempt).toBeLessThan(100);
      await pause(20);
    }
  });

  it("opens no more in a process that is shutting down", async () => {
    const mark = await markOf(owner.access);
    const page = await open(owner, mark);
    await closeLiveStreams({ forGood: true });
    await until("the page to be let go", () => page.ended);
    expect(
      await openLiveStream({ groupId: group.groupId, mark, held: owner.held }),
    ).toEqual({ ok: false, reason: "busy" });
  });

  it("opens none after closing for good, though there never was one", async () => {
    globalThis.__balanciaLive = undefined;
    const mark = await markOf(owner.access);
    await closeLiveStreams({ forGood: true });
    expect(
      await openLiveStream({ groupId: group.groupId, mark, held: owner.held }),
    ).toEqual({ ok: false, reason: "busy" });
    expect(await listeners()).toEqual([]);
  });

  it("comes back after PostgreSQL drops it, and misses nothing meanwhile", async () => {
    const blaise = await member(group, "Blaise");
    const page = await open(owner, await markOf(owner.access), {
      beatMs: 60_000,
    });
    const first = await listening();
    await getPool().query("select pg_terminate_backend($1)", [first]);
    // Said while nobody is listening.
    await spend(blaise.access, blaise.participantId);

    await until("the missed change", () => page.counts().at(-1) === 1, 10_000);
    expect(await listening()).not.toBe(first);

    await spend(blaise.access, blaise.participantId);
    await until("a change since", () => page.counts().at(-1) === 2);
    expect(page.ended).toBe(false);
  });
});
