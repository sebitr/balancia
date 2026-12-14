import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./auth";
import { groups, participants } from "./groups";

/**
 * Where a merge of two places stands.
 *
 * `awaiting_owner`: the account holder asked, and the merge has a conflict, so
 * an owner of the group confirms it. `awaiting_account`: an owner asked, and
 * the account holder has not answered. `done`: merged, and undoable until the
 * record is thirty days old. `undone`, `declined`: finished without a merge
 * standing; kept only until the same thirty days are up.
 */
export const placeMergeStatusEnum = pgEnum("place_merge_status", [
  "awaiting_owner",
  "awaiting_account",
  "done",
  "undone",
  "declined",
]);

/**
 * Two places in one group that were found to be one person, and what folding
 * the second into the first moved — `modules/groups/merge.ts`, §10 of
 * `docs/design/people-across-groups.md`.
 *
 * The kept place is always an account's (§10 rule 7: two accounts are two
 * people), and `accountUserId` is that account: the one person whose press a
 * merge always needs, and one of the two who may undo it. Never sent to a
 * browser — §3 rule 6 — the screens are told only whether the reader is it.
 *
 * `record` is what Undo needs to put every row back exactly: the payer and
 * share rows that moved or were added together, each merged expense's split
 * as it was asked for and its version straight after the merge, the
 * repayments it marked, and every other row whose place column it rewrote.
 * Written once, when the merge is done, inside the same transaction. The
 * maintenance sweep deletes a record thirty days after it was made, and with
 * it the way back — after which the merge simply stands.
 */
export const placeMerges = pgTable(
  "place_merges",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    /** The account's place, which stays. */
    keptParticipantId: uuid("kept_participant_id")
      .notNull()
      .references(() => participants.id, { onDelete: "cascade" }),
    /** The place folded into it, which leaves the list. */
    mergedParticipantId: uuid("merged_participant_id")
      .notNull()
      .references(() => participants.id, { onDelete: "cascade" }),
    accountUserId: uuid("account_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Who asked first: the account holder, or an owner from the People page. */
    startedByUserId: uuid("started_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    /**
     * The owner who agreed, when an owner's agreement was part of it: the one
     * who confirmed a merge with a conflict, or who started it. Null for a
     * clean merge the account holder finished alone.
     */
    ownerUserId: uuid("owner_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    status: placeMergeStatusEnum("status").notNull(),
    /**
     * Whether the merge changes more than whose name is on a row: both places
     * in one expense or recurring expense, or a repayment between them.
     * Decided again when the merge is done, from the rows as they are then.
     */
    conflict: boolean("conflict").notNull().default(false),
    /** The name the kept place had before, and the one chosen to stay. */
    previousName: text("previous_name").notNull(),
    keptName: text("kept_name").notNull(),
    /** What Undo reads. Null until the merge is done. */
    record: jsonb("record"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    undoneAt: timestamp("undone_at", { withTimezone: true }),
  },
  (table) => [
    index("place_merges_group_idx").on(table.groupId, table.createdAt.desc()),
    index("place_merges_kept_idx").on(table.keptParticipantId),
    index("place_merges_merged_idx").on(table.mergedParticipantId),
    index("place_merges_account_idx").on(table.accountUserId),
    index("place_merges_started_by_idx").on(table.startedByUserId),
    index("place_merges_owner_idx").on(table.ownerUserId),
    // The sweep's only query.
    index("place_merges_created_idx").on(table.createdAt),
    // What waits for somebody's answer.
    index("place_merges_waiting_idx")
      .on(table.groupId)
      .where(sql`${table.status} IN ('awaiting_owner', 'awaiting_account')`),
  ],
);
