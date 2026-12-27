import { answerAsUser } from "@/app/api/answer";
import { serializeDeletedGroup } from "@/app/api/versions";
import { trackRoute } from "@/lib/metrics/http";
import { listDeletedGroups } from "@/modules/snapshots/deleted";

const ROUTE = "/api/deleted-groups";

/** The groups this account deleted and may still restore, newest first. */
export async function GET(request: Request) {
  return trackRoute(ROUTE, "GET", () =>
    answerAsUser(request, { route: ROUTE, method: "GET" }, async (user) => {
      const groups = await listDeletedGroups(user.userId);
      return {
        groups: groups.map((group) =>
          serializeDeletedGroup(group, group.versions),
        ),
      };
    }),
  );
}
