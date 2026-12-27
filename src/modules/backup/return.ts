import "server-only";
import { z } from "zod";
import { logger } from "@/lib/logger";
import {
  completeConnection,
  type ConnectDeps,
  type Connected,
} from "./connect";
import { BackupError } from "./errors";
import { isOAuthKind } from "./oauth";
import {
  isAppTrip,
  sameState,
  type PendingConnection,
  type TripDoor,
} from "./oauth-state";
import type { Seams } from "./service";

/**
 * The way back from a provider, whichever door it comes in by.
 *
 * A trip begun on the web ends at the callback, in the browser it left from. A
 * trip begun in the iPhone app passes through that same callback in a browser
 * that holds nothing, and ends when the app posts what it was handed. Both ask
 * this, so the two cannot come to differ in what they check:
 *
 *  - there is a pending connection, unexpired, which the caller has already
 *    burned by reading it;
 *  - it was begun by the person now signed in, for this provider;
 *  - the `state` is the one it was sent out with;
 *  - and the trip ends at the door it began at. The state says which that was,
 *    and it is in the sealed cookie, so neither can be made to look like the
 *    other.
 *
 * Null when any of them fails, and nothing says which: it is all "that took too
 * long, start again" to the person, and the rest is nobody's business. The
 * code and the state are never logged.
 */
export async function finishConnection(
  door: TripDoor,
  input: {
    readonly pending: PendingConnection | null;
    readonly userId: string;
    readonly kind: string;
    readonly state?: string;
    readonly code?: string;
  },
  seams: Seams & { readonly deps?: ConnectDeps } = {},
): Promise<Connected | null> {
  const { pending, userId, kind, state, code } = input;
  if (
    !pending ||
    !isOAuthKind(kind) ||
    pending.kind !== kind ||
    pending.userId !== userId ||
    !state ||
    isAppTrip(state) !== (door === "app") ||
    !sameState(pending.state, state) ||
    !code
  ) {
    logger.warn(
      { kind, door, hadCookie: pending !== null },
      "A backup callback did not match a pending connection",
    );
    return null;
  }
  const reconnect = z.uuid().safeParse(pending.reconnectId);
  try {
    return await completeConnection(
      {
        userId,
        kind,
        code,
        verifier: pending.verifier,
        reconnectId: reconnect.success ? reconnect.data : undefined,
        app: pending.app,
      },
      seams,
    );
  } catch (error) {
    if (error instanceof BackupError) {
      logger.warn(
        { kind, door, code: error.code },
        "Connecting a backup provider failed",
      );
    }
    throw error;
  }
}
