import { answerAsUser } from "@/app/api/answer";
import { trackRoute } from "@/lib/metrics/http";
import { listKnownPeople } from "@/modules/groups/known-people";

const ROUTE = "/api/known-people";

/**
 * "From your groups", for a group not made yet. What is picked goes back as
 * `knownPeople` on `POST /api/groups`.
 */
export async function GET(request: Request) {
  return trackRoute(ROUTE, "GET", () =>
    answerAsUser(request, { route: ROUTE, method: "GET" }, async (user) => ({
      people: await listKnownPeople(user.userId),
    })),
  );
}
