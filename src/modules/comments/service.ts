import "server-only";
import { z } from "zod";
import {
  and,
  asc,
  count,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  sql,
} from "drizzle-orm";
import { getDb, type Database } from "@/lib/db/client";
import {
  expenseCommentReactions,
  expenseComments,
  expenses,
  notifications,
  participants,
} from "@/lib/db/schema";
import {
  AuthorizationError,
  type GroupAccess,
} from "@/lib/security/authorization";
import {
  recordCommentNotifications,
  retireCommentNotices,
} from "@/modules/notifications/events";
import { dispatchNotifications } from "@/modules/notifications/service";
import { mentionedIn } from "./mentions";
import { REACTIONS, type Reaction } from "./reactions";
import type { CommentView, Person } from "./types";

/**
 * What people write to each other about one expense or income.
 *
 * Everybody who can open the entry reads and writes here, a guest included.
 * None of it is money and none of it is recorded in Activity: the entry's own
 * history stays a list of what changed. See `docs/comments.md`.
 *
 * People are places in the group throughout. A place folded into another is
 * read as the one that was kept (`keptPlace`) and its rows are left where they
 * are, so a merge and its Undo have nothing to do here.
 */

/** More than one entry ever needs, and still one page to read. */
export const MAX_COMMENTS = 500;

/** How long a deleted comment is kept before the maintenance sweep takes it. */
const KEEP_DELETED_MS = 30 * 24 * 60 * 60 * 1000;

const notInGroup = () =>
  new AuthorizationError("That item is not part of this group.", "notInGroup");

const notYours = () =>
  new AuthorizationError(
    "Only its author can change this comment.",
    "notYourComment",
  );

/** Who is writing. A member whose place is gone can read and not write. */
function writerOf(access: GroupAccess): string {
  if (!access.participantId) {
    throw new AuthorizationError(
      "You have no place in this group.",
      "noPermission",
    );
  }
  return access.participantId;
}

/** The place a row stands for now: itself, or the one it was folded into. */
const keptPlace = sql<string>`coalesce(${participants.mergedIntoId}, ${participants.id})`;

/** Every place of the group, under its own id, as the person it is now. */
async function placesOf(
  db: Database,
  groupId: string,
): Promise<ReadonlyMap<string, Person>> {
  const rows = await db
    .select({
      own: participants.id,
      id: keptPlace,
      name: participants.displayName,
    })
    .from(participants)
    .where(eq(participants.groupId, groupId));
  const names = new Map(rows.map((row) => [row.own, row.name]));
  return new Map(
    rows.map((row) => [
      row.own,
      { id: row.id, name: names.get(row.id) ?? row.name },
    ]),
  );
}

/** Refuses an entry that is not in the group, or no longer there. */
async function requireExpense(
  db: Database,
  access: GroupAccess,
  expenseId: string,
): Promise<{ readonly description: string }> {
  // Refused as an unknown expense is, and before a query PostgreSQL would
  // answer with an error (22P02) rather than a miss.
  if (!z.uuid().safeParse(expenseId).success) throw notInGroup();
  const [expense] = await db
    .select({ description: expenses.description })
    .from(expenses)
    .where(
      and(
        eq(expenses.id, expenseId),
        eq(expenses.groupId, access.groupId),
        isNull(expenses.deletedAt),
      ),
    )
    .limit(1);
  if (!expense) throw notInGroup();
  return expense;
}

/** A comment of the group's, locked until the transaction ends. */
async function lockComment(
  tx: Database,
  access: GroupAccess,
  commentId: string,
) {
  const [comment] = await tx
    .select()
    .from(expenseComments)
    .where(
      and(
        eq(expenseComments.id, commentId),
        eq(expenseComments.groupId, access.groupId),
      ),
    )
    .for("update");
  if (!comment) throw notInGroup();
  const { description } = await requireExpense(tx, access, comment.expenseId);
  return { ...comment, description };
}

