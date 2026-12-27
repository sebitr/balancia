import { answerAsUser } from "@/app/api/answer";
import { noStore } from "@/app/api/mobile";
import { serializeDeletedGroup } from "@/app/api/versions";
import { trackRoute } from "@/lib/metrics/http";
import { listDeletedGroupVersions } from "@/modules/snapshots/deleted";

const ROUTE = "/api/deleted-groups/[deletedGroupId]";

/** One of them, and the days there are to restore it from. */
export async function GET(
  request: Request,
  context: RouteContext<"/api/deleted-groups/[deletedGroupId]">,
) {
  return trackRoute(ROUTE, "GET", async () => {
    const ids = await context.params;
    return answerAsUser(
      request,
      { route: ROUTE, method: "GET", ids },
      async (user) => {
        const held = await listDeletedGroupVersions(
          user.userId,
          ids.deletedGroupId,
        );
        if (!held || held.count === 0) {
          return noStore({ error: "Not found." }, { status: 404 });
        }
        const { group, count, recent, monthly } = held;
        return {
          group: serializeDeletedGroup(group, count),
          count,
          recent,
          monthly,
        };
      },
    );
  });
}
