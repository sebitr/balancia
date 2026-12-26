import type { Actor } from "@/lib/security/authorization";

/**
 * What one process tells the others when a group changes.
 *
 * Two identifiers and nothing else: the group, and who did it. No name, no
 * amount, no word about what the change was — whoever hears it asks the
 * database, through the checks every read goes through. The second half is
 * there so that a change never comes back to the person who made it.
 *
 * It is also why an import of a thousand rows is one notice: PostgreSQL sends
 * identical payloads of one transaction once.
 */
export const LIVE_CHANNEL = "balancia_group_changed";

export interface GroupNotice {
  readonly groupId: string;
  /** See `readerIdOf`; null for what the scheduler did. */
  readonly actorId: string | null;
}

export function encodeNotice(notice: GroupNotice): string {
  return `${notice.groupId} ${notice.actorId ?? ""}`;
}

/** Null for anything this app did not write. */
export function decodeNotice(payload: string | undefined): GroupNotice | null {
  const match = /^([0-9a-f-]{36}) ([0-9a-f-]{36})?$/.exec(payload ?? "");
  return match ? { groupId: match[1]!, actorId: match[2] ?? null } : null;
}

/**
 * Who a reader is, in the terms an activity event records its actor: the
 * account, or for a guest, who has none, their place in the group.
 */
export function readerIdOf(actor: Actor): string {
  return actor.kind === "guest" ? actor.participantId : actor.userId;
}
