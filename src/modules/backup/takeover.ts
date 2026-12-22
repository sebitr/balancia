import "server-only";
import { and, eq, ne } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { backupDestinations, backupKeys } from "@/lib/db/schema";

/**
 * What becomes of cloud backup when an account is taken back.
 *
 * Setting one up needs nothing but a session: a key, a bucket, and from then
 * on the scheduler sends every group the account owns — the ones it owns next
 * year too — to that bucket, encrypted to that key. It is the same thing an
 * API key is, a borrowed session's way of outliving the session, with the
 * difference that nobody has to come back and use it. So it is ended where
 * API keys are.
 *
 * Apart from `service.ts`, and depending on nothing but the schema, so that
 * signing in does not load the queue, the storage driver and rclone.
 */

/**
 * Forgets the key and every destination. For the first proof of an address,
 * after which nothing from before it stands (`proveAddress`).
 *
 * The key as much as the destinations: left behind, it would lock the backups
 * the owner goes on to set up themselves with somebody else's key.
 */
export async function removeBackups(
  userId: string,
  options: { db: Database },
): Promise<number> {
  const { db } = options;
  const removed = await db
    .delete(backupDestinations)
    .where(eq(backupDestinations.userId, userId))
    .returning({ id: backupDestinations.id });
  await db.delete(backupKeys).where(eq(backupKeys.userId, userId));
  return removed.length;
}

/**
 * Stops every destination until its owner says it is theirs. For a reset or a
 * change of address, on an account whose address was already proved.
 *
 * Held and not deleted, because in the ordinary case they are the owner's own:
 * forgetting a password should cost a tap, not a recovery key and a walk
 * through the wizard. And held rather than left running with a warning,
 * because the next run is tonight.
 *
 * Turning the destination back on, or connecting it again, clears it
 * (`updateDestination`, `replaceCredentials`). One waiting to be reconnected
 * goes on waiting. A connection nobody finished setting up is let go.
 */
export async function holdBackups(
  userId: string,
  options: { db: Database; now?: Date },
): Promise<number> {
  const { db } = options;
  const now = options.now ?? new Date();
  await db
    .delete(backupDestinations)
    .where(
      and(
        eq(backupDestinations.userId, userId),
        eq(backupDestinations.status, "setup"),
      ),
    );
  await db
    .update(backupDestinations)
    .set({ status: "paused" })
    .where(
      and(
        eq(backupDestinations.userId, userId),
        ne(backupDestinations.status, "needs_reconnect"),
      ),
    );
  const held = await db
    .update(backupDestinations)
    .set({ heldAt: now, updatedAt: now })
    .where(eq(backupDestinations.userId, userId))
    .returning({ id: backupDestinations.id });
  return held.length;
}
