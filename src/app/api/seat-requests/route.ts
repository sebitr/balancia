import { getCurrentUser } from "@/lib/security/actor";
import { listSeatRequests } from "@/modules/join/requests";
import { mobileApiError, noStore } from "@/app/api/mobile";
import { trackRoute } from "@/lib/metrics/http";

/**
 * The requests to take a seat that are waiting for the signed-in account:
 * the cards the web inbox draws above its list, with Accept and Not me.
 *
 * Read from the invitations, never from the `invitation.received`
 * notifications — `listSeatRequests` says why — and reading also clears any
 * of those rows whose request has gone, exactly as opening the web inbox does.
 *
 * Three rules shape the answer, and each is the web's:
 *
 *  - **Only the named account.** The query is keyed on the reader's account;
 *    nobody else's request can appear here.
 *  - **No money before Accept.** The group's name, the seat's name, who asked
 *    and when. Not the group's id either: being asked into a group is not
 *    being in it, and every route that takes a group id would refuse it.
 *  - **No other person's account id.** The inviter comes as a name and a
 *    hue; the hue is worked out on the server from their account so the
 *    face matches every other screen, and the id it came from stays here.
 *
 * Refused to every API key (`door` in `modules/api-tokens/scope.ts`): a
 * request is a way into a group, and who is let in is not a script's to
 * decide. So this reads the session and is blind to `Authorization`.
 */
export async function GET() {
  return trackRoute("/api/seat-requests", "GET", handleGet);
}

async function handleGet() {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return noStore({ error: "Sign in to continue." }, { status: 401 });
    }

    const requests = await listSeatRequests(user.userId);
    return noStore({
      requests: requests.map((entry) => ({
        id: entry.id,
        groupName: entry.groupName,
        seatName: entry.seatName,
        inviterName: entry.inviterName,
        inviterHue: entry.inviterHue,
        createdAt: entry.createdAt.toISOString(),
      })),
    });
  } catch (error) {
    return mobileApiError(error, "/api/seat-requests GET");
  }
}
