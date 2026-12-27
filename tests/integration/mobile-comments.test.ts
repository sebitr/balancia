import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import {
  expenseComments,
  groupMembers,
  notifications,
  participants,
} from "@/lib/db/schema";
import {
  redeemInvitation,
  resolveGuestSession,
} from "@/lib/security/guest-session";
import {
  authorizeGroup,
  type GroupAccess,
  type GuestActor,
  type UserActor,
} from "@/lib/security/authorization";
import { createApiToken } from "@/modules/api-tokens/service";
import { MAX_COMMENTS } from "@/modules/comments/service";
import { KEPT_LENGTH, type CommentView } from "@/modules/comments/types";
import { expenseInputSchema } from "@/modules/expenses/schemas";
import { createExpense } from "@/modules/expenses/service";
import { createInvitation, setGroupArchived } from "@/modules/groups/service";
import { countChangesSince, parseGroupMark } from "@/modules/live/mark";
import {
  addTestParticipant,
  createTestGroup,
  createTestUser,
  isoToday,
} from "../helpers/factories";

/**
 * Comments, and what goes with them, for a client that cannot run a Server
 * Action. What a comment may do is `comments.test.ts`'s; here is what the
 * routes answer: the shape, the status of each refusal, and who is let in.
 */

const cookieActor = vi.hoisted(() => ({
  value: null as UserActor | GuestActor | null,
}));

vi.mock("@/lib/security/actor", () => ({
  getCurrentUser: async () =>
    cookieActor.value?.kind === "user" ? cookieActor.value : null,
  getCurrentActor: async () => cookieActor.value,
  getClientIp: async () => "127.0.0.1",
}));

const commentsRoute =
  await import("@/app/api/groups/[groupId]/expenses/[expenseId]/comments/route");
const commentRoute =
  await import("@/app/api/groups/[groupId]/expenses/[expenseId]/comments/[commentId]/route");
const restoreRoute =
  await import("@/app/api/groups/[groupId]/expenses/[expenseId]/comments/[commentId]/restore/route");
const reactionRoute =
  await import("@/app/api/groups/[groupId]/expenses/[expenseId]/comments/[commentId]/reaction/route");
const seenRoute =
  await import("@/app/api/groups/[groupId]/expenses/[expenseId]/comments/seen/route");
const groupRoute = await import("@/app/api/groups/[groupId]/route");
const profileRoute = await import("@/app/api/profile/route");
const notificationsRoute = await import("@/app/api/notifications/route");

type Handler = (request: Request, context: never) => Promise<Response>;

interface Sent {
  readonly body?: unknown;
  readonly key?: string;
  readonly path?: string;
  readonly params?: Record<string, string>;
}

