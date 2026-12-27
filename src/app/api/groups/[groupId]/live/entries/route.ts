import type { NextRequest } from "next/server";
import {
  invalidInput,
  isUuid,
  mobileApiError,
  noStore,
  readJsonBody,
  refuseKeys,
} from "@/app/api/mobile";
import { getEnv } from "@/lib/env";
import { trackRoute } from "@/lib/metrics/http";
import { resolveHeldActor } from "@/lib/security/actor";
import { authorizeGroup } from "@/lib/security/authorization";
import { GUEST_COOKIE_NAME } from "@/lib/security/guest-session";
import { consumeRateLimit, RateLimitedError } from "@/lib/security/rate-limit";
import { SESSION_COOKIE_NAME } from "@/modules/auth/sessions";
import { saveLiveEntry } from "@/modules/live/entries";
import { liveEntryInputSchema } from "@/modules/live/entry-shape";
import { readerIdOf } from "@/modules/live/notice";

const ROUTE = "/api/groups/[groupId]/live/entries";

/**
 * What an open entry form says about itself. See `docs/live-updates.md`.
 *
 * A route and not a Server Action: actions wait for one another and bring the
 * page back with them, and this must hold up neither the save nor the screen.
 * It is also what lets the last word be sent while the page is going away.
 */
export async function PUT(
  request: NextRequest,
  context: RouteContext<"/api/groups/[groupId]/live/entries">,
) {
  return trackRoute(ROUTE, "PUT", () => handlePut(request, context));
}

async function handlePut(
  request: NextRequest,
  context: RouteContext<"/api/groups/[groupId]/live/entries">,
) {
  const { groupId } = await context.params;
  // A demo's group has one person in it, and nobody to tell.
  if (!isUuid(groupId) || getEnv().DEMO_MODE) {
    return noStore({ error: "Not found." }, { status: 404 });
  }
  try {
    refuseKeys(request, ROUTE, "PUT");
    const access = await authorizeGroup(
      await resolveHeldActor(
        {
          session: request.cookies.get(SESSION_COOKIE_NAME)?.value,
          guest: request.cookies.get(GUEST_COOKIE_NAME)?.value,
        },
        groupId,
      ),
      groupId,
      { requireActive: true },
    );
    const limit = await consumeRateLimit(
      "liveEntry",
      readerIdOf(access.actor),
    );
    if (!limit.allowed) throw new RateLimitedError(limit.retryAfterSeconds);

    const parsed = liveEntryInputSchema.safeParse(await readJsonBody(request));
    if (!parsed.success) return invalidInput(parsed.error);
    await saveLiveEntry(access, parsed.data);
    return new Response(null, {
      status: 204,
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    return mobileApiError(error, ROUTE, { groupId });
  }
}
