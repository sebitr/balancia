import {
  customType,
  date,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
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
 * The rows go with their group, by the foreign key: deleting a group, or the
 * account that a group goes with, deletes its earlier versions in the same
 * statement, with nothing left to sweep. How long the rest are kept is the
 * tiers (`tiers.ts`): a day for 30 days and a month for 12, in the group's
 * own timezone, and the newest always.
 */
export const groupSnapshots = pgTable(
  "group_snapshots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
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
  ],
);
