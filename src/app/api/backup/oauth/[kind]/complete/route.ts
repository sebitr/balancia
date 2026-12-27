import { answerBackup, refusal } from "@/app/api/backup/answer";
import { takePendingConnection } from "@/app/api/backup/oauth/cookie";
import { noStore } from "@/app/api/mobile";
import { trackRoute } from "@/lib/metrics/http";
import { isStillSignedIn } from "@/modules/auth/cookies";
import { isOAuthKind } from "@/modules/backup/oauth";
import { finishConnection } from "@/modules/backup/return";
import { returnSchema } from "@/modules/backup/schemas";

const ROUTE = "/api/backup/oauth/[kind]/complete";

/**
 * Ends the trip `begin` started, with what the provider's page handed the app.
 *
 * The web's callback, for a client that comes back with a request of its own:
 * the same cookie, burned on read whatever happens next, and the same checks
 * (`finishConnection`). A trip begun on the web is refused here, as one begun
 * in the app is there.
 */
export async function POST(
  request: Request,
  context: RouteContext<"/api/backup/oauth/[kind]/complete">,
) {
  return trackRoute(ROUTE, "POST", async () => {
    const pending = await takePendingConnection();
    const { kind } = await context.params;
    if (!isOAuthKind(kind)) {
      return noStore({ error: "Not found." }, { status: 404 });
    }
    return answerBackup(
      request,
      { route: ROUTE, method: "POST", schema: returnSchema, changes: true },
      async (user, { state, code }) => {
        const connected = await finishConnection(
          "app",
          { pending, userId: user.userId, kind, state, code },
          { stillSignedIn: () => isStillSignedIn(user.userId) },
        );
        if (!connected) return refusal("expired");
        return connected.reconnected
          ? { reconnected: true }
          : { connected: connected.destinationId };
      },
    );
  });
}
