import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import {
  activityEvents,
  expenseComments,
  groupMembers,
  groups,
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
  type UserActor,
} from "@/lib/security/authorization";
import {
  addComment,
  countComments,
  deleteComment,
  editComment,
  listComments,
  markCommentsSeen,
  MAX_COMMENTS,
  pruneDeletedComments,
  restoreComment,
  setReaction,
} from "@/modules/comments/service";
import { deleteExpense, createExpense } from "@/modules/expenses/service";
import { expenseInputSchema } from "@/modules/expenses/schemas";
import {
  startMergeAsOwner,
  acceptMerge,
  undoMerge,
} from "@/modules/groups/merge";
import { createInvitation } from "@/modules/groups/service";
import {
  savePreferences,
  setGroupMuted,
} from "@/modules/notifications/service";
import {
  addTestParticipant,
  createTestGroup,
  createTestUser,
  isoToday,
} from "../helpers/factories";

/**
 * Comments on an expense: who may say something, who may take it back, and
 * who hears about it.
 */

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

async function flat() {
  const ada = await createTestUser({ name: "Ada" });
  const grace = await createTestUser({ name: "Grace" });
  const blaise = await createTestUser({ name: "Blaise" });
  const group = await createTestGroup(ada, { name: "Lisbon" });
  const graceAccess = await join(group.groupId, grace);
  const blaiseAccess = await join(group.groupId, blaise);
  const spend = (names: string[]) =>
    createExpense(
      group.access,
      expenseInputSchema.parse({
        description: "Hotel",
        amount: "24000",
        currency: "EUR",
        expenseDate: isoToday(),
        payers: [{ participantId: group.ownerParticipantId, amount: "24000" }],
        splitMethod: "equal",
        splitEntries: names.map((participantId) => ({ participantId })),
      }),
    );
  // Ada and Grace are in it. Blaise is only in the group.
  const expenseId = await spend([
    group.ownerParticipantId,
    graceAccess.participantId!,
  ]);
  await getDb().delete(notifications);
  return {
    groupId: group.groupId,
    expenseId,
    spend,
    ada: group.access,
    grace: graceAccess,
    blaise: blaiseAccess,
  };
}

type Flat = Awaited<ReturnType<typeof flat>>;

async function say(
  access: GroupAccess,
  expenseId: string,
  body: string,
  replyToId?: string,
) {
  const id = randomUUID();
  await addComment(access, expenseId, { id, body, replyToId });
  return id;
}

async function guestOf(invitation: string): Promise<GroupAccess> {
  const { token } = await redeemInvitation(invitation);
  const session = await resolveGuestSession(token);
  if (!session) throw new Error("Expected a live guest session");
  return authorizeGroup({ kind: "guest", ...session }, session.groupId);
}

const at = (access: GroupAccess) => `<@${access.participantId}>`;

/** Who was told what, as "Grace: comment.created". */
async function told(f: Flat): Promise<string[]> {
  const rows = await getDb()
    .select({ name: participants.displayName, type: notifications.type })
    .from(notifications)
    .innerJoin(
      participants,
      and(
        eq(participants.userId, notifications.userId),
        eq(participants.groupId, f.groupId),
      ),
    )
    .where(eq(notifications.groupId, f.groupId));
  return rows.map((row) => `${row.name}: ${row.type}`).sort();
}

let f: Flat;
beforeEach(async () => {
  f = await flat();
});

