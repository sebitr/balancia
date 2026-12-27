import { answerInGroup } from "@/app/api/answer";
import { trackRoute } from "@/lib/metrics/http";
import { listEarlierVersions } from "@/modules/snapshots/service";

const ROUTE = "/api/groups/[groupId]/versions";

/**
 * The days this server kept the group as it stood: the last thirty, then one a
 * month, with the days nothing changed said as a row of their own.
 */
export async function GET(
  request: Request,
  context: RouteContext<"/api/groups/[groupId]/versions">,
) {
  return trackRoute(ROUTE, "GET", async () =>
    answerInGroup(
      request,
      { route: ROUTE, method: "GET", ids: await context.params },
      async (access) => {
        const { keeping, today, count, recent, monthly } =
          await listEarlierVersions(access);
        return { keeping, today, count, recent, monthly };
      },
    ),
  );
}
