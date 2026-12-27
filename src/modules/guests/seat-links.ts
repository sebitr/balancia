import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { guestInvitations, guestSessions } from "@/lib/db/schema";
import { retireSeatRequestNotifications } from "@/modules/notifications/events";
import { dropSeatPayouts } from "@/modules/payouts/seat";

/**
 * A place with an account on it has no other way in.
 *
 * Every path that gives an existing place to an account calls this, and so does
 * closing the account, for each place it holds: not only the link or session
 * a claim came through, but whatever stands on the seat
 * — its personal link, a request asking somebody else to take it, and every
 * guest session — and how the guest on it was paid back, which the account now
 * answers for. Left behind, a row reads as live again the day the account is
 * closed and the place is nobody's.
 *
 * Call it inside the caller's transaction, holding the seat's row: after the
 * claim's UPDATE that sets `userId`. The lock lasts until commit, so anything that
 * makes a link under a lock on the same row has either committed, and is
 * retired here, or waits and then finds the account.
 */
export async function retireSeatLinks(
  tx: Database,
  participantId: string,
  now: Date,
): Promise<void> {
  const retired = await tx
    .update(guestInvitations)
    .set({ revokedAt: now })
    .where(
      and(
        eq(guestInvitations.participantId, participantId),
        isNull(guestInvitations.revokedAt),
      ),
    )
    .returning({ id: guestInvitations.id });
  // By seat rather than by the links just retired: a session can outlive a
  // link that was retired earlier without it.
  await tx
    .update(guestSessions)
    .set({ revokedAt: now })
    .where(
      and(
        eq(guestSessions.participantId, participantId),
        isNull(guestSessions.revokedAt),
      ),
    );
  await retireSeatRequestNotifications(
    tx,
    retired.map((invitation) => invitation.id),
  );
  await dropSeatPayouts(tx, participantId);
}