/** One request, as whoever is signed in or as the holder of a key. */
async function call(
  handler: Handler,
  method: string,
  as: UserActor | GuestActor | null,
  { body, key, path = "/api/x", params = {} }: Sent = {},
) {
  cookieActor.value = as;
  const response = await handler(
    new Request(`http://localhost${path}`, {
      method,
      headers: key ? { Authorization: `Bearer ${key}` } : {},
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    { params: Promise.resolve(params) } as never,
  );
  return { status: response.status, body: await response.json() };
}

async function join(groupId: string, user: UserActor): Promise<GroupAccess> {
  const participantId = await addTestParticipant(groupId, user.name);
  const db = getDb();
  await db
    .update(participants)
    .set({ userId: user.userId })
    .where(eq(participants.id, participantId));
  await db
    .insert(groupMembers)
    .values({ groupId, userId: user.userId, participantId, role: "member" });
  return authorizeGroup(user, groupId);
}

async function hotel() {
  const ada = await createTestUser({ name: "Ada" });
  const grace = await createTestUser({ name: "Grace" });
  const group = await createTestGroup(ada, { name: "Lisbon" });
  const graceAccess = await join(group.groupId, grace);
  const expenseId = await createExpense(
    group.access,
    expenseInputSchema.parse({
      description: "Hotel",
      amount: "24000",
      currency: "EUR",
      expenseDate: isoToday(),
      payers: [{ participantId: group.ownerParticipantId, amount: "24000" }],
      splitMethod: "equal",
      splitEntries: [group.ownerParticipantId, graceAccess.participantId!].map(
        (participantId) => ({ participantId }),
      ),
    }),
  );
  await getDb().delete(notifications);
  const entry = { groupId: group.groupId, expenseId };
  return {
    ada,
    grace,
    entry,
    adaAccess: group.access,
    graceAccess,
    say: (
      as: UserActor | GuestActor,
      body: string,
      more: { id?: string; replyToId?: string } = {},
    ) =>
      call(commentsRoute.POST, "POST", as, {
        params: entry,
        body: { id: randomUUID(), body, ...more },
      }),
    read: (as: UserActor | GuestActor) =>
      call(commentsRoute.GET, "GET", as, { params: entry }),
  };
}

let f: Awaited<ReturnType<typeof hotel>>;
beforeEach(async () => {
  f = await hotel();
});

/** Everything that writes to a comment, with a body each would take. */
const WRITES: [string, Handler, string, unknown][] = [
  ["edit", commentRoute.PATCH, "PATCH", { body: "Changed" }],
  ["delete", commentRoute.DELETE, "DELETE", undefined],
  ["restore", restoreRoute.POST, "POST", undefined],
  ["react to", reactionRoute.PUT, "PUT", { emoji: "👍", on: true }],
];

describe("writing a comment over the mobile API", () => {
  it("answers each write with the comments as they stand", async () => {
    const id = randomUUID();
    const added = await f.say(f.grace, "  Both nights?  ", { id });
    expect(added).toMatchObject({
      status: 201,
      body: {
        writable: true,
        comments: [{ id, body: "Both nights?", mine: true, edited: false }],
      },
    });

    const answered = await f.say(
      f.ada,
      `<@${f.graceAccess.participantId}> yes`,
      {
        replyToId: id,
      },
    );
    expect(answered.body.comments).toMatchObject([
      { id, mine: false, canDelete: true },
      { replyTo: { id }, mentions: [{ name: "Grace", me: false }] },
    ]);

    const params = { ...f.entry, commentId: id };
    const edited = await call(commentRoute.PATCH, "PATCH", f.grace, {
      params,
      body: { body: "One night?" },
    });
    expect(edited).toMatchObject({ status: 200, body: { writable: true } });
    expect(edited.body.comments[0]).toMatchObject({
      body: "One night?",
      edited: true,
    });

    const react = (on: boolean) =>
      call(reactionRoute.PUT, "PUT", f.ada, {
        params,
        body: { emoji: "👍", on },
      });
    // Said and not toggled: twice is once.
    await react(true);
    expect((await react(true)).body.comments[0].reactions).toEqual([
      { emoji: "👍", mine: true, names: ["Ada"] },
    ]);
    expect((await react(false)).body.comments[0].reactions).toEqual([]);

    const ids = (answer: { body: { comments: CommentView[] } }) =>
      answer.body.comments.map((comment) => comment.id);
    const deleted = await call(commentRoute.DELETE, "DELETE", f.grace, {
      params,
    });
    expect(ids(deleted)).not.toContain(id);
    const restored = await call(restoreRoute.POST, "POST", f.grace, { params });
    expect(ids(restored)).toContain(id);
  });

  it("answers a send repeated under one id the same, and adds one", async () => {
    const id = randomUUID();
    await f.say(f.grace, "Hello", { id });
    const again = await f.say(f.grace, "Hello", { id });
    expect(again.status).toBe(201);
    expect(again.body.comments).toHaveLength(1);
  });

  it("lets a guest write, and mark what they read as seen", async () => {
    const seatId = await addTestParticipant(f.entry.groupId, "Ben");
    const link = await createInvitation(f.adaAccess, { participantId: seatId });
    const { token } = await redeemInvitation(link.token);
    const guest: GuestActor = {
      kind: "guest",
      ...(await resolveGuestSession(token))!,
    };

    expect(await f.say(guest, "I left on Friday.")).toMatchObject({
      status: 201,
      body: { writable: true, comments: [{ mine: true }] },
    });
    expect(
      await call(seenRoute.POST, "POST", guest, { params: f.entry }),
    ).toEqual({ status: 200, body: { ok: true } });
  });
});

describe("who may, and what they are told", () => {
  it("refuses to change what somebody else wrote, with its code", async () => {
    const id = randomUUID();
    await f.say(f.ada, "Mine", { id });
    const params = { ...f.entry, commentId: id };
    const refused = { status: 403, body: { code: "notYourComment" } };
    expect(
      await call(commentRoute.PATCH, "PATCH", f.grace, {
        params,
        body: { body: "Hers" },
      }),
    ).toMatchObject(refused);
    expect(
      await call(commentRoute.DELETE, "DELETE", f.grace, { params }),
    ).toMatchObject(refused);
  });

  it("answers 409 on an entry that holds no more", async () => {
    await getDb()
      .insert(expenseComments)
      .values(
        Array.from({ length: MAX_COMMENTS }, () => ({
          id: randomUUID(),
          ...f.entry,
          authorParticipantId: f.adaAccess.participantId,
          body: "x",
        })),
      );
    expect(await f.say(f.grace, "One more")).toMatchObject({
      status: 409,
      body: { code: "tooManyComments" },
    });
  });

  it.each(WRITES)(
    "answers 404 to an outsider who would %s one, and to an id that is not there",
    async (_what, handler, method, body) => {
      const id = randomUUID();
      await f.say(f.ada, "Private", { id });
      const outsider = await createTestUser({ name: "Mallory" });
      const missing = { status: 404, body: { error: "Not found." } };
      const send = (as: UserActor, commentId: string) =>
        call(handler, method, as, { params: { ...f.entry, commentId }, body });

      expect(await send(outsider, id)).toEqual(missing);
      expect(await send(f.ada, randomUUID())).toEqual(missing);
      expect(await send(f.ada, "nope")).toEqual(missing);
    },
  );

  it("reads an archived group and writes nothing in it", async () => {
    const id = randomUUID();
    await f.say(f.ada, "Before", { id });
    await setGroupArchived(f.adaAccess, true);

    expect(await f.read(f.ada)).toMatchObject({
      status: 200,
      body: { writable: false, comments: [{ id }] },
    });
    const archived = { status: 409, body: { code: "groupArchived" } };
    expect(await f.say(f.ada, "After")).toMatchObject(archived);
    for (const [, handler, method, body] of WRITES) {
      expect(
        await call(handler, method, f.ada, {
          params: { ...f.entry, commentId: id },
          body,
        }),
      ).toMatchObject(archived);
    }
    // What is on screen is still read.
    expect(
      await call(seenRoute.POST, "POST", f.ada, { params: f.entry }),
    ).toMatchObject({ status: 200 });
  });

  it("refuses an API key everywhere, and says why", async () => {
    const id = randomUUID();
    await f.say(f.ada, "Hello", { id });
    const { token: key } = await createApiToken(f.ada.userId, {
      name: "Shortcut",
      scope: "write",
    });
    const params = { ...f.entry, commentId: id };
    for (const [handler, method, body] of [
      [commentsRoute.GET, "GET"],
      [commentsRoute.POST, "POST", { id: randomUUID(), body: "Hi" }],
      [seenRoute.POST, "POST"],
      ...WRITES.map(
        ([, handler, method, body]) => [handler, method, body] as const,
      ),
    ] as readonly (readonly [Handler, string, unknown?])[]) {
      // The session riding along changes nothing.
      const { status } = await call(handler, method, f.ada, {
        params,
        body: method === "GET" ? undefined : body,
        key,
      });
      expect(status).toBe(403);
    }
    expect((await f.read(f.ada)).body.comments).toHaveLength(1);
  });

  it.each([
    ["nothing in it", { body: "   " }],
    ["more than it can hold", { body: "x".repeat(KEPT_LENGTH + 1) }],
    ["no text at all", {}],
  ])("answers 422 to a comment with %s", async (_what, sent) => {
    const id = randomUUID();
    expect(
      await call(commentsRoute.POST, "POST", f.ada, {
        params: f.entry,
        body: { id, ...sent },
      }),
    ).toMatchObject({ status: 422 });
  });

  it("answers 422 to a reaction that is not one of the twelve, and 400 to no JSON", async () => {
    const id = randomUUID();
    await f.say(f.ada, "Hello", { id });
    const params = { ...f.entry, commentId: id };
    expect(
      await call(reactionRoute.PUT, "PUT", f.ada, {
        params,
        body: { emoji: "💩", on: true },
      }),
    ).toEqual({ status: 422, body: { error: "Unknown reaction." } });
    expect(
      await call(reactionRoute.PUT, "PUT", f.ada, { params }),
    ).toMatchObject({ status: 400 });
  });
});

describe("the inbox of a client that knows comments", () => {
  const inbox = (as: UserActor, query = "") =>
    call(notificationsRoute.GET as Handler, "GET", as, {
      path: `/api/notifications${query}`,
    });

  it("gives them to whoever asks, and nothing new to whoever does not", async () => {
    const id = randomUUID();
    await f.say(f.grace, `<@${f.adaAccess.participantId}> look`, { id });

    expect((await inbox(f.ada)).body).toEqual({ notifications: [], unread: 0 });
    expect((await inbox(f.ada, "?include=other")).body.unread).toBe(0);
    expect((await inbox(f.ada, "?include=comments")).body).toMatchObject({
      unread: 1,
      notifications: [
        {
          type: "comment.mentioned",
          category: "comments",
          groupId: f.entry.groupId,
          entityType: "comment",
          entityId: id,
          actorLabel: "Grace",
          payload: {
            kind: "comment",
            groupName: "Lisbon",
            expenseId: f.entry.expenseId,
            description: "Hotel",
          },
          readAt: null,
        },
      ],
    });

    await call(seenRoute.POST, "POST", f.ada, { params: f.entry });
    expect((await inbox(f.ada, "?include=comments")).body.unread).toBe(0);
  });
});

describe("the mark a group is read with", () => {
  const readGroup = (as: UserActor, key?: string) =>
    call(groupRoute.GET, "GET", as, {
      params: { groupId: f.entry.groupId },
      key,
    });

  it("counts what others did after the read, and nothing before it", async () => {
    const { body } = await readGroup(f.grace);
    const mark = parseGroupMark(body.liveMark);
    expect(mark).toMatchObject({ scope: "all" });
    expect(await countChangesSince(f.graceAccess, mark!)).toBe(0);

    await setGroupArchived(f.adaAccess, true);
    expect(await countChangesSince(f.graceAccess, mark!)).toBe(1);
  });

  it("is null for a key, which has no stream to give it to", async () => {
    const { token } = await createApiToken(f.ada.userId, {
      name: "Script",
      scope: "read",
    });
    expect(await readGroup(f.ada, token)).toMatchObject({
      status: 200,
      body: { liveMark: null, role: "owner" },
    });
  });
});

describe("whether an account shows what it is adding", () => {
  const profile = async () =>
    (await call(profileRoute.GET as Handler, "GET", f.ada)).body.profile;
  const save = (body: unknown) =>
    call(profileRoute.PATCH as Handler, "PATCH", f.ada, { body });

  it("is read and written with the other preferences", async () => {
    expect(await profile()).toMatchObject({ sharesLiveEntries: true });
    expect(await save({ sharesLiveEntries: false })).toMatchObject({
      status: 200,
    });
    // Left out, it stays as it is.
    await save({ name: "Ada L." });
    expect(await profile()).toMatchObject({ sharesLiveEntries: false });
    expect(await save({ sharesLiveEntries: "yes" })).toMatchObject({
      status: 422,
    });
  });
});
