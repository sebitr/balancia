import { getCurrentUser } from "@/lib/security/actor";
import { acceptSeatRequest } from "@/modules/join/requests";
import { isUuid, mobileApiError, noStore } from "@/app/api/mobile";
import { trackRoute } from "@/lib/metrics/http";

/**
 * Accept: the seat the request holds becomes the signed-in account's.
 *
 * The same `acceptSeatRequest` the web card calls, which looks the request up
 * with the reader's account in the predicate: an id that names somebody
 * else's request finds nothing, and is answered 410 `requestGone` exactly as
 * one that was answered, withdrawn or never minted.
 *
 * Only now does anything about the group's money come back, and only a
 * count: how many entries already name the seat, which are the reader's now.
 * The balance is on the group's own screens, which the reader can now open.
 */
export async function POST(
  request: Request,
  context: RouteContext<"/api/seat-requests/[requestId]/accept">,
) {
  return trackRoute("/api/seat-requests/[requestId]/accept", "POST", () =>
    handlePost(request, context),
  );
}

async function handlePost(
  _request: Request,
  context: RouteContext<"/api/seat-requests/[requestId]/accept">,
) {
  const { requestId } = await context.params;
  if (!isUuid(requestId)) {
    return noStore({ error: "Not found." }, { status: 404 });
  }

  try {
    const user = await getCurrentUser();
    if (!user) {
      return noStore({ error: "Sign in to continue." }, { status: 401 });
    }

    const accepted = await acceptSeatRequest({
      invitationId: requestId,
      userId: user.userId,
    });
    return noStore({
      groupId: accepted.groupId,
      groupName: accepted.groupName,
      entryCount: accepted.entryCount,
    });
  } catch (error) {
    return mobileApiError(error, "/api/seat-requests/[requestId]/accept POST", {
      requestId,
    });
  }
}
