import { sql } from "drizzle-orm";
import {
  check,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { expenses } from "./expenses";
import { groups, participants } from "./groups";

/**
 * What people in a group wrote to each other about one expense or income.
 *
 * Never part of the money: no balance, export or version of a group reads this
 * table. See `docs/comments.md`.
 *
 * The author is a place in the group and not an account, because a guest
 * writes here too and because a place that is claimed later keeps what was
 * said from it. A place folded into another (`participants.merged_into_id`)
 * keeps its rows as well: they are read as the kept place's, so undoing the
 * merge has nothing here to put back.
 */
export const expenseComments = pgTable(
  "expense_comments",
  {
    /** Made by the page that sends it, so a send that is repeated adds nothing. */
    id: uuid("id").primaryKey(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    expenseId: uuid("expense_id")
      .notNull()
      .references(() => expenses.id, { onDelete: "cascade" }),
    authorParticipantId: uuid("author_participant_id").references(
      () => participants.id,
      { onDelete: "set null" },
    ),
    /** Plain text, with each mention kept as `<@participant-id>`. */
    body: text("body").notNull(),
    replyToId: uuid("reply_to_id").references(
      (): AnyPgColumn => expenseComments.id,
      { onDelete: "set null" },
    ),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    editedAt: timestamp("edited_at", { withTimezone: true }),
    /** Hidden at once, and removed for good by the maintenance sweep. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    /** Whose Undo it is: an author does not bring back what an owner took down. */
    deletedByParticipantId: uuid("deleted_by_participant_id").references(
      () => participants.id,
      { onDelete: "set null" },
    ),
  },
  (table) => [
    index("expense_comments_expense_created_idx").on(
      table.expenseId,
      table.createdAt,
    ),
    index("expense_comments_group_idx").on(table.groupId),
    index("expense_comments_author_idx").on(table.authorParticipantId),
    index("expense_comments_deleted_by_idx").on(table.deletedByParticipantId),
    index("expense_comments_reply_to_idx").on(table.replyToId),
    index("expense_comments_deleted_idx")
      .on(table.deletedAt)
      .where(sql`${table.deletedAt} IS NOT NULL`),
    check("expense_comments_body_not_blank", sql`btrim(${table.body}) <> ''`),
  ],
);

/** One emoji by one person on one comment. */
export const expenseCommentReactions = pgTable(
  "expense_comment_reactions",
  {
    commentId: uuid("comment_id")
      .notNull()
      .references(() => expenseComments.id, { onDelete: "cascade" }),
    participantId: uuid("participant_id")
      .notNull()
      .references(() => participants.id, { onDelete: "cascade" }),
    /** One of `REACTIONS` in `modules/comments/reactions.ts`. */
    emoji: text("emoji").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [table.commentId, table.participantId, table.emoji],
    }),
    index("expense_comment_reactions_participant_idx").on(table.participantId),
  ],
);
