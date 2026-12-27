import { answerBackup } from "@/app/api/backup/answer";
import { trackRoute } from "@/lib/metrics/http";
import { tryDestination } from "@/modules/backup/requests";
import { testSchema } from "@/modules/backup/schemas";

const ROUTE = "/api/backup/destinations/test";

/** Proves a set of typed details works, without keeping them. */
export async function POST(request: Request) {
  return trackRoute(ROUTE, "POST", () =>
    answerBackup(
      request,
      { route: ROUTE, method: "POST", schema: testSchema },
      async (user, details) => {
        await tryDestination(user.userId, details);
        return { ok: true };
      },
    ),
  );
}
