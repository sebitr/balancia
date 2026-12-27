import { revalidatePath } from "next/cache";
import { z } from "zod";
import { answerInGroup } from "@/app/api/answer";
import { trackRoute } from "@/lib/metrics/http";
import {
  requestLinkForSeat,
  withdrawSeatLinkRequest,
} from "@/modules/groups/known-people";

const ROUTE = "/api/groups/[groupId]/participants/[participantId]/link-request";
type Context =
  RouteContext<"/api/groups/[groupId]/participants/[participantId]/link-request">;

/**
 * "Ask someone to take this place", on a guest's seat. Nothing is linked until
 * the account that was asked accepts. The request's id stays on the server:
 * taking it back names the seat.
 */
export async function PUT(request: Request, context: Context) {
  return trackRoute(ROUTE, "PUT", async () => {
    const ids = await context.params;
    return answerInGroup(
      request,
      {
        route: ROUTE,
        method: "PUT",
        ids,
        requireActive: true,
        schema: z.object({ handle: z.string() }),
      },
      async (access, { handle }) => {
        const { askedName } = await requestLinkForSeat(access, {
          participantId: ids.participantId,
          handle,
        });
        revalidatePath(`/groups/${ids.groupId}/members`);
        return { askedName };
      },
    );
  });
}

/** Takes the request back. One already answered is already not waiting. */
export async function DELETE(request: Request, context: Context) {
  return trackRoute(ROUTE, "DELETE", async () => {
    const ids = await context.params;
    return answerInGroup(
      request,
      { route: ROUTE, method: "DELETE", ids },
      async (access) => {
        await withdrawSeatLinkRequest(access, ids.participantId);
        revalidatePath(`/groups/${ids.groupId}/members`);
        return { ok: true };
      },
    );
  });
}