describe("writing", () => {
  it("shows what was said, oldest first, and whose it is", async () => {
    await say(f.grace, f.expenseId, "Both nights?");
    await say(f.ada, f.expenseId, "Yes.");

    const seen = await listComments(f.ada, f.expenseId);
    expect(
      seen.map(({ body, author, mine }) => [body, author?.name, mine]),
    ).toEqual([
      ["Both nights?", "Grace", false],
      ["Yes.", "Ada", true],
    ]);
  });

  it("is open to a guest, whose words they are after leaving the link", async () => {
    const seatId = await addTestParticipant(f.groupId, "Ben");
    const link = await createInvitation(f.ada, { participantId: seatId });
    const guest = await guestOf(link.token);

    await say(guest, f.expenseId, "I left on Friday.");
    expect(await listComments(guest, f.expenseId)).toMatchObject([
      { mine: true, author: { name: "Ben" } },
    ]);
    expect(await listComments(f.ada, f.expenseId)).toMatchObject([
      { mine: false, author: { name: "Ben" } },
    ]);
  });

  it("adds nothing when the same send arrives twice", async () => {
    const id = randomUUID();
    await addComment(f.grace, f.expenseId, { id, body: "Hello" });
    await addComment(f.grace, f.expenseId, { id, body: "Hello" });
    expect(await listComments(f.ada, f.expenseId)).toHaveLength(1);
    expect(await told(f)).toEqual(["Ada: comment.created"]);
  });

  it("does not take somebody else's id for its own", async () => {
    const id = await say(f.grace, f.expenseId, "Mine");
    await expect(
      addComment(f.blaise, f.expenseId, { id, body: "Not yours" }),
    ).rejects.toMatchObject({ code: "notInGroup" });
  });

  it("leaves the balances and Activity alone", async () => {
    const before = await getDb().select().from(activityEvents);
    await say(f.grace, f.expenseId, "Hello");
    expect(await getDb().select().from(activityEvents)).toHaveLength(
      before.length,
    );
  });

  it("stops at the most one entry can hold", async () => {
    await getDb()
      .insert(expenseComments)
      .values(
        Array.from({ length: MAX_COMMENTS }, () => ({
          id: randomUUID(),
          groupId: f.groupId,
          expenseId: f.expenseId,
          authorParticipantId: f.ada.participantId,
          body: "x",
        })),
      );
    await expect(say(f.grace, f.expenseId, "One more")).rejects.toMatchObject({
      code: "tooManyComments",
    });
  });

  it("is refused on a deleted entry, and hides what was said there", async () => {
    await say(f.grace, f.expenseId, "Hello");
    await deleteExpense(f.ada, f.expenseId);
    await expect(
      say(f.grace, f.expenseId, "Still here?"),
    ).rejects.toMatchObject({ code: "notInGroup" });
    await expect(listComments(f.ada, f.expenseId)).rejects.toMatchObject({
      code: "notInGroup",
    });
  });
});

describe("between groups", () => {
  it("gives nothing away and changes nothing", async () => {
    const id = await say(f.grace, f.expenseId, "Private");
    const other = await flat();
    const refused = { code: "notInGroup" };
    const stranger = other.ada;

    await expect(listComments(stranger, f.expenseId)).rejects.toMatchObject(
      refused,
    );
    await expect(say(stranger, f.expenseId, "Hi")).rejects.toMatchObject(
      refused,
    );
    await expect(deleteComment(stranger, id)).rejects.toMatchObject(refused);
    await expect(restoreComment(stranger, id)).rejects.toMatchObject(refused);
    await expect(
      setReaction(stranger, id, { emoji: "👍", on: true }),
    ).rejects.toMatchObject(refused);
    // Nor can a reply point into it.
    await expect(
      say(stranger, other.expenseId, "Quoting you", id),
    ).rejects.toMatchObject(refused);
  });

  it("tells nobody outside the group, whoever is named", async () => {
    const other = await flat();
    await say(f.grace, f.expenseId, `${at(other.blaise)} look`);
    expect(await told(other)).toEqual([]);
    expect(await listComments(f.ada, f.expenseId)).toMatchObject([
      { mentions: [] },
    ]);
  });
});

describe("changing", () => {
  it("lets the author edit, and says so", async () => {
    const id = await say(f.grace, f.expenseId, "Bothe nights?");
    await editComment(f.grace, id, "Both nights?");
    expect(await listComments(f.ada, f.expenseId)).toMatchObject([
      { body: "Both nights?", edited: true },
    ]);
  });

  it("lets nobody else edit, the owner included", async () => {
    const id = await say(f.grace, f.expenseId, "Both nights?");
    await expect(editComment(f.ada, id, "No")).rejects.toMatchObject({
      code: "notYourComment",
    });
  });

  it("lets the author and the group's owner delete, and nobody else", async () => {
    const mine = await say(f.grace, f.expenseId, "One");
    const other = await say(f.grace, f.expenseId, "Two");
    await expect(deleteComment(f.blaise, mine)).rejects.toMatchObject({
      code: "notYourComment",
    });
    const seen = await listComments(f.blaise, f.expenseId);
    expect(seen.map((one) => one.canDelete)).toEqual([false, false]);

    await deleteComment(f.grace, mine);
    await deleteComment(f.ada, other);
    expect(await listComments(f.ada, f.expenseId)).toEqual([]);
  });

  it("is counted while it stands, and only from its own group", async () => {
    const id = await say(f.grace, f.expenseId, "One");
    await say(f.ada, f.expenseId, "Two");
    expect(await countComments(f.ada.groupId, f.expenseId)).toBe(2);
    await deleteComment(f.grace, id);
    expect(await countComments(f.ada.groupId, f.expenseId)).toBe(1);
    const other = await flat();
    expect(await countComments(other.ada.groupId, f.expenseId)).toBe(0);
  });

  it("comes back with Undo, reactions and all", async () => {
    const id = await say(f.grace, f.expenseId, "One");
    await setReaction(f.ada, id, { emoji: "👍", on: true });
    await deleteComment(f.grace, id);
    await restoreComment(f.grace, id);
    expect(await listComments(f.ada, f.expenseId)).toMatchObject([
      { body: "One", reactions: [{ emoji: "👍", mine: true, names: ["Ada"] }] },
    ]);
  });

  it("does not let the author bring back what the owner took down", async () => {
    const id = await say(f.grace, f.expenseId, "Rude");
    await deleteComment(f.ada, id);
    await expect(restoreComment(f.grace, id)).rejects.toMatchObject({
      code: "notYourComment",
    });
    await restoreComment(f.ada, id);
    expect(await listComments(f.ada, f.expenseId)).toHaveLength(1);
  });

  it("is removed for good after thirty days, and not before", async () => {
    const id = await say(f.grace, f.expenseId, "One");
    await say(f.ada, f.expenseId, "Two", id);
    await deleteComment(f.grace, id);
    const day = 24 * 60 * 60 * 1000;
    expect(await pruneDeletedComments(new Date(Date.now() + 29 * day))).toBe(0);
    expect(await pruneDeletedComments(new Date(Date.now() + 31 * day))).toBe(1);
    expect(await listComments(f.ada, f.expenseId)).toHaveLength(1);
  });
});

