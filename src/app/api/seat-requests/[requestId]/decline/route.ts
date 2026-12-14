import { getCurrentUser } from "@/lib/security/actor";
import {
  declineSeatRequest,
  undoDeclineSeatRequest,
} from "@/modules/join/requests";
import { isUuid, mobileApiError, noStore } from "@/app/api/mobile";
import { trackRoute } from "@/lib/metrics/http";

/**
 * Not me, and taking it back.
 *
 * `POST` declines: the seat stays a plain name with whatever entries already
 * name it, the request is withdrawn, and whoever sent it gets an
 * `invitation.declined` notification. `DELETE` is the Undo the web shows for
 * eight seconds after: the request is live again and the inviter's notice is
 * deleted, provided nothing has moved in between — the seat still nobody's,
 * the group open, no newer request made for that seat.
 *
 * The notice is pushed by the sweep two minutes after it is written, not at
 * once, so an Undo inside that window means the inviter never hears of it.
 * A client offering Undo should offer it for about as long as the web does.
 *
 * Both are the named account's alone, and both answer anybody else 410
 * `requestGone`, as `accept` does.
 */
type Context = RouteContext<"/api/seat-requests/[requestId]/decline">;

export async function POST(request: Request, context: Context) {
  return trackRoute("/api/seat-requests/[requestId]/decline", "POST", () =>
    handlePost(request, context),
  );
}

async function handlePost(_request: Request, context: Context) {
  const { requestId } = await context.params;
  if (!isUuid(requestId)) {
    return noStore({ error: "Not found." }, { status: 404 });
  }

  try {
    const user = await getCurrentUser();
    if (!user) {
      return noStore({ error: "Sign in to continue." }, { status: 401 });
    }

    const declined = await declineSeatRequest({
      invitationId: requestId,
      userId: user.userId,
    });
    return noStore({
      groupName: declined.groupName,
      inviterName: declined.inviterName,
    });
  } catch (error) {
    return mobileApiError(
      error,
      "/api/seat-requests/[requestId]/decline POST",
      { requestId },
    );
  }
}

export async function DELETE(request: Request, context: Context) {
  return trackRoute("/api/seat-requests/[requestId]/decline", "DELETE", () =>
    handleDelete(request, context),
  );
}

async function handleDelete(_request: Request, context: Context) {
  const { requestId } = await context.params;
  if (!isUuid(requestId)) {
    return noStore({ error: "Not found." }, { status: 404 });
  }

  try {
    const user = await getCurrentUser();
    if (!user) {
      return noStore({ error: "Sign in to continue." }, { status: 401 });
    }

    await undoDeclineSeatRequest({
      invitationId: requestId,
      userId: user.userId,
    });
    return noStore({ ok: true });
  } catch (error) {
    return mobileApiError(
      error,
      "/api/seat-requests/[requestId]/decline DELETE",
      { requestId },
    );
  }
}
