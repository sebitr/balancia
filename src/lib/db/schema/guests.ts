import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { groups, participants } from "./groups";
import { users } from "./auth";

/**
 * Guest invitation links.
 *
 * The raw token is generated with 256 bits of CSPRNG entropy, shown to the
 * creator exactly once, and never stored: only its SHA-256 hash lives here.
 * That means a database leak does not hand over working invitation links, and
 * the token cannot appear in logs, backups or activity metadata.
 *
 * A link identifies a *participant*, not a person: whoever holds it acts as
 * that participant. The UI states this plainly when a link is created.
 */
export const guestInvitations = pgTable(
  "guest_invitations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    participantId: uuid("participant_id")
      .notNull()
      .references(() => participants.id, { onDelete: "cascade" }),
    /** SHA-256 of the raw token, hex encoded. */
    tokenHash: text("token_hash").notNull(),
    /** First bytes of the token, for "link ending in …" identification in the UI. */
    tokenPrefix: text("token_prefix").notNull(),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    /**
     * The account this invitation asks, when it asks one.
     *
     * Null is the personal link: a bearer token, shown once, that opens the
     * seat to whoever holds it. Set, it is a request made by picking somebody
     * the inviter already shares a group with (`addKnownPerson`). Its token is
     * never shown to anybody — it is minted only because the column demands
     * one — and the seat it reserves becomes this account's only when this
     * account presses Accept (`acceptInvitationFor`). Nothing else links it.
     */
    invitedUserId: uuid("invited_user_id").references(() => users.id, {
      onDelete: "cascade",
    }),
    /**
     * When the invited account answered "Not me". The row is revoked at the
     * same moment; this is what tells a refusal from a withdrawal, and what
     * lets the refusal be taken back while its toast is on screen.
     */
    declinedAt: timestamp("declined_at", { withTimezone: true }),
    /**
     * The request asks about a place that was already in the group — a guest
     * seat an owner asked an account to take (board D2) — rather than one
     * made by picking that account (C2). Only the words differ: "Ada asks if
     * you are Ben in Flat" against "Ada added you to Flat". Accept takes it
     * the same way, and the seat's history comes with it.
     */
    existingSeat: boolean("existing_seat").notNull().default(false),
    /**
     * Set when the place is in a copy made from an earlier version of another
     * group (`modules/snapshots/copy.ts`), and the account asked is the one
     * that held it in the original, still a member there. Only the words
     * differ again: "Ada made a copy of Ski trip as on 3 March. Take your
     * place as Ben?" The name is the original's as the version had it, the
     * day the one the copy stands for. Like `existingSeat`, the place is
     * already in the group with its history, and Accept takes it the same
     * way.
     */
    copyOf: jsonb("copy_of").$type<{ name: string; asOf: string }>(),
  },
  (table) => [
    uniqueIndex("guest_invitations_token_hash_unique").on(table.tokenHash),
    // The reader's own pending requests, read by the notifications screen.
    index("guest_invitations_invited_user_idx").on(table.invitedUserId),
    index("guest_invitations_group_idx").on(table.groupId),
    // At most one live personal link per participant; regenerating revokes
    // the old one.
    uniqueIndex("guest_invitations_active_participant_unique")
      .on(table.participantId)
      .where(
        sql`${table.revokedAt} IS NULL AND ${table.invitedUserId} IS NULL`,
      ),
    /*
     * And at most one live request beside it. The two are counted apart
     * because a request about a guest seat (board D2) must leave that seat's
     * link working until the account it asks presses Accept: the guest is
     * still the guest until then, and "Not me" would otherwise leave them
     * locked out of a place nobody took.
     */
    uniqueIndex("guest_invitations_active_request_unique")
      .on(table.participantId)
      .where(
        sql`${table.revokedAt} IS NULL AND ${table.invitedUserId} IS NOT NULL`,
      ),
    index("guest_invitations_created_by_idx").on(table.createdByUserId),
  ],
);

/**
 * A redeemed guest session.
 *
 * Redemption exchanges the invitation token for a separate session token
 * delivered as an HttpOnly cookie, then redirects to a URL without the token —
 * so the invitation never lands in browser history, referrer headers or server
 * access logs. Only the session token's hash is stored.
 */
export const guestSessions = pgTable(
  "guest_sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    invitationId: uuid("invitation_id")
      .notNull()
      .references(() => guestInvitations.id, { onDelete: "cascade" }),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    participantId: uuid("participant_id")
      .notNull()
      .references(() => participants.id, { onDelete: "cascade" }),
    /** SHA-256 of the session token, hex encoded. */
    tokenHash: text("token_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("guest_sessions_token_hash_unique").on(table.tokenHash),
    index("guest_sessions_invitation_idx").on(table.invitationId),
    index("guest_sessions_group_idx").on(table.groupId),
    index("guest_sessions_expires_idx").on(table.expiresAt),
    index("guest_sessions_participant_idx").on(table.participantId),
  ],
);

/**
 * Fixed-window rate limiting, in PostgreSQL because Balancia has no Redis.
 *
 * A row is one (bucket, window) pair; the window start is truncated so
 * counting is a single upsert. Old rows are pruned by a scheduled job.
 */
export const rateLimits = pgTable(
  "rate_limits",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** e.g. "signin:203.0.113.4" or "guest-redeem:<token prefix>". */
    bucket: text("bucket").notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    count: integer("count").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("rate_limits_bucket_window_unique").on(
      table.bucket,
      table.windowStart,
    ),
    index("rate_limits_window_idx").on(table.windowStart),
  ],
);
