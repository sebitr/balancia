import { answerBackup } from "@/app/api/backup/answer";
import { trackRoute } from "@/lib/metrics/http";
import { patchSchema } from "@/modules/backup/schemas";
import { deleteDestination, updateDestination } from "@/modules/backup/service";

const ROUTE = "/api/backup/destinations/[id]";
type Context = RouteContext<"/api/backup/destinations/[id]">;

/** Changes the schedule, what is kept, what is included, or pauses it. */
export async function PATCH(request: Request, context: Context) {
  return trackRoute(ROUTE, "PATCH", async () => {
    const ids = await context.params;
    return answerBackup(
      request,
      {
        route: ROUTE,
        method: "PATCH",
        ids,
        schema: patchSchema,
        changes: true,
      },
      async (user, patch) => {
        await updateDestination(user.userId, ids.id, patch);
        return { ok: true };
      },
    );
  });
}

/** Forgets a destination. What it already holds is the person's, and stays. */
export async function DELETE(request: Request, context: Context) {
  return trackRoute(ROUTE, "DELETE", async () => {
    const ids = await context.params;
    return answerBackup(
      request,
      { route: ROUTE, method: "DELETE", ids, changes: true },
      async (user) => {
        await deleteDestination(user.userId, ids.id);
        return { ok: true };
      },
    );
  });
}
