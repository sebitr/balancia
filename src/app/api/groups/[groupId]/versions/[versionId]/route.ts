import { answerInGroup } from "@/app/api/answer";
import { versionAnswer } from "@/app/api/versions";
import { trackRoute } from "@/lib/metrics/http";
import { readEarlierVersion } from "@/modules/snapshots/service";

const ROUTE = "/api/groups/[groupId]/versions/[versionId]";

/** One kept day, read-only. */
export async function GET(
  request: Request,
  context: RouteContext<"/api/groups/[groupId]/versions/[versionId]">,
) {
  return trackRoute(ROUTE, "GET", async () => {
    const ids = await context.params;
    return answerInGroup(
      request,
      { route: ROUTE, method: "GET", ids },
      async (access) =>
        versionAnswer(
          await readEarlierVersion(access, ids.versionId),
          access.permissions.copyEarlierVersion,
        ),
    );
  });
}
