import "server-only";
import { eq } from "drizzle-orm";
import { getDb, type Database } from "@/lib/db/client";
import { instanceSettings } from "@/lib/db/schema";

/**
 * The administrator's switch for earlier versions of groups.
 *
 * In `instance_settings` rather than in the environment, for the reason that
 * table exists: it is a decision an administrator makes at run time, for the
 * whole installation, from Settings → Administration, and nothing about the
 * deployment depends on it. On by default — a row that is not there yet reads
 * as on — because it sends nothing anywhere and it is what lets an owner get
 * a group back after a mistake (`docs/design/group-snapshots.md`, question 2).
 *
 * Off means no version is taken from the next night on. The versions already
 * kept are not deleted by the switch: they stay viewable, a copy can still be
 * made from them, and they age out by the same tiers, down to the newest of
 * each group, which goes with its group — and a group deleted while it is
 * off is not held for its owner to restore, its versions going with it, as
 * the delete confirmation then says (`deleted.ts`). A switch that deleted
 * months of other people's history would not be a switch that flicks back; an
 * administrator who wants them gone now deletes the table's rows, and
 * `docs/backup-and-restore.md` says how.
 *
 * Read fresh each time: the sweep asks once an hour and the screens once a
 * render, which is nothing beside what they read anyway.
 */
export async function groupSnapshotsEnabled(
  options: { db?: Database } = {},
): Promise<boolean> {
  const db = options.db ?? getDb();
  const [row] = await db
    .select({ enabled: instanceSettings.groupSnapshotsEnabled })
    .from(instanceSettings)
    .where(eq(instanceSettings.id, 1))
    .limit(1);
  return row?.enabled ?? true;
}

/**
 * Moves the switch. Who may is decided above this, in the Server Action;
 * this is the write.
 */
export async function setGroupSnapshotsEnabled(
  enabled: boolean,
  options: { db?: Database; now?: Date } = {},
): Promise<void> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const values = {
    groupSnapshotsEnabled: enabled,
    groupSnapshotsChangedAt: now,
    updatedAt: now,
  };
  await db
    .insert(instanceSettings)
    .values({ id: 1, ...values })
    .onConflictDoUpdate({ target: instanceSettings.id, set: values });
}
