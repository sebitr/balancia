import { answerBackup } from "@/app/api/backup/answer";
import { trackRoute } from "@/lib/metrics/http";
import { listRuns } from "@/modules/backup/service";
import { loadBackupScreen } from "@/modules/backup/view";

const ROUTE = "/api/backup";

/** Everything the cloud backup screens draw, and each destination's last runs. */
export async function GET(request: Request) {
  return trackRoute(ROUTE, "GET", () =>
    answerBackup(request, { route: ROUTE, method: "GET" }, async (user) => {
      const screen = await loadBackupScreen(user.userId);
      const runs = await Promise.all(
        screen.destinations.map(async ({ id }) => [
          id,
          await listRuns(user.userId, id, { limit: 10 }),
        ]),
      );
      return { ...screen, runs: Object.fromEntries(runs) };
    }),
  );
}
