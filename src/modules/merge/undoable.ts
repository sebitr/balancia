import "server-only";
import type { Actor } from "@/lib/security/authorization";
import type { ActivityEntry } from "@/modules/activity/service";
import { undoableUntil } from "@/modules/groups/merge";

/**
 * Which merge lines carry Undo for this reader, and until when (F5, F6): the
 * two who agreed to a merge, for its thirty days, and nobody else — Chloe
 * reads the same line without it. Keyed by the activity row, whose `entityId`
 * is the merge. None for an API key, which can answer no merge.
 */
export async function undoableMerges(
  actor: Actor,
  entries: readonly ActivityEntry[],
): Promise<ReadonlyMap<string, { mergeId: string; until: string }>> {
  const found = new Map<string, { mergeId: string; until: string }>();
  if (actor.kind !== "user" || actor.viaApiToken) return found;
  for (const entry of entries) {
    if (entry.action !== "participant.merged" || !entry.entityId) continue;
    const until = await undoableUntil(actor.userId, entry.entityId);
    if (until) {
      found.set(entry.id, {
        mergeId: entry.entityId,
        until: until.toISOString(),
      });
    }
  }
  return found;
}
