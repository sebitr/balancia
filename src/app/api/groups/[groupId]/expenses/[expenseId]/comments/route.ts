import { isUuid, mobileApiError, noStore, refuseKeys } from "@/app/api/mobile";
import { trackRoute } from "@/lib/metrics/http";
import { getCurrentActor } from "@/lib/security/actor";
import { authorizeGroup } from "@/lib/security/authorization";
import { newCommentSchema } from "@/modules/comments/schemas";
import { addComment } from "@/modules/comments/service";
import { answerCommentWrite, commentsAnswer } from "./answer";

const ROUTE = "/api/groups/[groupId]/expenses/[expenseId]/comments";
type Context =
  RouteContext<"/api/groups/[groupId]/expenses/[expenseId]/comments">;

/**
 * What was said about an entry, for the page that already shows some of it and
 * asks whether there is more. A route and not a Server Action, because actions
 * wait for one another and this must not hold up a comment being sent.
 */
export async function GET(request: Request, context: Context) {
  return trackRoute(ROUTE, "GET", () => handleGet(request, context));
}

async function handleGet(request: Request, context: Context) {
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
    return noStore(await commentsAnswer(access, expenseId));
  } catch (error) {
    return mobileApiError(error, `${ROUTE} GET`, { groupId, expenseId });
  }
}

/**
 * Adds one. The sender makes the id, so a send repeated after an answer that
 * never came back is answered the same and adds nothing.
 */
export async function POST(request: Request, context: Context) {
  return trackRoute(ROUTE, "POST", async () => {
    const params = await context.params;
    return answerCommentWrite(request, params, {
      route: ROUTE,
      method: "POST",
      schema: newCommentSchema,
      write: (access, input) => addComment(access, params.expenseId, input),
      status: 201,
    });
  });
}
