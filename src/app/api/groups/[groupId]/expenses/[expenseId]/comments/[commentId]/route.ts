import { trackRoute } from "@/lib/metrics/http";
import { commentEditSchema } from "@/modules/comments/schemas";
import { deleteComment, editComment } from "@/modules/comments/service";
import { answerCommentWrite } from "../answer";

const ROUTE = "/api/groups/[groupId]/expenses/[expenseId]/comments/[commentId]";
type Context =
  RouteContext<"/api/groups/[groupId]/expenses/[expenseId]/comments/[commentId]">;

/** Changes the reader's own words. */
export async function PATCH(request: Request, context: Context) {
  return trackRoute(ROUTE, "PATCH", async () => {
    const params = await context.params;
    return answerCommentWrite(request, params, {
      route: ROUTE,
      method: "PATCH",
      schema: commentEditSchema,
      write: (access, input) =>
        editComment(access, params.commentId, input.body),
    });
  });
}

/** Takes one down: the reader's own, or anybody's for the group's owner. */
export async function DELETE(request: Request, context: Context) {
  return trackRoute(ROUTE, "DELETE", async () => {
    const params = await context.params;
    return answerCommentWrite(request, params, {
      route: ROUTE,
      method: "DELETE",
      write: (access) => deleteComment(access, params.commentId),
    });
  });
}
