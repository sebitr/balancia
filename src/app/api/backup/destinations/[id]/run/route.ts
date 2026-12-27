import { answerBackup } from "@/app/api/backup/answer";
import { trackRoute } from "@/lib/metrics/http";
import { runNow } from "@/modules/backup/requests";

const ROUTE = "/api/backup/destinations/[id]/run";

/** "Back up now". Answers at once; the run is read from `GET /api/backup`. */
export async function POST(
  request: Request,
  context: RouteContext<"/api/backup/destinations/[id]/run">,
) {
  return trackRoute(ROUTE, "POST", async () => {
    const ids = await context.params;
    return answerBackup(
      request,
      { route: ROUTE, method: "POST", ids, changes: true },
      (user) => runNow(user.userId, ids.id),
    );
  });
}