describe("replies", () => {
  it("name what they answer, and say when it is gone", async () => {
    const id = await say(f.grace, f.expenseId, "Both nights?");
    await say(f.ada, f.expenseId, "Yes", id);
    expect((await listComments(f.ada, f.expenseId))[1]).toMatchObject({
      replyTo: { id },
    });
    await deleteComment(f.grace, id);
    expect(await listComments(f.ada, f.expenseId)).toMatchObject([
      { body: "Yes", replyTo: { id: null } },
    ]);
  });

  it("stay on one entry", async () => {
    const id = await say(f.grace, f.expenseId, "Both nights?");
    const elsewhere = await f.spend([f.ada.participantId!]);
    await expect(say(f.ada, elsewhere, "Yes", id)).rejects.toMatchObject({
      code: "notInGroup",
    });
  });
});

describe("reactions", () => {
  it("are one of each kind per person, and come off again", async () => {
    const id = await say(f.grace, f.expenseId, "One");
    await setReaction(f.ada, id, { emoji: "👍", on: true });
    await setReaction(f.ada, id, { emoji: "👍", on: true });
    await setReaction(f.blaise, id, { emoji: "👍", on: true });
    await setReaction(f.blaise, id, { emoji: "🎉", on: true });
    const [seen] = await listComments(f.blaise, f.expenseId);
    expect(seen!.reactions).toEqual([
      { emoji: "👍", mine: true, names: ["Ada", "Blaise"] },
      { emoji: "🎉", mine: true, names: ["Blaise"] },
    ]);
    await setReaction(f.blaise, id, { emoji: "👍", on: false });
    const [after] = await listComments(f.blaise, f.expenseId);
    expect(after!.reactions[0]).toEqual({
      emoji: "👍",
      mine: false,
      names: ["Ada"],
    });
  });

  it("tell nobody", async () => {
    const id = await say(f.blaise, f.expenseId, "One");
    await getDb().delete(notifications);
    await setReaction(f.ada, id, { emoji: "👍", on: true });
    expect(await told(f)).toEqual([]);
  });
});

