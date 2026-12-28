import "server-only";
import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  lte,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { getDb, type Database } from "@/lib/db/client";
import {
  activityEvents,
  groups,
  groupSnapshots,
  participants,
} from "@/lib/db/schema";
import { errorForLog } from "@/lib/error-for-log";
import { publish, QUEUES, type SnapshotTakePayload } from "@/lib/jobs/queue";
import { logger } from "@/lib/logger";
import {
  requirePermission,
  type GroupAccess,
} from "@/lib/security/authorization";
import { todayInZone } from "@/lib/timezones";
import {
  assembleGroupExport,
  type GroupExport,
} from "@/modules/exports/service";
import { MAX_RESTORE_BYTES } from "./schema";
import { groupSnapshotsEnabled } from "./settings";
import { coversDayFor, isNightlyHour, selectVersionsToPrune } from "./tiers";
import { arrangeVersions, type ArrangedVersions } from "./versions";

/**
 * Earlier versions of every group, kept on this server
 * (`docs/design/group-snapshots.md` §4.8, step 3 of §6).
 *
 * Every night, at three in the group's own timezone, the group's export is
 * built and kept if it differs from the last one kept; then the versions the
 * tiers no longer want are deleted (`tiers.ts`). A copy can be made from any
 * of them (`copy.ts`), by the same restorer as a group taken out of a cloud
 * backup.
 *
 * ## Not a backup
 *
 * The server can read every one of these, so they answer "undo last week" and
 * nothing else. They are lost with the server, readable by its operator, and
 * nothing on a screen or in a document may suggest otherwise. The backup is
 * the owner's encrypted cloud copy.
 *
 * ## What is kept
 *
 * `buildGroupExport`'s output, field for field, with every e-mail address
 * taken out (§4.5, question 9): a copy needs names, the owner types an
 * address again when they invite somebody, and an address is the field most
 * likely to be asked to be forgotten. Nothing that is not in the export is
 * kept — no account id, no token, no receipt file.
 *
 * ## The take never throws at the queue
 *
 * As a cloud backup's run does not (`runBackup`): every outcome is logged here
 * and returned, and the job finishes. pg-boss's own retry is immediate, which
 * is no help to a group whose export failed for a reason that will still be
 * there in a second; tomorrow night's take is the retry.
 *
 * ## Cheap when nothing changed
 *
 * The sweep asks every group at its hour, because each needs pruning as the
 * days move on whether it changed or not. A take then builds the export only
 * when the group's activity has moved since the newest version, or when that
 * version is a week old: the activity is written in the same transaction as
 * every change, so it is a good filter, and the weekly look is for anything
 * that changes the export without a line (an account renamed, say). The
 * hash of what would be kept is the truth either way. An archived group is
 * never built at all: it does not change.
 */

/** A version is looked at again after this long, whatever the activity says. */
const LOOK_AGAIN_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/** The most groups one sweep queues, so one tick is bounded. */
const SWEEP_LIMIT = 10_000;

/** The export, as it is kept: the same, without the addresses. */
export function withoutAddresses(exported: GroupExport): GroupExport {
  return {
    ...exported,
    participants: exported.participants.map((person) => ({
      ...person,
      email: null,
    })),
  };
}

/**
 * A fingerprint of what is kept, blind to when it was taken: the moment of
 * the export is the one field blanked, as for a cloud backup's hash
 * (`contentHashOf`), so a group nobody touched hashes the same every night.
 */
export function versionHash(kept: GroupExport): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        ...kept,
        balancia: { ...kept.balancia, exportedAt: "" },
      }),
    )
    .digest("hex");
}

/**
 * The export as it is stored: JSON, gzipped. Null when the JSON is larger than
 * a copy can be made from (`MAX_RESTORE_BYTES`) — a version nobody could
 * restore is not worth keeping, and keeping it would only hide that.
 */
export function encodeVersion(kept: GroupExport): Buffer | null {
  const json = Buffer.from(JSON.stringify(kept), "utf8");
  if (json.byteLength > MAX_RESTORE_BYTES) return null;
  return gzipSync(json, { level: 9 });
}

/**
 * The export back out of its bytes. Bounded by the restorer's own ceiling, so
 * that a row which somehow inflates without end cannot take the process with
 * it; the restorer checks what comes out as it checks any file.
 */
export function decodeVersion(data: Buffer): unknown {
  const json = gunzipSync(data, { maxOutputLength: MAX_RESTORE_BYTES });
  return JSON.parse(json.toString("utf8")) as unknown;
}

