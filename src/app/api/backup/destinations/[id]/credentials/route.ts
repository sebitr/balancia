import { z } from "zod";
import { answerBackup } from "@/app/api/backup/answer";
import { trackRoute } from "@/lib/metrics/http";
import { giveNewDetails } from "@/modules/backup/requests";
import { credentialsSchema } from "@/modules/backup/schemas";

const ROUTE = "/api/backup/destinations/[id]/credentials";
const schema = z.object({ credentials: credentialsSchema });

/** New typed details for a destination that stopped accepting the old ones. */
export async function PUT(
  request: Request,
  context: RouteContext<"/api/backup/destinations/[id]/credentials">,
) {
  return trackRoute(ROUTE, "PUT", async () => {
    const ids = await context.params;
    return answerBackup(
      request,
      { route: ROUTE, method: "PUT", ids, schema, changes: true },
      async (user, { credentials }) => {
        await giveNewDetails(user.userId, ids.id, credentials);
        return { ok: true };
      },
    );
  });
}
