import "server-only";
import { and, asc, desc, eq, gt, isNotNull, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Database } from "@/lib/db/client";
import { deletedGroups, groupSnapshots } from "@/lib/db/schema";
import { errorForLog } from "@/lib/error-for-log";
import { logger } from "@/lib/logger";
import type { UserActor } from "@/lib/security/authorization";
import { todayInZone } from "@/lib/timezones";
import { assembleGroupExport } from "@/modules/exports/service";
import {
  peopleOf,
  type VersionCopyPreview,
  type VersionCopyRefusal,
  type VersionPlace,
} from "./copy";
import { previewGroupCopy, restoreGroupAsCopy } from "./restore";
import {
  decodeVersion,
  encodeVersion,
  readGroup,
  versionHash,
  withoutAddresses,
} from "./service";
import { groupSnapshotsEnabled } from "./settings";
import { arrangeVersions, type ArrangedVersions } from "./versions";

/**
 * A group its owner deleted, kept for thirty days as the earlier versions this
 * server already had of it (`docs/design/group-snapshots.md` §4.9, frames T1
 * and T2, question 8).
 *
 * Deleting a group was the one mistake nothing could undo. It still deletes
 * the group — every row of it, for everybody in it, and its receipt files at
 * once (question 7) — but the versions the nightly take kept are moved off
 * the group onto a `deleted_groups` row before the group goes, and from there
 * the account that deleted it can make a new group out of any of them, by the
 * same restorer and on the same sheet as a copy of a live group.
 *
 * ## Who holds it
 *
 * The account that pressed Delete, and nobody else: not the other members,
 * who lost the group at the same moment, and not an administrator through
 * any screen. Restoring a group is the owner's act (§4.4), deleting it was
 * theirs too, and so is the thirty days in between. The row cascades with the
 * account, so a closed account holds nothing here.
 *
 * ## When nothing is held
 *
 *  - **The administrator's switch is off.** The switch says this server is not
 *    keeping versions of groups. Versions already kept stay while their group
 *    does (`settings.ts`); a deletion is the group ending, and holding its
 *    history on past that would be keeping more than the switch allows. The
 *    delete confirmation then says, as it always did, that deletion is final.
 *  - **The group has no version yet** — deleted before its first night. There
 *    is nothing to restore from, and the confirmation says deletion is final.
 *    A final version is not taken for it: it would be the group's only one,
 *    and holding a group the owner was told was gone for good is the one
 *    thing this must never do.
 *  - **The group went with an account that was closing** (`deleteAccount`).
 *    Nobody is left to restore it, and the person asked to leave; its versions
 *    cascade with it, as they always did.
 *
 * ## The last version
 *
 * The newest version can be a day old, and the mistake is often the last
 * thing done before the delete. So the group is built once more, inside the
 * deletion's own transaction, and kept as a final version when it differs from
 * the newest — the same export, without addresses, as every night's. If that
 * fails, the older versions are still held and the deletion still goes
 * through: the group was asked to go, and a version is a convenience.
 *
 * ## Nobody is asked into the copy
 *
 * A copy of a live group asks the members still in it to take their places
 * (`copy.ts`). Here there is no group to ask about: who still belonged to it
 * cannot be read from anything live, and the versions never hold an account.
 * The restorer comes back as themselves — the one place this row remembers is
 * theirs — and everyone else is a name until they are invited from People.
 * Receipts cannot come back either: their files went with the group. The
 * restorer skips them and the sheet says how many.
 *
 * Restoring leaves the held group where it is, so a second copy can be made
 * until the thirty days are up. Then the maintenance sweep deletes the row
 * and every version with it (`pruneDeletedGroups`).
 */

/** How long a deleted group's versions are held. */
export const DELETED_GROUP_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Moves a group's versions onto a `deleted_groups` row, held by `userId`, with
 * a final version first. Called by `deleteGroup` inside its transaction,
 * before the group row is deleted; whatever it does not move goes with the
 * group by the cascade. Says how many versions are held.
 */
