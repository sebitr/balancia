import { trackRoute } from "@/lib/metrics/http";
import { restoreComment } from "@/modules/comments/service";
import { answerCommentWrite } from "../../answer";

const ROUTE =
  "/api/groups/[groupId]/expenses/[expenseId]/comments/[commentId]/restore";
type Context =
  RouteContext<"/api/groups/[groupId]/expenses/[expenseId]/comments/[commentId]/restore">;

/** Undo for a deletion, for whoever deleted it. */
export async function POST(request: Request, context: Context) {
  return trackRoute(ROUTE, "POST", async () => {
    const params = await context.params;
    return answerCommentWrite(request, params, {
      route: ROUTE,
      method: "POST",
      write: (access) => restoreComment(access, params.commentId),
    });
  });
}
