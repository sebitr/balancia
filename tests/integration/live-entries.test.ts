import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PUT } from "@/app/api/groups/[groupId]/live/entries/route";
import { getDb } from "@/lib/db/client";
import { groupMembers, liveEntries, participants } from "@/lib/db/schema";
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
import { createSession, SESSION_COOKIE_NAME } from "@/modules/auth/sessions";
import { createExpense } from "@/modules/expenses/service";
import { createInvitation, removeParticipant } from "@/modules/groups/service";
import {
  pruneLiveEntries,
  readLiveEntries,
  saveLiveEntry,
  setSharesLiveEntries,
} from "@/modules/live/entries";
import type { LiveEntry, LiveEntryInput } from "@/modules/live/entry-shape";
import { readGroupMark } from "@/modules/live/mark";
import { closeLiveStreams } from "@/modules/live/state";
import { openLiveStream, type LiveTiming } from "@/modules/live/streams";
import {
  addTestParticipant,
  createTestGroup,
  createTestUser,
  isoToday,
  type TestGroup,
} from "../helpers/factories";

/** What somebody is adding or editing, from their form to everybody else. */

const QUICK: LiveTiming = { beatMs: 200, coalesceMs: 20, lifetimeMs: 60_000 };

let ada: UserActor;
let group: TestGroup;
let grace: { actor: UserActor; access: GroupAccess; participantId: string };

beforeEach(async () => {
  ada = await createTestUser({ name: "Ada" });
  group = await createTestGroup(ada, { name: "Lisbon" });
  const actor = await createTestUser({ name: "Grace" });
  const participantId = await addTestParticipant(group.groupId, "Grace");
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
  grace = {
    actor,
    participantId,
    access: await authorizeGroup(actor, group.groupId),
  };
});

const adding = (
  over: Partial<Extract<LiveEntryInput, { state: "adding" }>> = {},
): LiveEntryInput => ({
  id: randomUUID(),
  seq: 1,
  state: "adding",
  details: {
    type: "expense",
    description: "Dinner at Ramiro",
    amount: "6400",
    currency: "EUR",
    category: "food_and_drink",
    payerIds: [grace.participantId],
    toId: null,
    splitMethod: "equal",
    includedIds: [grace.participantId, group.ownerParticipantId],
  },
  ...over,
});

const seenByAda = () => readLiveEntries(group.access);

const dinner = () =>
  createExpense(grace.access, {
    description: "Dinner at Ramiro",
    notes: "",
    category: "",
    amount: "6400",
    currency: "EUR",
    exchangeRate: "",
    expenseDate: isoToday(),
    payers: [{ participantId: grace.participantId, amount: "6400" }],
    splitMethod: "equal",
    splitEntries: [{ participantId: grace.participantId }],
  });

describe("an entry being added", () => {
  it("is seen by the others, by name, and not by whoever is adding it", async () => {
    await saveLiveEntry(grace.access, adding());
    expect(await seenByAda()).toEqual([
      expect.objectContaining({
        state: "adding",
        who: { id: grace.participantId, name: "Grace" },
        entityId: null,
        details: {
          type: "expense",
          description: "Dinner at Ramiro",
          amount: "6400",
          currency: "EUR",
          category: "food_and_drink",
          payers: [{ id: grace.participantId, name: "Grace" }],
          to: null,
          splitMethod: "equal",
          included: [
            { id: group.ownerParticipantId, name: "Ada" },
            { id: grace.participantId, name: "Grace" },
          ],
          everyone: true,
        },
      }),
    ]);
    const [entry] = await seenByAda();
    expect(entry!.ttl).toBeGreaterThan(50);
    expect(entry!.ttl).toBeLessThanOrEqual(60);
    expect(await readLiveEntries(grace.access)).toEqual([]);
  });

  it("is only a name until there is something to show", async () => {
    await saveLiveEntry(grace.access, adding({ details: null }));
    expect(await seenByAda()).toMatchObject([
      { who: { name: "Grace" }, details: null },
    ]);
  });

  it("keeps to the group it is in", async () => {
    await saveLiveEntry(grace.access, adding());
    const other = await createTestGroup(ada, { name: "Oslo" });
    expect(await readLiveEntries(other.access)).toEqual([]);
  });

  it("names nobody who is not in the group", async () => {
    const elsewhere = await createTestGroup(ada, { name: "Oslo" });
    const entry = adding();
    if (entry.state !== "adding" || !entry.details) throw new Error();
    entry.details.payerIds = [elsewhere.ownerParticipantId];
    entry.details.toId = elsewhere.ownerParticipantId;
    entry.details.includedIds = [randomUUID(), grace.participantId];
    await saveLiveEntry(grace.access, entry);
    expect((await seenByAda())[0]!.details).toMatchObject({
      payers: [],
      to: null,
      included: [{ id: grace.participantId, name: "Grace" }],
      everyone: false,
    });
  });

  it("goes when the form closes, with everything it said", async () => {
    const open = adding();
    await saveLiveEntry(grace.access, open);
    await saveLiveEntry(grace.access, { id: open.id, seq: 2, state: "ended" });
    expect(await seenByAda()).toEqual([]);
    const [row] = await getDb().select().from(liveEntries);
    expect(row!.details).toBeNull();
  });

  it("does not come back because an older word arrived late", async () => {
    const open = adding({ seq: 3 });
    await saveLiveEntry(grace.access, { id: open.id, seq: 4, state: "ended" });
    await saveLiveEntry(grace.access, open);
    expect(await seenByAda()).toEqual([]);
  });

  it("goes by itself when the form has not spoken for a minute", async () => {
    await saveLiveEntry(grace.access, adding());
    await getDb()
      .update(liveEntries)
      .set({ expiresAt: sql`now() - interval '1 second'` });
    expect(await seenByAda()).toEqual([]);
    // And is not kept: whoever writes next takes it away, or the sweep does.
    expect(await pruneLiveEntries()).toBe(1);
    expect(await getDb().select().from(liveEntries)).toEqual([]);
  });

  it("goes with the person", async () => {
    await saveLiveEntry(grace.access, adding());
    await removeParticipant(group.access, grace.participantId);
    expect(await seenByAda()).toEqual([]);
  });

  it("cannot be changed by anybody else", async () => {
    const open = adding();
    await saveLiveEntry(grace.access, open);
    await saveLiveEntry(group.access, { id: open.id, seq: 9, state: "ended" });
    expect(await seenByAda()).toHaveLength(1);
  });
});

