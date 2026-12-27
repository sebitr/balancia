import { answerAsUser } from "@/app/api/answer";
import { versionAnswer } from "@/app/api/versions";
import { trackRoute } from "@/lib/metrics/http";
import { readDeletedGroupVersion } from "@/modules/snapshots/deleted";

const ROUTE = "/api/deleted-groups/[deletedGroupId]/versions/[versionId]";

/** One day of a group the reader deleted, answered as a live group's is. */
export async function GET(
  request: Request,
  context: RouteContext<"/api/deleted-groups/[deletedGroupId]/versions/[versionId]">,
) {
  return trackRoute(ROUTE, "GET", async () => {
    const ids = await context.params;
    return answerAsUser(
      request,
      { route: ROUTE, method: "GET", ids },
      async (user) =>
        versionAnswer(
          await readDeletedGroupVersion(
            user.userId,
            ids.deletedGroupId,
            ids.versionId,
          ),
          // Whoever deleted it is the one who may restore it.
          true,
        ),
    );
  });
}
