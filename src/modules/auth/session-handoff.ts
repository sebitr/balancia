import "server-only";
import { logger } from "@/lib/logger";
import { joinFromLink } from "@/modules/join/signup-join";
import { resolveGuestSessions } from "@/lib/security/guest-session";
import { findSeatsByAddress } from "@/modules/guests/found-by-address";
import {
  readGuestTokens,
  setGuestOffer,
  setSessionCookie,
  writeGuestSessions,
} from "./cookies";

/**
 * What happens to a browser the moment it becomes signed in.
 *
 * Deliberately not in `actions.ts`. Every export of a `"use server"` module is
 * a callable endpoint, and `settleNewSession` takes a user id — as an action it
 * would let anybody hand a stranger's account whatever this browser's guest
 * cookie is holding. Here it is reachable only from code that has already
 * decided who signed in.
 */

/**
 * Offers the guest seats this browser is holding, if it holds any.
 *
 * Called from every way a session begins in a browser — sign-up and sign-in,
 * password, code, passkey, Apple and single sign-on, and the confirmation link opened in the
 * browser that registered — because the session that makes a claim possible
 * arrives at different moments: an instance with SMTP configured issues none
 * until the address is verified, so for those the offer lands on the first
 * sign-in instead, on the device that holds the seats (board B4).
 *
 * It claims nothing. Every seat this device holds goes onto one checklist,
 * "Bring your groups into your account" (board B1), ticked by default, and
 * nothing is linked until the reader confirms it there
 * (`bringSeatsIntoAccount`). It used to claim the seat at the front of the
 * cookie on the spot; but a browser is not a person, and the account signing
 * in on it may not be the guest who opened the links — nobody's history is
 * attached to an account without that account's owner pressing a button
 * (§3 of `docs/design/people-across-groups.md`). That holds for a device with
 * one seat as much as for one with ten, so one seat gets the checklist too.
 *
 * The same checklist also offers the guest places somebody added with this
 * account's own address, once that address is verified (board D1,
 * `modules/guests/found-by-address.ts`), so those raise the flag as well —
 * on any browser, since what proves them is the account and not the device.
 * This is the moment an account meets them: each sign-in, the confirmation
 * link included, which is also the first moment a new address is verified.
 * An account that answers "Not now" meets them again at its next sign-in.
 *
 * Returns how many live seats were offered. Failures are logged and swallowed:
 * the authentication has already succeeded, and nobody should be left without
 * a session because the seats they hold could not be read.
 */
export async function offerGuestSeats(userId: string): Promise<number> {
  try {
    const held = await resolveGuestSessions(await readGuestTokens());
    // The dead ones buy nobody anything; the live ones stay, unlinked.
    await writeGuestSessions(held);
    const found = await findSeatsByAddress(userId, {
      except: held.map((session) => session.groupId),
    });
    const offered = held.length + found.length;
    if (offered > 0) await setGuestOffer();
    return offered;
  } catch (error) {
    logger.error({ err: error }, "Guest seats could not be offered");
    return 0;
  }
}

export interface CodeAuthResult {
  /** The group a shared link put this account into, when there was one. */
  readonly joinedGroupId: string | null;
  /** Somebody else claimed that listed name first. */
  readonly taken: boolean;
}

/**
 * Everything that follows a session being issued, wherever it came from.
 *
 * Shared by both code actions and by the passkey signup route, so that the
 * cookie, the guest offer and the group join cannot drift apart between three
 * copies of the same four lines.
 */
export async function settleNewSession(
  userId: string,
  session: { token: string; expiresAt: Date },
  input: {
    join?: { participantId: string | null; displayName: string } | undefined;
  },
): Promise<CodeAuthResult> {
  await setSessionCookie(session.token, session.expiresAt);
  await offerGuestSeats(userId);

  const joined = input.join
    ? await joinFromLink(userId, {
        participantId: input.join.participantId,
        displayName: input.join.displayName,
      })
    : null;

  return {
    joinedGroupId: joined && joined.status !== "taken" ? joined.groupId : null,
    taken: joined?.status === "taken",
  };
}