describe("an entry being edited", () => {
  it("says which one, and nothing about what is changing", async () => {
    const expenseId = await dinner();
    await saveLiveEntry(grace.access, {
      id: randomUUID(),
      seq: 1,
      state: "editing",
      entity: "expense",
      entityId: expenseId,
    });
    expect(await seenByAda()).toMatchObject([
      {
        state: "editing",
        entity: "expense",
        entityId: expenseId,
        details: null,
      },
    ]);
  });
});

describe("an entry that was saved", () => {
  it("says so, and still says what it was", async () => {
    const open = adding();
    await saveLiveEntry(grace.access, open);
    const expenseId = await dinner();
    await saveLiveEntry(grace.access, {
      id: open.id,
      seq: 2,
      state: "saved",
      entity: "expense",
      entityId: expenseId,
    });
    expect(await seenByAda()).toMatchObject([
      {
        state: "saved",
        entityId: expenseId,
        details: { description: "Dinner at Ramiro" },
      },
    ]);
  });

  it("is only believed of an entry this group has", async () => {
    const open = adding();
    await saveLiveEntry(grace.access, open);
    await saveLiveEntry(grace.access, {
      id: open.id,
      seq: 2,
      state: "saved",
      entity: "expense",
      entityId: randomUUID(),
    });
    expect(await seenByAda()).toEqual([]);
  });
});

describe("somebody who does not share it", () => {
  it("is not seen, from the moment the switch is off", async () => {
    await saveLiveEntry(grace.access, adding());
    await setSharesLiveEntries(grace.actor.userId, false);
    expect(await seenByAda()).toEqual([]);
    await saveLiveEntry(grace.access, adding());
    expect(await getDb().select().from(liveEntries)).toEqual([]);
    await setSharesLiveEntries(grace.actor.userId, true);
    await saveLiveEntry(grace.access, adding());
    expect(await seenByAda()).toHaveLength(1);
  });
});

/** A form speaking over the wire, as whoever holds `cookie`. */
function put(
  body: unknown,
  headers: Record<string, string>,
  groupId = group.groupId,
) {
  return PUT(
    new NextRequest(
      `http://localhost:3000/api/groups/${groupId}/live/entries`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
      },
    ),
    { params: Promise.resolve({ groupId }) },
  );
}
const signedIn = async (actor: UserActor) => ({
  cookie: `${SESSION_COOKIE_NAME}=${(await createSession(actor.userId)).token}`,
});

