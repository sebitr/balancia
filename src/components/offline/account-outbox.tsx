"use client";

import { DeviceActorProvider } from "./device-actor";
import { OutboxFlusher } from "./outbox-flusher";
import { PendingStrip } from "./pending-strip";

/**
 * The queue as Home has it: sent from here too, and every group's changes
 * listed. Nothing in it belongs to a group on screen, so the actor names none.
 */
export function AccountOutbox({ userId }: { userId: string }) {
  return (
    <DeviceActorProvider userId={userId} groupId="" participantId={null}>
      <PendingStrip elsewhere="all" />
      <OutboxFlusher />
    </DeviceActorProvider>
  );
}