/** How many comments an entry of an authorized group has. */
export async function countComments(
  groupId: string,
  expenseId: string,
  options: { db?: Database } = {},
): Promise<number> {
  const db = options.db ?? getDb();
  return db.$count(
    expenseComments,
    and(
      eq(expenseComments.groupId, groupId),
      eq(expenseComments.expenseId, expenseId),
      isNull(expenseComments.deletedAt),
    ),
  );
}

/** What was said about an entry, oldest first, as this reader sees it. */
export async function listComments(
  access: GroupAccess,
  expenseId: string,
  options: { db?: Database } = {},
): Promise<CommentView[]> {
  const db = options.db ?? getDb();
  await requireExpense(db, access, expenseId);

  const rows = await db
    .select()
    .from(expenseComments)
    .where(
      and(
        eq(expenseComments.expenseId, expenseId),
        isNull(expenseComments.deletedAt),
      ),
    )
    .orderBy(asc(expenseComments.createdAt), asc(expenseComments.id));
  if (rows.length === 0) return [];

  const shown = new Set(rows.map((row) => row.id));
  const reactions = await db
    .select()
    .from(expenseCommentReactions)
    .where(inArray(expenseCommentReactions.commentId, [...shown]))
    .orderBy(
      asc(expenseCommentReactions.createdAt),
      asc(expenseCommentReactions.participantId),
    );
  const places = await placesOf(db, access.groupId);
  const isReader = (person: Person | null | undefined) =>
    person != null && person.id === access.participantId;

  return rows.map((row) => {
    const author = row.authorParticipantId
      ? (places.get(row.authorParticipantId) ?? null)
      : null;
    const mine = isReader(author);
    return {
      id: row.id,
      body: row.body,
      author,
      mine,
      canDelete: mine || access.role === "owner",
      createdAt: row.createdAt.toISOString(),
      edited: row.editedAt !== null,
      replyTo: row.replyToId
        ? { id: shown.has(row.replyToId) ? row.replyToId : null }
        : null,
      mentions: mentionedIn(row.body).flatMap((id) => {
        const person = places.get(id);
        return person ? [{ id, name: person.name, me: isReader(person) }] : [];
      }),
      reactions: REACTIONS.flatMap((emoji) => {
        // By person: two places that became one reacted once.
        const people = new Map(
          reactions.flatMap((one) => {
            const person = places.get(one.participantId);
            return one.commentId === row.id && one.emoji === emoji && person
              ? [[person.id, person] as const]
              : [];
          }),
        );
        return people.size > 0
          ? [
              {
                emoji,
                mine: [...people.values()].some(isReader),
                names: [...people.values()].map((person) => person.name),
              },
            ]
          : [];
      }),
    };
  });
}

/** Who a comment can name: everybody still in the group but the reader. */
export async function listMentionable(
  access: GroupAccess,
  options: { db?: Database } = {},
): Promise<Person[]> {
  const db = options.db ?? getDb();
  const rows = await db
    .select({ id: participants.id, name: participants.displayName })
    .from(participants)
    .where(
      and(
        eq(participants.groupId, access.groupId),
        isNull(participants.removedAt),
      ),
    )
    .orderBy(asc(participants.displayName), asc(participants.id));
  return rows.filter((row) => row.id !== access.participantId);
}

/**
 * Adds a comment. `id` is made by the page that sends it, so a send repeated
 * after an answer that never came back adds nothing the second time.
 */
