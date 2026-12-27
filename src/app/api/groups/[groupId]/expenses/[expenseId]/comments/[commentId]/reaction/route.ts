import { trackRoute } from "@/lib/metrics/http";
import { reactionSchema } from "@/modules/comments/schemas";
import { setReaction } from "@/modules/comments/service";
import { answerCommentWrite } from "../../answer";

const ROUTE =
  "/api/groups/[groupId]/expenses/[expenseId]/comments/[commentId]/reaction";
type Context =
  RouteContext<"/api/groups/[groupId]/expenses/[expenseId]/comments/[commentId]/reaction">;

/**
 * Puts the reader's reaction on a comment or takes it off. Which of the two is
 * said, not toggled, so that the same request sent twice changes nothing.
 */
export async function PUT(request: Request, context: Context) {
  return trackRoute(ROUTE, "PUT", async () => {
    const params = await context.params;
    return answerCommentWrite(request, params, {
      route: ROUTE,
      method: "PUT",
      schema: reactionSchema,
      write: (access, input) => setReaction(access, params.commentId, input),
    });
  });
}