export type TakeOutcome =
  /** A new version was kept. */
  | { readonly status: "written"; readonly pruned: number }
  /** The group was the same as its newest version; nothing kept. */
  | { readonly status: "unchanged"; readonly pruned: number }
  /**
   * Not built: archived, no activity since the newest, or the switch is off.
   * Only pruned.
   */
  | { readonly status: "skipped"; readonly pruned: number }
  /** The group is gone. */
  | { readonly status: "gone"; readonly pruned: 0 }
  /** Something failed; logged. */
  | { readonly status: "failed"; readonly pruned: number };

export interface GroupRow {
  readonly id: string;
  readonly name: string;
  readonly currencyMode: "separate" | "converted";
  readonly baseCurrency: string | null;
  readonly timezone: string;
  readonly archivedAt: Date | null;
  readonly defaultSplit: unknown;
}

export async function readGroup(
  db: Database,
  groupId: string,
): Promise<GroupRow | null> {
  const [group] = await db
    .select({
      id: groups.id,
      name: groups.name,
      currencyMode: groups.currencyMode,
      baseCurrency: groups.baseCurrency,
      timezone: groups.timezone,
      archivedAt: groups.archivedAt,
      defaultSplit: groups.defaultSplit,
    })
    .from(groups)
    .where(eq(groups.id, groupId))
    .limit(1);
  return group ?? null;
}

/** Activity that is not a change to what the export holds. */
const NOT_A_CHANGE = ["group.copied", "reminder.sent"] as const;

/** Whether the group may differ from its newest version. */
async function mayHaveChanged(
  db: Database,
  groupId: string,
  newest: { takenAt: Date } | undefined,
  now: Date,
): Promise<boolean> {
  if (!newest) return true;
  if (now.getTime() - newest.takenAt.getTime() >= LOOK_AGAIN_AFTER_MS) {
    return true;
  }
  const [moved] = await db
    .select({ id: activityEvents.id })
    .from(activityEvents)
    .where(
      and(
        eq(activityEvents.groupId, groupId),
        gt(activityEvents.createdAt, newest.takenAt),
        notInArray(activityEvents.action, [...NOT_A_CHANGE]),
      ),
    )
    .limit(1);
  return moved !== undefined;
}

/**
 * Deletes the versions of one group the tiers no longer keep, and says how
 * many went. The tiers are worked out in the group's timezone today.
 */
export async function pruneGroupVersions(
  groupId: string,
  timezone: string,
  options: { db?: Database; now?: Date } = {},
): Promise<number> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const kept = await db
    .select({
      id: groupSnapshots.id,
      coversDay: groupSnapshots.coversDay,
      takenAt: groupSnapshots.takenAt,
    })
    .from(groupSnapshots)
    .where(eq(groupSnapshots.groupId, groupId));
  const stale = selectVersionsToPrune(kept, timezone, now);
  if (stale.length === 0) return 0;
  const deleted = await db
    .delete(groupSnapshots)
    .where(
      and(
        eq(groupSnapshots.groupId, groupId),
        inArray(groupSnapshots.id, stale),
      ),
    )
    .returning({ id: groupSnapshots.id });
  return deleted.length;
}

/**
 * Tonight's version of one group: built if it may have changed, kept if it
 * did, then the rest pruned by the tiers. `snapshot.take` runs this.
 *
 * Never throws. Two takes of one group at once — a sweep and a retry — are
 * kept apart by a lock on the group for the write, and the second finds the
 * first's version and keeps nothing.
 */
