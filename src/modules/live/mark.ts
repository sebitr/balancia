import "server-only";
import { createHash } from "node:crypto";
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { getDb, type Database } from "@/lib/db/client";
import { activityEvents } from "@/lib/db/schema";
import { getEnv } from "@/lib/env";
import type { GroupAccess } from "@/lib/security/authorization";
import type { ActivityAction } from "@/modules/activity/service";
import { readerIdOf } from "./notice";

/**
 * How far a page had read, so that what came after can be counted later.
 *
 * The obvious mark is a moment, and it misses changes. A change carries the
 * time it was written at and becomes visible when it commits, so one that was
 * still being written while the page was read has an earlier time than the page
 * and was not on it. The server's clock, the browser's and the database's
 * agree on nothing either.
 *
 * So the mark is a count: how many changes by other people the database showed
 * at that moment. Later the same question is asked again and the difference is
 * what the page has not shown, whatever order things committed in. Counted
 * from a few minutes before the render, by the database's own clock, so that
 * the answer reads a handful of rows off the group's index and not its whole
 * history. The minutes only have to be longer than a change takes from writing
 * its row to committing, which is milliseconds, and a transaction left idle is
 * ended after one (`IDLE_IN_TRANSACTION_TIMEOUT_MS` in `lib/db/client.ts`).
 */
const LOOK_BACK_SECONDS = 5 * 60;

/**
 * Which changes a screen is about.
 *
 * `all` is every line of the group's Activity, for the screens that list them.
 * `transactions` is for the list of them, which also has a row for the group's
 * recurring rules.
 * `money` is for the ones that show entries and balances: a reminder somebody
 * sent changes nothing there, and a button that brought up the same screen
 * again would have been untrue.
 */
export type MarkScope = "all" | "transactions" | "money";

const MONEY_ACTIONS: ActivityAction[] = [
  "expense.created",
  "expense.updated",
  "expense.deleted",
  "expense.restored",
  "settlement.created",
  "settlement.updated",
  "settlement.deleted",
  "settlement.restored",
  "recurring.generated",
  "import.completed",
  // The names on the entries, the currency they are told in, and whether any
  // can still be added.
  "participant.created",
  "participant.updated",
  "participant.removed",
  "participant.restored",
  "participant.merged",
  "participant.merge_undone",
  "group.updated",
  "group.archived",
];

const TRANSACTIONS_ACTIONS: ActivityAction[] = [
  ...MONEY_ACTIONS,
  "recurring.created",
  "recurring.updated",
  "recurring.deleted",
  "recurring.restored",
];

const ACTIONS: Record<MarkScope, ActivityAction[] | null> = {
  all: null,
  transactions: TRANSACTIONS_ACTIONS,
  money: MONEY_ACTIONS,
};

export interface GroupMark {
  /** Seconds since the epoch, on the database's clock. */
  readonly since: number;
  readonly seen: number;
  readonly scope: MarkScope;
  /**
   * Whose page it is; see `readerTag`. The count leaves out the reader's own
   * changes, so it means nothing to anybody else, and the cookies a page is
   * read with are not always the ones its stream is opened with: a guest can
   * take their seat into an account in the next tab.
   */
  readonly reader: string;
}

/**
 * Enough of a reader to tell them from another, and not who they are: the mark
 * is part of the stream's address, and addresses are what proxies log. The
 * group is in it so that one person's tags do not match across their groups.
 */
export function readerTag(access: GroupAccess): string {
  return createHash("sha256")
    .update(`${access.groupId} ${readerIdOf(access.actor)}`)
    .digest("hex")
    .slice(0, 16);
}

/** Null for anything `readGroupMark` did not write. */
export function parseGroupMark(raw: string | null): GroupMark | null {
  const match =
    /^(\d{1,12})\.(\d{1,9})\.(all|transactions|money)\.([0-9a-f]{16})$/.exec(
      raw ?? "",
    );
  if (!match) return null;
  return {
    since: Number(match[1]),
    seen: Number(match[2]),
    scope: match[3] as MarkScope,
    reader: match[4]!,
  };
}

/** Changes to the group by anybody but the reader. */
function changesByOthers(
  access: GroupAccess,
  since: SQL,
  scope: MarkScope,
): SQL | undefined {
  const { actor } = access;
  const actions = ACTIONS[scope];
  return and(
    eq(activityEvents.groupId, access.groupId),
    sql`${activityEvents.createdAt} > to_timestamp(${since})`,
    // The half of a change of kind that Activity folds into the other half;
    // see `foldConversions`. One act, so one change.
    sql`${activityEvents.metadata} ->> 'replacedBy' is null`,
    actions ? inArray(activityEvents.action, actions) : undefined,
    actor.kind === "guest"
      ? sql`${activityEvents.actorParticipantId} is distinct from ${actor.participantId}`
      : sql`${activityEvents.actorUserId} is distinct from ${actor.userId}`,
  );
}

/**
 * The mark for a page about to be read. **Ask before reading what the page
 * shows, never beside it.** A change that lands between the two is then
 * offered although it is already there, for the few milliseconds that takes;
 * the other way round it would never be offered at all.
 *
 * Null where there is nothing to listen to: a demo's database lives in memory
 * and belongs to one visitor.
 */
export async function readGroupMark(
  access: GroupAccess,
  scope: MarkScope,
  options: { db?: Database } = {},
): Promise<string | null> {
  if (getEnv().DEMO_MODE) return null;
  const db = options.db ?? getDb();
  const { rows } = await db.execute<{ since: string; seen: number }>(sql`
    with base as (
      select floor(extract(epoch from clock_timestamp()))::bigint
        - ${LOOK_BACK_SECONDS}::int as since
    )
    select base.since::text as since, (
      select count(*)::int from ${activityEvents}
      where ${changesByOthers(access, sql`base.since`, scope)}
    ) as seen
    from base
  `);
  const row = rows[0];
  return row ? `${row.since}.${row.seen}.${scope}.${readerTag(access)}` : null;
}

/** How many changes by others there are that a page with this mark lacks. */
export async function countChangesSince(
  access: GroupAccess,
  mark: GroupMark,
  options: { db?: Database } = {},
): Promise<number> {
  const db = options.db ?? getDb();
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(activityEvents)
    .where(changesByOthers(access, sql`${mark.since}::bigint`, mark.scope));
  return Math.max(0, (row?.count ?? 0) - mark.seen);
}
