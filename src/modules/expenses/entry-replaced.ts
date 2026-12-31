import "server-only";
import { and, desc, eq } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { activityEvents } from "@/lib/db/schema";

/**
 * An entry that was replaced rather than deleted cannot be put back on its own.
 *
 * Changing an expense into a repayment, or the other way round, writes the new
 * entry and deletes the old one, and the deletion records which entry took its
 * place. Restoring the old one would leave both alive and count the same money
 * twice, so both restores ask here first. It used to be asked by the callers:
 * the Activity screen offered no button and the assistant tools had a check of
 * their own, which left the REST routes with neither.
 */
export class EntryReplacedError extends Error {
  /** Maps to `serverErrors.entryReplaced` — see `@/lib/server-errors`. */
  readonly code = "entryReplaced";

  constructor() {
    super(
      "That entry was not deleted: somebody changed its type and it was replaced by another entry. Putting it back would count the money twice.",
    );
    this.name = "EntryReplacedError";
  }
}

/**
 * The entry written in this one's place, by its latest deletion, or null when
 * it was simply deleted.
 *
 * Read inside the transaction that has already locked the entry's row, so a
 * change of type finishing at the same moment has recorded its deletion.
 */
export async function replacementOf(
  tx: Database,
  groupId: string,
  kind: "expense" | "settlement",
  entryId: string,
): Promise<string | null> {
  const [deletion] = await tx
    .select({ metadata: activityEvents.metadata })
    .from(activityEvents)
    .where(
      and(
        eq(activityEvents.groupId, groupId),
        eq(activityEvents.action, `${kind}.deleted`),
        eq(activityEvents.entityId, entryId),
      ),
    )
    .orderBy(desc(activityEvents.createdAt))
    .limit(1);
  const metadata = deletion?.metadata as { replacedBy?: unknown } | null;
  return typeof metadata?.replacedBy === "string" ? metadata.replacedBy : null;
}