export async function takeGroupVersion(
  groupId: string,
  options: { db?: Database; now?: Date } = {},
): Promise<TakeOutcome> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const log = logger.child({ module: "snapshots", groupId });

  let pruned = 0;
  try {
    const group = await readGroup(db, groupId);
    if (!group) return { status: "gone", pruned: 0 };

    let status: "written" | "unchanged" | "skipped" = "skipped";
    const [newest] = await db
      .select({ takenAt: groupSnapshots.takenAt })
      .from(groupSnapshots)
      .where(eq(groupSnapshots.groupId, groupId))
      .orderBy(desc(groupSnapshots.takenAt))
      .limit(1);

    if (
      group.archivedAt === null &&
      (await groupSnapshotsEnabled({ db })) &&
      (await mayHaveChanged(db, groupId, newest, now))
    ) {
      const kept = withoutAddresses(
        await assembleGroupExport({ groupId, group }, { db, now }),
      );
      const hash = versionHash(kept);
      const written = await db.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`snapshot:${groupId}`}, 0))`,
        );
        const [latest] = await tx
          .select({ contentHash: groupSnapshots.contentHash })
          .from(groupSnapshots)
          .where(eq(groupSnapshots.groupId, groupId))
          .orderBy(desc(groupSnapshots.takenAt))
          .limit(1);
        if (latest?.contentHash === hash) return "unchanged" as const;
        const data = encodeVersion(kept);
        if (!data) return "too-large" as const;
        await tx.insert(groupSnapshots).values({
          groupId,
          takenAt: now,
          coversDay: coversDayFor(now, group.timezone),
          contentHash: hash,
          byteSize: data.byteLength,
          formatVersion: kept.balancia.exportVersion,
          entryCount: kept.expenses.length + kept.settlements.length,
          data,
        });
        return "written" as const;
      });
      if (written === "too-large") {
        log.warn(
          { entries: kept.expenses.length + kept.settlements.length },
          "A group is too large to keep an earlier version of",
        );
      } else {
        status = written;
      }
    }

    // After the write, never before: a failure to prune must not cost the new
    // version, and a failure to write must not cost an old one.
    pruned = await pruneGroupVersions(groupId, group.timezone, { db, now });
    if (status === "written" || pruned > 0) {
      log.info({ status, pruned }, "Earlier version of a group kept");
    }
    return { status, pruned };
  } catch (error) {
    log.error(
      { err: errorForLog(error) },
      "An earlier version of a group could not be kept",
    );
    return { status: "failed", pruned };
  }
}

/**
 * Queues tonight's take for every group whose clock has just reached the
 * night's hour. `snapshot.sweep` runs this hourly, at a quarter past, so a
 * zone an hour from UTC is reached at 03:15 its time and a zone half an hour
 * off at 03:45; a group's day ends where the group is (question 12).
 *
 * A group is queued when it is open and versions are being kept, or when it
 * already has versions, which still need pruning as the days pass — the
 * switch stops new versions, not the tiers, and an archived group's versions
 * age out like any other's.
 *
 * A zone whose clock skips the hour on the night summer time starts misses
 * that one night, as an hour that does not happen there. Nothing is lost: the
 * next night's version holds both days' changes.
 */
export async function sweepGroupVersions(
  options: { db?: Database; now?: Date } = {},
): Promise<{ queued: number }> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();

  const zones = await db
    .selectDistinct({ timezone: groups.timezone })
    .from(groups);
  const due = zones
    .map((row) => row.timezone)
    .filter((zone) => isNightlyHour(zone, now));
  if (due.length === 0) return { queued: 0 };

  const enabled = await groupSnapshotsEnabled({ db });
  const hasVersions = sql`exists (select 1 from ${groupSnapshots} where ${groupSnapshots.groupId} = ${groups.id})`;
  const rows = await db
    .select({ id: groups.id })
    .from(groups)
    .where(
      and(
        inArray(groups.timezone, due),
        enabled ? or(isNull(groups.archivedAt), hasVersions) : hasVersions,
      ),
    )
    .orderBy(asc(groups.id))
    .limit(SWEEP_LIMIT);

  let queued = 0;
  for (const { id } of rows) {
    const payload: SnapshotTakePayload = { groupId: id };
    const sent = await publish(QUEUES.snapshotTake, payload, {
      singletonKey: id,
      retryLimit: 0,
      // Tomorrow night's sweep is the retry; a take still waiting by then
      // has nothing left to add.
      expireInSeconds: 6 * 60 * 60,
    }).catch((error: unknown) => {
      logger.warn(
        { module: "snapshots", err: errorForLog(error) },
        "Could not queue an earlier version of a group",
      );
      return null;
    });
    if (sent !== null) queued += 1;
  }
  return { queued };
}

/** One version in the list, before it is arranged. */
interface VersionListing {
  readonly id: string;
  readonly coversDay: string;
  readonly takenAt: Date;
  readonly entryCount: number;
  readonly lastChangedBy: string | null;
  readonly lastChangedByUserId: string | null;
}

export interface EarlierVersions extends ArrangedVersions {
  /** Whether versions are still being kept on this server. */
  readonly keeping: boolean;
  /** Today in the group's zone, for the screen's own sums. */
  readonly today: string;
  readonly count: number;
}

/**
 * Frame S1: the versions of the group the reader may look at, arranged.
 *
 * Who last changed something before each is read from the activity, not kept
 * with the version: the activity is the group's own record and is never
 * pruned, and a version holds nothing the export does not.
 */
export async function listEarlierVersions(
  access: GroupAccess,
  options: { db?: Database; now?: Date } = {},
): Promise<EarlierVersions> {
  requirePermission(access, "viewEarlierVersions");
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();

  /*
   * Joined, and never a subquery written as a column of the select. Drizzle
   * drops the table's name from every column inside a selected `sql` when the
   * query reads one table, so `a.group_id = ${groupSnapshots.groupId}` became
   * `a.group_id = "group_id"`: true of every row, and the name printed was
   * whoever had last changed anything in any group on the server.
   *
   * The name is the one on their place in the group, as in Activity
   * (`actorOf`), and the label the event kept only where there is no place.
   */
  const seat = alias(participants, "seat");
  const accountSeat = alias(participants, "account_seat");
  const lastChange = db
    .select({
      name: sql<
        string | null
      >`coalesce(${seat.displayName}, ${accountSeat.displayName}, ${activityEvents.actorLabel})`.as(
        "last_changed_by",
      ),
      userId: activityEvents.actorUserId,
    })
    .from(activityEvents)
    .leftJoin(seat, eq(seat.id, activityEvents.actorParticipantId))
    .leftJoin(
      accountSeat,
      and(
        eq(accountSeat.groupId, activityEvents.groupId),
        eq(accountSeat.userId, activityEvents.actorUserId),
      ),
    )
    .where(
      and(
        eq(activityEvents.groupId, groupSnapshots.groupId),
        lte(activityEvents.createdAt, groupSnapshots.takenAt),
        ne(activityEvents.actorType, "system"),
        notInArray(activityEvents.action, ["group.copied", "reminder.sent"]),
      ),
    )
    .orderBy(desc(activityEvents.createdAt), desc(activityEvents.id))
    .limit(1)
    .as("last_change");

  const [rows, keeping] = await Promise.all([
    db
      .select({
        id: groupSnapshots.id,
        coversDay: groupSnapshots.coversDay,
        takenAt: groupSnapshots.takenAt,
        entryCount: groupSnapshots.entryCount,
        lastChangedBy: lastChange.name,
        lastChangedByUserId: lastChange.userId,
      })
      .from(groupSnapshots)
      .leftJoinLateral(lastChange, sql`true`)
      .where(eq(groupSnapshots.groupId, access.groupId))
      .orderBy(desc(groupSnapshots.coversDay), desc(groupSnapshots.takenAt))
      .then((found): VersionListing[] => found),
    groupSnapshotsEnabled({ db }),
  ]);

  const readerId = access.actor.kind === "user" ? access.actor.userId : null;
  const today = todayInZone(access.group.timezone, now);
  const arranged = arrangeVersions(
    rows.map((row) => ({
      id: row.id,
      coversDay: row.coversDay,
      entryCount: row.entryCount,
      lastChangedBy: row.lastChangedBy
        ? {
            name: row.lastChangedBy,
            isReader: readerId !== null && row.lastChangedByUserId === readerId,
          }
        : null,
    })),
    today,
    { keeping },
  );
  return { ...arranged, keeping, today, count: rows.length };
}

const idSchema = z.guid();

export interface EarlierVersion {
  readonly id: string;
  readonly coversDay: string;
  readonly takenAt: Date;
  readonly entryCount: number;
  /** The export as it was kept, unchecked: read it as data, not as truth. */
  readonly content: unknown;
}

/**
 * One version of the reader's group, opened. Null for a version that is not
 * there or not this group's, alike: an id from another group answers the
 * same as one that never existed.
 */
export async function readEarlierVersion(
  access: GroupAccess,
  versionId: string,
  options: { db?: Database } = {},
): Promise<EarlierVersion | null> {
  requirePermission(access, "viewEarlierVersions");
  if (!idSchema.safeParse(versionId).success) return null;
  const db = options.db ?? getDb();
  const [row] = await db
    .select({
      id: groupSnapshots.id,
      coversDay: groupSnapshots.coversDay,
      takenAt: groupSnapshots.takenAt,
      entryCount: groupSnapshots.entryCount,
      data: groupSnapshots.data,
    })
    .from(groupSnapshots)
    .where(
      and(
        eq(groupSnapshots.id, versionId.toLowerCase()),
        eq(groupSnapshots.groupId, access.groupId),
      ),
    )
    .limit(1);
  if (!row) return null;
  return {
    id: row.id,
    coversDay: row.coversDay,
    takenAt: row.takenAt,
    entryCount: row.entryCount,
    content: decodeVersion(row.data),
  };
}

export interface EarlierVersionsSummary {
  readonly count: number;
  /** The day the newest version stands for, if there is one. */
  readonly newest: string | null;
  readonly keeping: boolean;
}

/**
 * What the settings card says (frames S1 and S7): how many versions there
 * are, the newest, and whether more are being kept. Two small reads, so the
 * settings screen does not open the list to draw one card.
 */
export async function summarizeEarlierVersions(
  access: GroupAccess,
  options: { db?: Database } = {},
): Promise<EarlierVersionsSummary> {
  requirePermission(access, "viewEarlierVersions");
  const db = options.db ?? getDb();
  const [[row], keeping] = await Promise.all([
    db
      .select({
        count: sql<number>`count(*)::int`,
        newest: sql<string | null>`max(${groupSnapshots.coversDay})::text`,
      })
      .from(groupSnapshots)
      .where(eq(groupSnapshots.groupId, access.groupId)),
    groupSnapshotsEnabled({ db }),
  ]);
  return { count: row?.count ?? 0, newest: row?.newest ?? null, keeping };
}
