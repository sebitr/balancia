import { revalidatePath } from "next/cache";
import { answerAsUser } from "@/app/api/answer";
import { trackRoute } from "@/lib/metrics/http";
import { disconnect } from "@/modules/agent-access/grants";

const ROUTE = "/api/assistants/[grantId]";

/**
 * Disconnects one. It cannot be undone: connecting again starts from the
 * assistant's side. One that is already gone, or somebody else's, is answered
 * the same.
 */
export async function DELETE(
  request: Request,
  context: RouteContext<"/api/assistants/[grantId]">,
) {
  return trackRoute(ROUTE, "DELETE", async () => {
    const ids = await context.params;
    return answerAsUser(
      request,
      { route: ROUTE, method: "DELETE", ids },
      async (user) => {
        await disconnect(user.userId, ids.grantId);
        revalidatePath("/settings/assistants");
        return { ok: true };
      },
    );
  });
}
