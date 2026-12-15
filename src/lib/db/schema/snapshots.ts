import { sql } from "drizzle-orm";
import {
  check,
  customType,
  date,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./auth";
import { groups } from "./groups";

/** Raw bytes, as PostgreSQL's `bytea`, read and written as a Node `Buffer`. */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

/**
 * Earlier versions of a group, kept on this server
 * (`docs/design/group-snapshots.md` §4.8, `modules/snapshots/`).
 *
 * One row is one night's export of one group, gzipped, written only when the
 * group had changed since the row before it. What is in `data` is exactly
 * `buildGroupExport`'s output with every e-mail address taken out (§4.5) and
 * nothing beside it: no account id, no token, no receipt file. Which account
 * a place belongs to is read from the live group when somebody makes a copy,
 * never from here.
 *
 * This is not a backup, and nothing may call it one: the server can read it,
 * so it protects against a mistake in the group and not against losing the
 * server or its operator. The cloud copy is the backup.
 *
 * A row belongs to exactly one of two things, and the check below holds it
 * to that: a live group (`group_id`), or a group its owner deleted, held for
 * thirty days by the account that deleted it (`deleted_group_id`, see
 * `deletedGroups`). Either way it goes by a foreign key, in the statement
 * that removes its holder, with nothing left to sweep:
 *
 *  - a group that goes with the account closing it, or that its owner deletes
 *    while the administrator's switch is off, or before it had a version,
 *    takes its versions with it — the cascade on `group_id`;
 *  - a group its owner deletes otherwise has its versions moved onto a
 *    `deleted_groups` row in the same transaction, before the group row goes
 *    (`holdDeletedGroupVersions`), and they cascade with that row: when its
 *    thirty days are up, or when the account holding it is closed.
 *
 * How long a live group's are kept is the tiers (`tiers.ts`): a day for 30
 * days and a month for 12, in the group's own timezone, and the newest
 * always. A deleted group's are no longer pruned by the tiers — the group
 * changes no more — and all go together at the end of the thirty days.
 */
export const groupSnapshots = pgTable(
  "group_snapshots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** The live group this is a version of; null once it is held as deleted. */
    groupId: uuid("group_id").references(() => groups.id, {
      onDelete: "cascade",
    }),
    /** The deleted group holding it, for its thirty days; null while live. */
    deletedGroupId: uuid("deleted_group_id").references(
      () => deletedGroups.id,
      { onDelete: "cascade" },
    ),
    /** When it was written. */
    takenAt: timestamp("taken_at", { withTimezone: true }).notNull(),
    /**
     * The day it stands for, in the group's timezone when it was taken: the
     * group as it was at the end of this day. A version written in the night
     * stands for the day that has just ended (`coversDayFor`).
     */
    coversDay: date("covers_day", { mode: "string" }).notNull(),
    /**
     * SHA-256 of what is stored, with the moment of the export blanked, so
     * that a group nobody touched hashes the same every night.
     */
    contentHash: text("content_hash").notNull(),
    /** Bytes in `data`: the gzipped size, which is what the server keeps. */
    byteSize: integer("byte_size").notNull(),
    /** The export's `exportVersion`, so a reader knows what it is opening. */
    formatVersion: integer("format_version").notNull(),
    /**
     * Entries and repayments in it, for the list of versions. Counted from
     * the export when it is taken, so that listing forty versions does not
     * mean opening forty.
     */
    entryCount: integer("entry_count").notNull(),
    /** The export, as JSON, gzipped. */
    data: bytea("data").notNull(),
  },
  (table) => [
    // The list, newest first, and the take's "is this different from the
    // last one" — both are one group's rows in time order.
    index("group_snapshots_group_taken_idx").on(
      table.groupId,
      table.takenAt.desc(),
    ),
    // Pruning reads one group's days in order.
    index("group_snapshots_group_day_idx").on(table.groupId, table.coversDay),
    // A deleted group's list, and the cascade from its row.
    index("group_snapshots_deleted_group_idx").on(
      table.deletedGroupId,
      table.takenAt.desc(),
    ),
    // One holder, never none and never two. A row with neither would be a
    // version of nothing that no cascade ever reaches; a row with both would
    // be listed under a live group and a deleted one at once.
    check(
      "group_snapshots_one_holder",
      sql`num_nonnulls(${table.groupId}, ${table.deletedGroupId}) = 1`,
    ),
  ],
);

/**
 * A group its owner deleted, held for thirty days so it can be restored as a
 * new group (`docs/design/group-snapshots.md` §4.9, question 8). Frames T1 and
 * T2; `modules/snapshots/deleted.ts` writes and reads it.
 *
 * It holds nothing of the group but what the list of deleted groups shows —
 * the name, the zone its days were counted in, and when — and the group's
 * earlier versions point at it. Everything else went with the group: entries,
 * places, activity, links, and the receipt files, which are removed at once
 * as they always were (question 7).
 *
 * **Only the account that deleted it can see it**, which is the owner who
 * pressed Delete: not the group's other members, who lost the group the same
 * moment and are told nothing new, and not an administrator through any
 * screen. The account is a foreign key with a cascade, so closing it takes
 * every group it holds here, and their versions with them, in the same
 * statement: an account that has gone holds nothing on this server.
 *
 * Why a table of its own rather than a flag on `groups`: a group row that
 * stayed behind deleted would still be found by every query that does not
 * think to leave it out — membership, search, the dashboard, an assistant's
 * tools — and its places, entries and links would still exist, holding the
 * e-mail addresses the versions were built to leave out. Here the group is
 * gone, as the owner asked, and what is left is only what a restore reads.
 *
 * The id is the deleted group's own: no row of the group remains for it to
 * collide with, and it keeps one name for the group from its first version
 * to its last.
 */
export const deletedGroups = pgTable(
  "deleted_groups",
  {
    /** The group's id when it was live. Nothing references it there now. */
    id: uuid("id").primaryKey(),
    name: text("name").notNull(),
    /** The group's zone, in which its versions' days are counted. */
    timezone: text("timezone").notNull(),
    /** The account that deleted it, and the only one that can see it. */
    deletedByUserId: uuid("deleted_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /**
     * That account's own place in the group, when it had one, so the copy
     * can bring them back as themselves without asking. Only theirs: who
     * held any other place is not kept anywhere.
     */
    deleterPlaceId: uuid("deleter_place_id"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }).notNull(),
    /** When the maintenance sweep deletes it, and every version with it. */
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("deleted_groups_user_idx").on(table.deletedByUserId),
    index("deleted_groups_expires_idx").on(table.expiresAt),
  ],
);
