import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import type { LiveEntryDraft } from "@/modules/live/entry-shape";
import { groups, participants } from "./groups";

/**
 * The entry forms people have open right now, one row each.
 *
 * Not a record of anything. A row is believed for a minute after its form last
 * spoke, loses its details the moment the form closes, and is deleted by the
 * next write to this table or by the nightly sweep. No balance, export or
 * version of a group reads it. See `docs/live-updates.md`.
 */
export const liveEntries = pgTable(
  "live_entries",
  {
    /** The form's own, so that it can only ever speak about itself. */
    id: uuid("id").primaryKey(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    participantId: uuid("participant_id")
      .notNull()
      .references(() => participants.id, { onDelete: "cascade" }),
    state: text("state").notNull(),
    entity: text("entity"),
    /** No foreign key: which table it is in depends on `entity`. */
    entityId: uuid("entity_id"),
    details: jsonb("details").$type<LiveEntryDraft>(),
    seq: integer("seq").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("live_entries_group_idx").on(table.groupId),
    index("live_entries_participant_idx").on(table.participantId),
    index("live_entries_expires_idx").on(table.expiresAt),
    check(
      "live_entries_state_known",
      sql`${table.state} IN ('adding', 'editing', 'saved', 'ended')`,
    ),
  ],
);
