import { isUuid, mobileApiError, noStore, refuseKeys } from "@/app/api/mobile";
import { trackRoute } from "@/lib/metrics/http";
import { getCurrentActor } from "@/lib/security/actor";
import { authorizeGroup } from "@/lib/security/authorization";
import { listComments } from "@/modules/comments/service";

const ROUTE = "/api/groups/[groupId]/expenses/[expenseId]/comments";

/**
 * What was said about an entry, for the page that already shows some of it and
 * asks whether there is more. A route and not a Server Action, because actions
 * wait for one another and this must not hold up a comment being sent.
 */
export async function GET(
  request: Request,
  context: RouteContext<"/api/groups/[groupId]/expenses/[expenseId]/comments">,
) {
  return trackRoute(ROUTE, "GET", () => handleGet(request, context));
}

async function handleGet(
  request: Request,
  context: RouteContext<"/api/groups/[groupId]/expenses/[expenseId]/comments">,
) {
  const { groupId, expenseId } = await context.params;
  if (!isUuid(groupId) || !isUuid(expenseId)) {
    return noStore({ error: "Not found." }, { status: 404 });
  }
  try {
    refuseKeys(request, ROUTE, "GET");
    const access = await authorizeGroup(
      await getCurrentActor(groupId),
      groupId,
    );
    return noStore({ comments: await listComments(access, expenseId) });
  } catch (error) {
    return mobileApiError(error, `${ROUTE} GET`, { groupId, expenseId });
  }
}
