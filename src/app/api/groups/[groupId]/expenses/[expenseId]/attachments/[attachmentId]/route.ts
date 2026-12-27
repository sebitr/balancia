import { revalidatePath } from "next/cache";
import { answerInGroup } from "@/app/api/answer";
import { trackRoute } from "@/lib/metrics/http";
import { removeExpenseReceipt } from "@/modules/attachments/service";

const ROUTE =
  "/api/groups/[groupId]/expenses/[expenseId]/attachments/[attachmentId]";
type Context =
  RouteContext<"/api/groups/[groupId]/expenses/[expenseId]/attachments/[attachmentId]">;

/**
 * Takes one receipt off an entry. The file leaves storage with it, so there is
 * no way back and a client has to ask first.
 */
export async function DELETE(request: Request, context: Context) {
  return trackRoute(ROUTE, "DELETE", async () => {
    const ids = await context.params;
    return answerInGroup(
      request,
      { route: ROUTE, method: "DELETE", ids, requireActive: true },
      async (access) => {
        await removeExpenseReceipt(access, ids.expenseId, ids.attachmentId);
        revalidatePath(`/groups/${ids.groupId}/expenses/${ids.expenseId}`);
        revalidatePath(`/groups/${ids.groupId}/activity`);
        return { ok: true };
      },
    );
  });
}
