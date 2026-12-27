import { answerBackup } from "@/app/api/backup/answer";
import { trackRoute } from "@/lib/metrics/http";
import { addDestination } from "@/modules/backup/requests";
import { createSchema } from "@/modules/backup/schemas";

const ROUTE = "/api/backup/destinations";

/** Keeps a destination made of typed details, and starts its first backup. */
export async function POST(request: Request) {
  return trackRoute(ROUTE, "POST", () =>
    answerBackup(
      request,
      {
        route: ROUTE,
        method: "POST",
        schema: createSchema,
        status: 201,
        changes: true,
      },
      (user, input) => addDestination(user.userId, input),
    ),
  );
}
