import "server-only";
import { and, eq, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import { getDb, type Database } from "@/lib/db/client";
import {
  expenses,
  liveEntries,
  participants,
  settlements,
  users,
} from "@/lib/db/schema";
import type { GroupAccess } from "@/lib/security/authorization";
import {
  LIVE_ENTRY_TTL_SECONDS,
  type LiveEntry,
  type LiveEntryDraft,
  type LiveEntryInput,
  type LivePerson,
} from "./entry-shape";
import { encodeNotice, LIVE_CHANNEL, readerIdOf } from "./notice";

/**
 * Who has an entry form open, and what the rest of the group is shown of it.
 *
 * A row per form and not a message per keystroke, so that a page opened in the
 * middle of it sees it at once and every read passes `authorizeGroup` like any
 * other. The notice that goes out beside it still names the group and the
 * person and nothing else.
 */

/** More forms than a group has hands. */
const MAX_SHOWN = 20;

const expiry = sql`now() + make_interval(secs => ${LIVE_ENTRY_TTL_SECONDS}::int)`;

/** Writes down what a form says about itself, and tells the group if it is news. */
export async function saveLiveEntry(
  access: GroupAccess,
  input: LiveEntryInput,
  options: { db?: Database } = {},
): Promise<void> {
  const db = options.db ?? getDb();
  const { groupId, participantId, actor } = access;
  // Somebody with no seat in the group has no name in it either.
  if (participantId === null) return;
  if (
    actor.kind === "user" &&
    input.state !== "ended" &&
    !(await sharesLiveEntries(actor.userId, { db }))
  ) {
    return;
  }

  // "Saved" is what makes the others stop typing the same thing, so it is
  // checked. Anything else is only the form having closed.
  const ended =
    input.state === "ended" ||
    (input.state === "saved" && !(await isEntryOf(db, groupId, input)));
  const state = ended ? "ended" : input.state;
  const about =
    !ended && (input.state === "editing" || input.state === "saved")
      ? { entity: input.entity, entityId: input.entityId }
      : { entity: null, entityId: null };
  const details =
    !ended && input.state === "adding" && input.details
      ? JSON.stringify(input.details)
      : null;
  const notice = encodeNotice({ groupId, actorId: readerIdOf(actor) });

  await pruneLiveEntries({ db });
  /*
   * One statement, so that what was there before is what the write replaced.
   * A form says the same thing every twenty seconds to be believed for longer,
   * and that is news to nobody.
   *
   * The conditions on the update are the whole of its authority: a form can
   * change its own row, from the same seat, with something newer. "Saved"
   * keeps what the entry looked like, for the form beside it that matched.
   */
  await db.execute(sql`
    with before as (
      select state, entity_id, details from ${liveEntries}
      where id = ${input.id} and expires_at > now()
    ), written as (
      insert into ${liveEntries}
        (id, group_id, participant_id, state, entity, entity_id, details, seq, expires_at)
      values (
        ${input.id}, ${groupId}, ${participantId}, ${state}, ${about.entity},
        ${about.entityId}, ${details}::jsonb, ${input.seq}, ${expiry}
      )
      on conflict (id) do update set
        state = excluded.state,
        entity = excluded.entity,
        entity_id = excluded.entity_id,
        details = case when excluded.state = 'saved'
          then ${liveEntries}.details else excluded.details end,
        seq = excluded.seq,
        expires_at = excluded.expires_at
      where ${liveEntries}.group_id = excluded.group_id
        and ${liveEntries}.participant_id = excluded.participant_id
        and ${liveEntries}.seq < excluded.seq
      returning state, entity_id, details
    )
    select pg_notify(${LIVE_CHANNEL}, ${notice}) from written
    where not exists (
      select 1 from before
      where before.state = written.state
        and before.entity_id is not distinct from written.entity_id
        and before.details is not distinct from written.details
    )
  `);
}

async function isEntryOf(
  db: Database,
  groupId: string,
  { entity, entityId }: { entity: "expense" | "settlement"; entityId: string },
): Promise<boolean> {
  const table = entity === "expense" ? expenses : settlements;
  const [row] = await db
    .select({ id: table.id })
    .from(table)
    .where(
      and(
        eq(table.id, entityId),
        eq(table.groupId, groupId),
        isNull(table.deletedAt),
      ),
    );
  return row !== undefined;
}

/** The forms other people in the group have open, the oldest first. */
export async function readLiveEntries(
  access: GroupAccess,
  options: { db?: Database } = {},
): Promise<LiveEntry[]> {
  const db = options.db ?? getDb();
  const rows = await db
    .select({
      id: liveEntries.id,
      state: liveEntries.state,
      entity: liveEntries.entity,
      entityId: liveEntries.entityId,
      details: liveEntries.details,
      whoId: participants.id,
      whoName: participants.displayName,
      ttl: sql<number>`ceil(extract(epoch from ${liveEntries.expiresAt} - now()))::int`,
    })
    .from(liveEntries)
    .innerJoin(participants, eq(participants.id, liveEntries.participantId))
    .where(
      and(
        eq(liveEntries.groupId, access.groupId),
        ne(liveEntries.state, "ended"),
        sql`${liveEntries.expiresAt} > now()`,
        isNull(participants.removedAt),
        // Somebody's own phone is no news to them on their laptop.
        sql`${liveEntries.participantId} is distinct from ${access.participantId}`,
      ),
    )
    .orderBy(liveEntries.startedAt, liveEntries.id)
    .limit(MAX_SHOWN);
  if (rows.length === 0) return [];

  const people = rows.some((row) => row.details)
    ? await peopleOf(db, access.groupId)
    : [];
  return rows.map((row) => ({
    id: row.id,
    state: row.state as LiveEntry["state"],
    who: { id: row.whoId, name: row.whoName },
    entity: row.entity as LiveEntry["entity"],
    entityId: row.entityId,
    details: row.details && named(row.details, people),
    ttl: Math.max(1, row.ttl),
  }));
}

function named(
  { payerIds, toId, includedIds, ...rest }: LiveEntryDraft,
  people: readonly (LivePerson & { here: boolean })[],
): LiveEntry["details"] {
  // Only people of this group: the ids came from somebody's browser.
  const known = (ids: readonly string[]): LivePerson[] => {
    const wanted = new Set(ids);
    return people
      .filter(({ id }) => wanted.has(id))
      .map(({ id, name }) => ({ id, name }));
  };
  const included = known(includedIds);
  const includes = new Set(included.map(({ id }) => id));
  return {
    ...rest,
    payers: known(payerIds),
    to: toId === null ? null : (known([toId])[0] ?? null),
    included,
    everyone:
      included.length > 0 &&
      people.every(({ id, here }) => !here || includes.has(id)),
  };
}

async function peopleOf(db: Database, groupId: string) {
  const rows = await db
    .select({
      id: participants.id,
      name: participants.displayName,
      removedAt: participants.removedAt,
    })
    .from(participants)
    .where(eq(participants.groupId, groupId))
    .orderBy(participants.createdAt, participants.id);
  return rows.map(({ id, name, removedAt }) => ({
    id,
    name,
    here: removedAt === null,
  }));
}

/** Rows nobody believes any more. By the next write, and nightly. */
export async function pruneLiveEntries(
  options: { db?: Database } = {},
): Promise<number> {
  const db = options.db ?? getDb();
  const gone = await db
    .delete(liveEntries)
    .where(lt(liveEntries.expiresAt, sql`now()`))
    .returning({ id: liveEntries.id });
  return gone.length;
}

/** Whether this account lets its groups see an entry while it is written. */
export async function sharesLiveEntries(
  userId: string,
  options: { db?: Database } = {},
): Promise<boolean> {
  const db = options.db ?? getDb();
  const [row] = await db
    .select({ on: users.sharesLiveEntries })
    .from(users)
    .where(eq(users.id, userId));
  return row?.on ?? false;
}

/** Off also takes away what is being shown at that moment. */
export async function setSharesLiveEntries(
  userId: string,
  on: boolean,
  options: { db?: Database } = {},
): Promise<void> {
  const db = options.db ?? getDb();
  await db
    .update(users)
    .set({ sharesLiveEntries: on, updatedAt: new Date() })
    .where(eq(users.id, userId));
  if (on) return;
  const gone = await db
    .delete(liveEntries)
    .where(
      inArray(
        liveEntries.participantId,
        db
          .select({ id: participants.id })
          .from(participants)
          .where(eq(participants.userId, userId)),
      ),
    )
    .returning({ groupId: liveEntries.groupId });
  for (const groupId of new Set(gone.map((row) => row.groupId))) {
    const notice = encodeNotice({ groupId, actorId: userId });
    await db.execute(sql`select pg_notify(${LIVE_CHANNEL}, ${notice})`);
  }
}