export async function addComment(
  access: GroupAccess,
  expenseId: string,
  input: {
    readonly id: string;
    readonly body: string;
    readonly replyToId?: string;
  },
  options: { db?: Database } = {},
): Promise<void> {
  const db = options.db ?? getDb();
  const authorId = writerOf(access);

  const told = await db.transaction(async (tx) => {
    const { description } = await requireExpense(tx, access, expenseId);

    let answeredId: string | null = null;
    if (input.replyToId) {
      const [answered] = await tx
        .select({ authorId: expenseComments.authorParticipantId })
        .from(expenseComments)
        .where(
          and(
            eq(expenseComments.id, input.replyToId),
            eq(expenseComments.expenseId, expenseId),
          ),
        );
      // Deleted since is fine: the reply says so. Never there is not.
      if (!answered) throw notInGroup();
      answeredId = answered.authorId;
    }

    const [added] = await tx
      .insert(expenseComments)
      .values({
        id: input.id,
        groupId: access.groupId,
        expenseId,
        authorParticipantId: authorId,
        body: input.body,
        replyToId: input.replyToId ?? null,
      })
      .onConflictDoNothing()
      .returning({ id: expenseComments.id });
    if (!added) {
      const [sent] = await tx
        .select({ id: expenseComments.id })
        .from(expenseComments)
        .where(
          and(
            eq(expenseComments.id, input.id),
            eq(expenseComments.expenseId, expenseId),
            eq(expenseComments.authorParticipantId, authorId),
          ),
        );
      if (!sent) throw notInGroup();
      return [];
    }

    const [{ total }] = await tx
      .select({ total: count() })
      .from(expenseComments)
      .where(
        and(
          eq(expenseComments.expenseId, expenseId),
          isNull(expenseComments.deletedAt),
        ),
      );
    if (total > MAX_COMMENTS) {
      throw new AuthorizationError(
        "This entry has as many comments as it can hold.",
        "tooManyComments",
      );
    }

    return recordCommentNotifications(tx, access, {
      commentId: input.id,
      expenseId,
      description,
      mentionedIds: mentionedIn(input.body),
      answeredId,
      authorId,
      everyone: true,
    });
  });
  await dispatchNotifications(told);
}

/** Changes the author's own words. Somebody named for the first time is told. */
export async function editComment(
  access: GroupAccess,
  commentId: string,
  body: string,
  options: { db?: Database } = {},
): Promise<void> {
  const db = options.db ?? getDb();
  const readerId = writerOf(access);

  const told = await db.transaction(async (tx) => {
    const comment = await lockComment(tx, access, commentId);
    if (comment.deletedAt) throw notInGroup();
    if (!(await isPlaceOf(tx, comment.authorParticipantId, readerId))) {
      throw notYours();
    }
    if (comment.body === body) return [];

    await tx
      .update(expenseComments)
      .set({ body, editedAt: new Date() })
      .where(eq(expenseComments.id, commentId));
    const before = new Set(mentionedIn(comment.body));
    return recordCommentNotifications(tx, access, {
      commentId,
      expenseId: comment.expenseId,
      description: comment.description,
      mentionedIds: mentionedIn(body).filter((id) => !before.has(id)),
      answeredId: null,
      authorId: readerId,
      everyone: false,
    });
  });
  await dispatchNotifications(told);
}

/** Whether a row was written from this place, or from one folded into it. */
async function isPlaceOf(
  db: Database,
  rowParticipantId: string | null,
  participantId: string,
): Promise<boolean> {
  if (!rowParticipantId) return false;
  if (rowParticipantId === participantId) return true;
  const [row] = await db
    .select({ id: keptPlace })
    .from(participants)
    .where(eq(participants.id, rowParticipantId));
  return row?.id === participantId;
}

/** Takes a comment away: its author's, or the group owner's to do. */
export async function deleteComment(
  access: GroupAccess,
  commentId: string,
  options: { db?: Database } = {},
): Promise<void> {
  const db = options.db ?? getDb();
  const readerId = writerOf(access);

  await db.transaction(async (tx) => {
    const comment = await lockComment(tx, access, commentId);
    if (
      access.role !== "owner" &&
      !(await isPlaceOf(tx, comment.authorParticipantId, readerId))
    ) {
      throw notYours();
    }
    // Pressed twice, or taken down a moment ago by the other of the two: whose
    // Undo it is stays as it was.
    if (comment.deletedAt) return;
    await tx
      .update(expenseComments)
      .set({ deletedAt: new Date(), deletedByParticipantId: readerId })
      .where(eq(expenseComments.id, commentId));
    await retireCommentNotices(tx, commentId);
  });
}

