import type { NextRequest } from "next/server";
import { isUuid, mobileApiError, noStore, refuseKeys } from "@/app/api/mobile";
import { getEnv } from "@/lib/env";
import { trackRoute } from "@/lib/metrics/http";
import { GUEST_COOKIE_NAME } from "@/lib/security/guest-session";
import { SESSION_COOKIE_NAME } from "@/modules/auth/sessions";
import { openLiveStream } from "@/modules/live/streams";

const ROUTE = "/api/groups/[groupId]/live";

/**
 * How many changes the page that asks does not show, and who in the group is
 * adding or editing an entry, for as long as it is looked at. Server-sent
 * events; `?since=` is the page's mark, and without one only the second.
 *
 * Timed until the stream opens and not until it ends: `trackRoute` measures
 * the handler, which answers as soon as the first count is known. A stream
 * open for fifteen minutes is not a request that took fifteen minutes.
 */
export async function GET(
  request: NextRequest,
  context: RouteContext<"/api/groups/[groupId]/live">,
) {
  return trackRoute(ROUTE, "GET", () => handleGet(request, context));
}

async function handleGet(
  request: NextRequest,
  context: RouteContext<"/api/groups/[groupId]/live">,
) {
  const { groupId } = await context.params;
  // A demo's pages carry no mark and never ask.
  if (!isUuid(groupId) || getEnv().DEMO_MODE) {
    return noStore({ error: "Not found." }, { status: 404 });
  }

  try {
    refuseKeys(request, ROUTE, "GET");
    const opened = await openLiveStream({
      groupId,
      mark: request.nextUrl.searchParams.get("since"),
      held: {
        session: request.cookies.get(SESSION_COOKIE_NAME)?.value,
        guest: request.cookies.get(GUEST_COOKIE_NAME)?.value,
      },
      signal: request.signal,
    });
    if (!opened.ok) {
      return opened.reason === "badMark"
        ? noStore({ error: "Not a mark." }, { status: 400 })
        : noStore(
            { error: "Too many open pages." },
            {
              status: opened.reason === "tooMany" ? 429 : 503,
              headers: { "Retry-After": "60" },
            },
          );
    }
    return new Response(opened.body, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        // `no-transform` is what keeps Next's own compression, and a proxy's,
        // from holding a message back until it has enough of them to pack.
        "Cache-Control": "private, no-store, no-transform",
        // The same, said to nginx, which otherwise waits for a bufferful.
        "X-Accel-Buffering": "no",
      },
    });
  } catch (error) {
    return mobileApiError(error, ROUTE, { groupId });
  }
}
