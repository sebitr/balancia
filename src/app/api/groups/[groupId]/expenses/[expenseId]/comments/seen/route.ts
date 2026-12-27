import { isUuid, mobileApiError, noStore, refuseKeys } from "@/app/api/mobile";
import { trackRoute } from "@/lib/metrics/http";
import { getCurrentActor } from "@/lib/security/actor";
import { authorizeGroup } from "@/lib/security/authorization";
import { markCommentsSeen } from "@/modules/comments/service";

const ROUTE = "/api/groups/[groupId]/expenses/[expenseId]/comments/seen";
type Context =
  RouteContext<"/api/groups/[groupId]/expenses/[expenseId]/comments/seen">;

/**
 * Said by a client once an entry's comments are on screen: what the reader was
 * told about them is read. Open in an archived group too, where they can still
 * be read, and to a guest, who has no inbox and marks nothing.
 */
export async function POST(request: Request, context: Context) {
  return trackRoute(ROUTE, "POST", () => handlePost(request, context));
}

async function handlePost(request: Request, context: Context) {
  const { groupId, expenseId } = await context.params;
  if (!isUuid(groupId) || !isUuid(expenseId)) {
    return noStore({ error: "Not found." }, { status: 404 });
  }
  try {
    refuseKeys(request, ROUTE, "POST");
    const access = await authorizeGroup(
      await getCurrentActor(groupId),
      groupId,
    );
    await markCommentsSeen(access, expenseId);
    return noStore({ ok: true });
  } catch (error) {
    return mobileApiError(error, `${ROUTE} POST`, { groupId, expenseId });
  }
}