/** Undo for a deletion, for whoever deleted it. */
export async function restoreComment(
  access: GroupAccess,
  commentId: string,
  options: { db?: Database } = {},
): Promise<void> {
  const db = options.db ?? getDb();
  const readerId = writerOf(access);

  await db.transaction(async (tx) => {
    const comment = await lockComment(tx, access, commentId);
    if (!comment.deletedAt) return;
    if (comment.deletedByParticipantId !== readerId) throw notYours();
    await tx
      .update(expenseComments)
      .set({ deletedAt: null, deletedByParticipantId: null })
      .where(eq(expenseComments.id, commentId));

    let answeredId: string | null = null;
    if (comment.replyToId) {
      const [answered] = await tx
        .select({ authorId: expenseComments.authorParticipantId })
        .from(expenseComments)
        .where(eq(expenseComments.id, comment.replyToId));
      answeredId = answered?.authorId ?? null;
    }
    // Nothing is pushed: what these people were told before is only put back.
    await recordCommentNotifications(tx, access, {
      commentId,
      expenseId: comment.expenseId,
      description: comment.description,
      mentionedIds: mentionedIn(comment.body),
      answeredId,
      authorId: comment.authorParticipantId,
      everyone: true,
      alreadyTold: true,
    });
  });
}

/** Puts the reader's reaction on a comment, or takes it off. */
export async function setReaction(
  access: GroupAccess,
  commentId: string,
  input: { readonly emoji: Reaction; readonly on: boolean },
  options: { db?: Database } = {},
): Promise<void> {
  const db = options.db ?? getDb();
  const readerId = writerOf(access);

  await db.transaction(async (tx) => {
    const comment = await lockComment(tx, access, commentId);
    if (comment.deletedAt) throw notInGroup();
    if (input.on) {
      await tx
        .insert(expenseCommentReactions)
        .values({ commentId, participantId: readerId, emoji: input.emoji })
        .onConflictDoNothing();
      return;
    }
    await tx.delete(expenseCommentReactions).where(
      and(
        eq(expenseCommentReactions.commentId, commentId),
        eq(expenseCommentReactions.emoji, input.emoji),
        // Also the one from a place folded into this one, which reads as theirs.
        inArray(
          expenseCommentReactions.participantId,
          tx
            .select({ id: participants.id })
            .from(participants)
            .where(
              and(
                eq(participants.groupId, access.groupId),
                eq(keptPlace, readerId),
              ),
            ),
        ),
      ),
    );
  });
}

/**
 * Marks what the reader was told about an entry's comments as read, once they
 * have the entry open: nobody needs an email about what is on their screen.
 * Answers how many there were.
 */
export async function markCommentsSeen(
  access: GroupAccess,
  expenseId: string,
  options: { db?: Database } = {},
): Promise<number> {
  if (access.actor.kind !== "user") return 0;
  const db = options.db ?? getDb();
  const seen = await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(
      and(
        eq(notifications.userId, access.actor.userId),
        eq(notifications.groupId, access.groupId),
        eq(notifications.category, "comments"),
        isNull(notifications.readAt),
        sql`${notifications.payload} ->> 'expenseId' = ${expenseId}`,
      ),
    )
    .returning({ id: notifications.id });
  return seen.length;
}

/** The maintenance sweep's part: comments deleted more than thirty days ago. */
export async function pruneDeletedComments(
  now: Date = new Date(),
  options: { db?: Database } = {},
): Promise<number> {
  const db = options.db ?? getDb();
  const deleted = await db
    .delete(expenseComments)
    .where(
      and(
        isNotNull(expenseComments.deletedAt),
        lt(
          expenseComments.deletedAt,
          new Date(now.getTime() - KEEP_DELETED_MS),
        ),
      ),
    )
    .returning({ id: expenseComments.id });
  return deleted.length;
}