describe("the door it comes in by", () => {
  it("takes a member's word", async () => {
    const answer = await put(adding(), await signedIn(grace.actor));
    expect(answer.status).toBe(204);
    expect(await seenByAda()).toHaveLength(1);
  });

  it("takes a guest's", async () => {
    const participantId = await addTestParticipant(group.groupId, "Blaise");
    const invitation = await createInvitation(group.access, { participantId });
    const redeemed = await redeemInvitation(invitation.token);
    if (!(await resolveGuestSession(redeemed.token))) throw new Error();
    const answer = await put(adding(), {
      cookie: `${GUEST_COOKIE_NAME}=${encodeURIComponent(serializeGuestCookie([redeemed.token]))}`,
    });
    expect(answer.status).toBe(204);
    expect(await seenByAda()).toMatchObject([{ who: { name: "Blaise" } }]);
  });

  it("is shut to strangers, to nobody and to API keys", async () => {
    const stranger = await createTestUser({ name: "Mallory" });
    expect((await put(adding(), await signedIn(stranger))).status).toBe(404);
    expect((await put(adding(), {})).status).toBe(401);
    const withKey = await put(adding(), {
      ...(await signedIn(grace.actor)),
      authorization: "Bearer blnc_nothing",
    });
    expect(withKey.status).toBe(403);
    expect(await getDb().select().from(liveEntries)).toEqual([]);
  });

  it("refuses what no form says", async () => {
    const cookies = await signedIn(grace.actor);
    for (const body of [
      null,
      {},
      { ...adding(), id: "x" },
      { ...adding(), state: "typing" },
      { id: randomUUID(), seq: 1, state: "editing" },
      {
        ...adding(),
        details: {
          ...(adding() as { details: object }).details,
          amount: "6.40",
        },
      },
    ]) {
      expect((await put(body, cookies)).status).toBeGreaterThanOrEqual(400);
    }
    expect((await put(adding(), cookies, "nowhere")).status).toBe(404);
  });
});

describe("the stream the others hold", () => {
  afterEach(() => closeLiveStreams());

  /** Every `entries` message, parsed, and every count. */
  async function listen(mark: string | null) {
    const opened = await openLiveStream({
      groupId: group.groupId,
      mark,
      held: { session: (await createSession(ada.userId)).token },
      timing: QUICK,
    });
    if (!opened.ok) throw new Error(opened.reason);
    const heard = { entries: [] as LiveEntry[][], counts: [] as number[] };
    const reader = opened.body.getReader();
    const decoder = new TextDecoder();
    void (async () => {
      let text = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        text += decoder.decode(value, { stream: true });
        const messages = text.split("\n\n");
        text = messages.pop()!;
        for (const message of messages) {
          const data = /^data: (.*)$/m.exec(message)?.[1];
          if (message.startsWith("event: entries")) {
            heard.entries.push(JSON.parse(data!) as LiveEntry[]);
          } else if (data && !message.startsWith("event: ")) {
            heard.counts.push(Number(data));
          }
        }
      }
    })();
    return heard;
  }

  it("tells them when somebody starts, changes it and stops", async () => {
    const heard = await listen(await readGroupMark(group.access, "money"));
    const open = adding({ details: null });
    await saveLiveEntry(grace.access, open);
    await expect
      .poll(() => heard.entries.at(-1), { timeout: 5_000 })
      .toMatchObject([{ id: open.id, details: null }]);
    await saveLiveEntry(grace.access, adding({ id: open.id, seq: 2 }));
    await expect
      .poll(() => heard.entries.at(-1), { timeout: 5_000 })
      .toMatchObject([{ details: { description: "Dinner at Ramiro" } }]);
    await saveLiveEntry(grace.access, { id: open.id, seq: 3, state: "ended" });
    await expect
      .poll(() => heard.entries.at(-1), { timeout: 5_000 })
      .toEqual([]);
    // Nothing was saved, so there is nothing to offer.
    expect(new Set(heard.counts)).toEqual(new Set([0]));
  });

  it("tells a page that opens in the middle of it at once", async () => {
    await saveLiveEntry(grace.access, adding());
    const heard = await listen(await readGroupMark(group.access, "money"));
    await expect.poll(() => heard.entries.length).toBeGreaterThan(0);
    expect(heard.entries[0]).toHaveLength(1);
  });

  it("speaks of nothing but entries to a screen that has no mark", async () => {
    const heard = await listen(null);
    await dinner();
    await saveLiveEntry(grace.access, adding());
    await expect
      .poll(() => heard.entries.at(-1), { timeout: 5_000 })
      .toHaveLength(1);
    expect(heard.counts).toEqual([]);
  });

  it("does not repeat that nobody is adding anything", async () => {
    const heard = await listen(await readGroupMark(group.access, "money"));
    await expect
      .poll(() => heard.counts.length, { timeout: 5_000 })
      .toBeGreaterThan(3);
    expect(heard.entries).toEqual([]);
  });
});