export async function holdDeletedGroupVersions(
  tx: Database,
  input: {
    readonly groupId: string;
    readonly userId: string;
    /** The deleting account's own place in the group, if it has one. */
    readonly placeId: string | null;
    readonly now?: Date;
  },
): Promise<number> {
  const { groupId } = input;
  const now = input.now ?? new Date();
  if (!(await groupSnapshotsEnabled({ db: tx }))) return 0;

  // The nightly take holds the same lock while it writes, so a take that
  // started before the delete either finishes first or finds the group gone.
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`snapshot:${groupId}`}, 0))`,
  );
  const [newest] = await tx
    .select({ contentHash: groupSnapshots.contentHash })
    .from(groupSnapshots)
    .where(eq(groupSnapshots.groupId, groupId))
    .orderBy(desc(groupSnapshots.takenAt))
    .limit(1);
  if (!newest) return 0;

  const group = await readGroup(tx, groupId);
  if (!group) return 0;

  try {
    // A savepoint, so that a failure here rolls back only the final version
    // and leaves the deletion's transaction usable.
    await tx.transaction(async (savepoint) => {
      const kept = withoutAddresses(
        await assembleGroupExport({ groupId, group }, { db: savepoint, now }),
      );
      const hash = versionHash(kept);
      if (hash === newest.contentHash) return;
      const data = encodeVersion(kept);
      if (!data) return;
      await savepoint.insert(groupSnapshots).values({
        groupId,
        takenAt: now,
        // The group as it stood when it was deleted: today, where it was,
        // not the day before as a night's take stands for.
        coversDay: todayInZone(group.timezone, now),
        contentHash: hash,
        byteSize: data.byteLength,
        formatVersion: kept.balancia.exportVersion,
        entryCount: kept.expenses.length + kept.settlements.length,
        data,
      });
    });
  } catch (error) {
    logger.warn(
      { module: "snapshots", groupId, err: errorForLog(error) },
      "A deleted group's last version could not be kept; the older ones are",
    );
  }

  await tx.insert(deletedGroups).values({
    id: groupId,
    name: group.name,
    timezone: group.timezone,
    deletedByUserId: input.userId,
    deleterPlaceId: input.placeId,
    deletedAt: now,
    expiresAt: new Date(now.getTime() + DELETED_GROUP_DAYS * DAY_MS),
  });
  const moved = await tx
    .update(groupSnapshots)
    .set({ groupId: null, deletedGroupId: groupId })
    .where(eq(groupSnapshots.groupId, groupId))
    .returning({ id: groupSnapshots.id });
  return moved.length;
}

/**
 * The maintenance sweep's part: deleted groups whose thirty days are up, and
 * by the cascade every version they held. Says how many groups went.
 *
 * Idempotent — a second run finds nothing — and it never throws at the
 * queue: a failure is logged and tomorrow's run is the retry. The screens already
 * leave out a group past its day, so a late sweep shows nobody anything.
 */
export async function pruneDeletedGroups(
  now: Date = new Date(),
  options: { db?: Database } = {},
): Promise<number> {
  const db = options.db ?? getDb();
  try {
    const deleted = await db
      .delete(deletedGroups)
      .where(lte(deletedGroups.expiresAt, now))
      .returning({ id: deletedGroups.id });
    return deleted.length;
  } catch (error) {
    logger.error(
      { module: "snapshots", err: errorForLog(error) },
      "Deleted groups past their thirty days could not be removed",
    );
    return 0;
  }
}

export interface DeletedGroupListing {
  readonly id: string;
  readonly name: string;
  /** The group's zone, which its deletion day is told in. */
  readonly timezone: string;
  readonly deletedAt: Date;
  readonly expiresAt: Date;
  /** Whole days left, counting today: 30 on the day it was deleted. */
  readonly daysLeft: number;
  readonly versions: number;
}

function daysLeft(expiresAt: Date, now: Date): number {
  return Math.max(1, Math.ceil((expiresAt.getTime() - now.getTime()) / DAY_MS));
}

/** Frame T1: the groups this account deleted and still holds, newest first. */
export async function listDeletedGroups(
  userId: string,
  options: { db?: Database; now?: Date } = {},
): Promise<DeletedGroupListing[]> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const rows = await db
    .select({
      id: deletedGroups.id,
      name: deletedGroups.name,
      timezone: deletedGroups.timezone,
      deletedAt: deletedGroups.deletedAt,
      expiresAt: deletedGroups.expiresAt,
      versions: sql<number>`(
        select count(*)::int from "group_snapshots" s
        where s."deleted_group_id" = "deleted_groups"."id"
      )`,
    })
    .from(deletedGroups)
    .where(
      and(
        eq(deletedGroups.deletedByUserId, userId),
        gt(deletedGroups.expiresAt, now),
      ),
    )
    .orderBy(desc(deletedGroups.deletedAt), asc(deletedGroups.id));
  return rows
    .filter((row) => row.versions > 0)
    .map((row) => ({ ...row, daysLeft: daysLeft(row.expiresAt, now) }));
}

const idSchema = z.guid();

export interface DeletedGroup {
  readonly id: string;
  readonly name: string;
  readonly timezone: string;
  readonly deletedAt: Date;
  readonly expiresAt: Date;
  readonly daysLeft: number;
  readonly deleterPlaceId: string | null;
}

/**
 * One deleted group, if this account holds it and its days are not up. Null
 * otherwise, alike for a group that is not there, held by somebody else, or
 * expired and not yet swept: an id that is not yours answers as one that
 * never existed, as `authorizeGroup` answers.
 */
export async function readDeletedGroup(
  userId: string,
  deletedGroupId: string,
  options: { db?: Database; now?: Date } = {},
): Promise<DeletedGroup | null> {
  if (!idSchema.safeParse(deletedGroupId).success) return null;
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const [row] = await db
    .select({
      id: deletedGroups.id,
      name: deletedGroups.name,
      timezone: deletedGroups.timezone,
      deletedAt: deletedGroups.deletedAt,
      expiresAt: deletedGroups.expiresAt,
      deleterPlaceId: deletedGroups.deleterPlaceId,
    })
    .from(deletedGroups)
    .where(
      and(
        eq(deletedGroups.id, deletedGroupId.toLowerCase()),
        eq(deletedGroups.deletedByUserId, userId),
        gt(deletedGroups.expiresAt, now),
      ),
    )
    .limit(1);
  if (!row) return null;
  return { ...row, daysLeft: daysLeft(row.expiresAt, now) };
}

export interface DeletedGroupVersions extends ArrangedVersions {
  readonly group: DeletedGroup;
  readonly count: number;
}

/**
 * Frame T1, opened: a deleted group's versions, arranged as a live group's
 * are (S1). Arranged as not being kept any more, because they are not: the
 * days since the newest are days the group did not exist, not days nothing
 * changed in it, and are not called quiet. Who last changed something is not
 * known — the activity went with the group.
 */
export async function listDeletedGroupVersions(
  userId: string,
  deletedGroupId: string,
  options: { db?: Database; now?: Date } = {},
): Promise<DeletedGroupVersions | null> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const group = await readDeletedGroup(userId, deletedGroupId, { db, now });
  if (!group) return null;
  const rows = await db
    .select({
      id: groupSnapshots.id,
      coversDay: groupSnapshots.coversDay,
      entryCount: groupSnapshots.entryCount,
    })
    .from(groupSnapshots)
    .where(eq(groupSnapshots.deletedGroupId, group.id))
    .orderBy(desc(groupSnapshots.coversDay), desc(groupSnapshots.takenAt));
  const arranged = arrangeVersions(
    rows.map((row) => ({ ...row, lastChangedBy: null })),
    todayInZone(group.timezone, now),
    { keeping: false },
  );
  return { ...arranged, group, count: rows.length };
}

export interface DeletedGroupVersion {
  readonly group: DeletedGroup;
  readonly id: string;
  readonly coversDay: string;
  readonly takenAt: Date;
  readonly entryCount: number;
  /** The export as it was kept, unchecked: read it as data, not as truth. */
  readonly content: unknown;
}

/** One version of a deleted group this account holds, opened, or null. */
export async function readDeletedGroupVersion(
  userId: string,
  deletedGroupId: string,
  versionId: string,
  options: { db?: Database; now?: Date } = {},
): Promise<DeletedGroupVersion | null> {
  if (!idSchema.safeParse(versionId).success) return null;
  const db = options.db ?? getDb();
  const group = await readDeletedGroup(userId, deletedGroupId, {
    db,
    now: options.now,
  });
  if (!group) return null;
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
        isNotNull(groupSnapshots.deletedGroupId),
        eq(groupSnapshots.deletedGroupId, group.id),
      ),
    )
    .limit(1);
  if (!row) return null;
  return {
    group,
    id: row.id,
    coversDay: row.coversDay,
    takenAt: row.takenAt,
    entryCount: row.entryCount,
    content: decodeVersion(row.data),
  };
}

/** The deleting account's place in the version, if it had not left by then. */
function deleterPlace(
  group: DeletedGroup,
  places: readonly (VersionPlace & { readonly removed: boolean })[],
): VersionPlace | null {
  if (!group.deleterPlaceId) return null;
  const mine = places.find(
    (place) => place.id === group.deleterPlaceId && !place.removed,
  );
  return mine ? { id: mine.id, displayName: mine.displayName } : null;
}

/**
 * Frame T2's numbers: what a new group made from this version would bring
 * back. Nobody is asked to join, so `asked` is always empty, and receipts all
 * count as missing: their files went with the group.
 */
export async function previewCopyFromDeletedVersion(
  actor: UserActor,
  deletedGroupId: string,
  versionId: string,
  options: { db?: Database; now?: Date } = {},
): Promise<VersionCopyPreview | ({ readonly ok: false } & VersionCopyRefusal)> {
  const db = options.db ?? getDb();
  const version = await readDeletedGroupVersion(
    actor.userId,
    deletedGroupId,
    versionId,
    { db, now: options.now },
  );
  const people = version ? peopleOf(version.content) : null;
  if (!version || !people) return { ok: false, code: "gone" };

  const open = people.places.filter((place) => !place.removed);
  const you = deleterPlace(version.group, people.places);
  const preview = await previewGroupCopy(actor, version.content, {
    restorerParticipantId: you?.id ?? open[0]?.id ?? "",
    db,
    now: options.now,
  });
  if (!preview.ok) return preview;
  return {
    ...preview,
    groupName: people.name,
    coversDay: version.coversDay,
    entryCount: version.entryCount,
    peopleCount: people.places.length,
    you,
    places: open.map((place) => ({
      id: place.id,
      displayName: place.displayName,
    })),
    asked: [],
  };
}

/**
 * Makes a new group from a version of a deleted group (T2's confirm), through
 * the one restorer. Nothing else is written: there is no original to leave a
 * line in, and nobody to ask. The held group stays, so this can be done again
 * until its days are up.
 */
export async function copyFromDeletedVersion(
  actor: UserActor,
  deletedGroupId: string,
  versionId: string,
  answers: { readonly you: string; readonly name: string },
  options: { db?: Database; now?: Date } = {},
): Promise<
  | { readonly ok: true; readonly groupId: string }
  | ({ readonly ok: false } & VersionCopyRefusal)
> {
  const db = options.db ?? getDb();
  const version = await readDeletedGroupVersion(
    actor.userId,
    deletedGroupId,
    versionId,
    { db, now: options.now },
  );
  const people = version ? peopleOf(version.content) : null;
  if (!version || !people) return { ok: false, code: "gone" };

  const you = deleterPlace(version.group, people.places)?.id ?? answers.you;
  const result = await restoreGroupAsCopy(actor, version.content, {
    restorerParticipantId: you,
    name: answers.name,
    asOf: version.coversDay,
    db,
    now: options.now,
  });
  if (!result.ok) return result;
  return { ok: true, groupId: result.groupId };
}
