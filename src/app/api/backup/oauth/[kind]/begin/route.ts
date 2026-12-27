import { answerBackup } from "@/app/api/backup/answer";
import { setPendingConnection } from "@/app/api/backup/oauth/cookie";
import { noStore } from "@/app/api/mobile";
import { trackRoute } from "@/lib/metrics/http";
import { isOAuthKind } from "@/modules/backup/oauth";
import { setOut } from "@/modules/backup/requests";
import { beginTripSchema } from "@/modules/backup/schemas";

const ROUTE = "/api/backup/oauth/[kind]/begin";

/**
 * Starts the iPhone app's trip to Google, Dropbox or Microsoft, and answers
 * with the address to open.
 *
 * The web follows a link to `start`; the app cannot, because the page opens in
 * a browser session that is not signed in here. So it asks with its own
 * session, and keeps the sealed cookie this sets, which `complete` will want.
 * A pasted client secret is posted once, rides in that cookie, and is in no
 * address and no answer.
 */
export async function POST(
  request: Request,
  context: RouteContext<"/api/backup/oauth/[kind]/begin">,
) {
  return trackRoute(ROUTE, "POST", async () => {
    const { kind } = await context.params;
    if (!isOAuthKind(kind)) {
      return noStore({ error: "Not found." }, { status: 404 });
    }
    return answerBackup(
      request,
      { route: ROUTE, method: "POST", schema: beginTripSchema },
      async (user, { reconnect, clientId, clientSecret }) => {
        const pasted = clientId !== undefined || clientSecret !== undefined;
        const { pending, url } = await setOut(user.userId, {
          kind,
          door: "app",
          app: pasted ? { clientId, clientSecret } : undefined,
          reconnectId: reconnect,
        });
        await setPendingConnection(pending);
        return { url: url.toString() };
      },
    );
  });
}