describe("who is told", () => {
  it("is everyone in the entry but the author", async () => {
    await say(f.blaise, f.expenseId, "Nice hotel");
    expect(await told(f)).toEqual([
      "Ada: comment.created",
      "Grace: comment.created",
    ]);
  });

  it("is told once, for the closest reason", async () => {
    const id = await say(f.blaise, f.expenseId, "Nice hotel");
    await getDb().delete(notifications);
    // Grace is in the entry and named; Blaise is answered and named.
    await say(f.ada, f.expenseId, `${at(f.grace)} ${at(f.blaise)} agreed`, id);
    expect(await told(f)).toEqual([
      "Blaise: comment.mentioned",
      "Grace: comment.mentioned",
    ]);
    await getDb().delete(notifications);
    await say(f.ada, f.expenseId, "Agreed", id);
    expect(await told(f)).toEqual([
      "Blaise: comment.replied",
      "Grace: comment.created",
    ]);
  });

  it("is not oneself, named or answered", async () => {
    const id = await say(f.ada, f.expenseId, `${at(f.ada)} note to self`);
    await say(f.ada, f.expenseId, "Done", id);
    expect(await told(f)).toEqual([
      "Grace: comment.created",
      "Grace: comment.created",
    ]);
  });

  it("is somebody an edit names, if they have not been told", async () => {
    const id = await say(f.ada, f.expenseId, "Look");
    await editComment(f.ada, id, `Look ${at(f.grace)} ${at(f.blaise)}`);
    await editComment(f.ada, id, `Look, ${at(f.grace)} ${at(f.blaise)}`);
    expect(await told(f)).toEqual([
      "Blaise: comment.mentioned",
      "Grace: comment.created",
    ]);
  });

  it("is nobody who switched comments off or muted the group", async () => {
    const on = {
      expenses: true,
      settlements: true,
      recurring: true,
      imports: true,
      reminders: true,
    };
    const userOf = (access: GroupAccess) => (access.actor as UserActor).userId;
    await savePreferences(userOf(f.grace), { ...on, comments: false });
    await setGroupMuted(userOf(f.ada), f.groupId, true);
    await say(f.blaise, f.expenseId, "Anyone?");
    expect(await told(f)).toEqual([]);
    // An older client leaves the switch as it was.
    await savePreferences(userOf(f.grace), on);
    await say(f.blaise, f.expenseId, "Anyone?");
    expect(await told(f)).toEqual([]);
  });

  it("is no longer told of a deleted comment, and is again after Undo", async () => {
    const id = await say(f.blaise, f.expenseId, `${at(f.grace)} hello`);
    await deleteComment(f.blaise, id);
    expect(await told(f)).toEqual([]);
    await restoreComment(f.blaise, id);
    expect(await told(f)).toEqual([
      "Ada: comment.created",
      "Grace: comment.mentioned",
    ]);
    // Back in the inbox, and not on anybody's lock screen a second time.
    const rows = await getDb()
      .select({
        pushedAt: notifications.pushedAt,
        emailDueAt: notifications.emailDueAt,
      })
      .from(notifications);
    for (const row of rows) {
      expect(row.pushedAt).not.toBeNull();
      expect(row.emailDueAt).toBeNull();
    }
  });

  it("carries the names and never the words", async () => {
    await say(f.blaise, f.expenseId, "The secret word");
    const rows = await getDb().select().from(notifications);
    expect(JSON.stringify(rows)).not.toContain("secret");
  });

  it("has read it once the entry was opened", async () => {
    const elsewhere = await f.spend([f.grace.participantId!]);
    await getDb().delete(notifications);
    await say(f.blaise, f.expenseId, "One");
    await say(f.blaise, elsewhere, "Two");
    await markCommentsSeen(f.grace, f.expenseId);
    const unread = await getDb()
      .select({ payload: notifications.payload, readAt: notifications.readAt })
      .from(notifications)
      .where(eq(notifications.userId, (f.grace.actor as UserActor).userId));
    expect(
      unread.map((row) => [
        (row.payload as { expenseId: string }).expenseId,
        row.readAt !== null,
      ]),
    ).toEqual(
      expect.arrayContaining([
        [f.expenseId, true],
        [elsewhere, false],
      ]),
    );
  });
});

describe("a place folded into another", () => {
  it("brings its words along, and takes them back with Undo", async () => {
    const seatId = await addTestParticipant(f.groupId, "Gracie");
    const link = await createInvitation(f.ada, { participantId: seatId });
    const guest = await guestOf(link.token);
    const id = await say(guest, f.expenseId, "Me again");
    await say(f.ada, f.expenseId, `<@${seatId}> hello`);
    await setReaction(guest, id, { emoji: "👍", on: true });
    await setReaction(f.grace, id, { emoji: "👍", on: true });

    const { mergeId } = await startMergeAsOwner(f.ada, {
      placeId: seatId,
      otherId: f.grace.participantId!,
    });
    await acceptMerge(f.grace.actor as UserActor, mergeId);

    const [first, second] = await listComments(f.grace, f.expenseId);
    expect(first).toMatchObject({
      mine: true,
      author: { id: f.grace.participantId, name: "Grace" },
      reactions: [{ emoji: "👍", mine: true, names: ["Grace"] }],
    });
    expect(second!.mentions).toEqual([{ id: seatId, name: "Grace", me: true }]);
    await setReaction(f.grace, id, { emoji: "👍", on: false });
    expect((await listComments(f.grace, f.expenseId))[0]!.reactions).toEqual(
      [],
    );

    await undoMerge(f.grace.actor as UserActor, mergeId);
    expect((await listComments(f.ada, f.expenseId))[0]!.author?.name).toBe(
      "Gracie",
    );
  });
});

it("goes with its group", async () => {
  const id = await say(f.grace, f.expenseId, "One");
  await say(f.ada, f.expenseId, "Two", id);
  await setReaction(f.ada, id, { emoji: "👍", on: true });
  await getDb().delete(groups).where(eq(groups.id, f.groupId));
  expect(
    await getDb()
      .select()
      .from(expenseComments)
      .where(eq(expenseComments.groupId, f.groupId)),
  ).toEqual([]);
});
