import { answerBackup } from "@/app/api/backup/answer";
import { trackRoute } from "@/lib/metrics/http";
import { completeSetup } from "@/modules/backup/requests";
import { choicesSchema } from "@/modules/backup/schemas";

const ROUTE = "/api/backup/destinations/[id]/setup";

/** Which groups and how often, for a connection a trip to a provider made. */
export async function POST(
  request: Request,
  context: RouteContext<"/api/backup/destinations/[id]/setup">,
) {
  return trackRoute(ROUTE, "POST", async () => {
    const ids = await context.params;
    return answerBackup(
      request,
      {
        route: ROUTE,
        method: "POST",
        ids,
        schema: choicesSchema,
        changes: true,
      },
      (user, choices) => completeSetup(user.userId, ids.id, choices),
    );
  });
}
