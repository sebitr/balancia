import { NextResponse } from "next/server";
import { z } from "zod";
import { getEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { trackRoute } from "@/lib/metrics/http";
import { getCurrentUser } from "@/lib/security/actor";
import { takePendingConnection } from "@/app/api/backup/oauth/cookie";
import { isStillSignedIn } from "@/modules/auth/cookies";
import { BackupError } from "@/modules/backup/errors";
import { isOAuthKind, PROVIDER_OF } from "@/modules/backup/oauth";
import { isAppTrip } from "@/modules/backup/oauth-state";
import { finishConnection } from "@/modules/backup/return";
import { BackupInputError } from "@/modules/backup/service";

/**
 * Where Google, Dropbox or Microsoft sends the person back.
 *
 * Nothing in the query string is trusted. The code is worthless without the
 * PKCE verifier and the client secret, one in a cookie only this browser holds
 * and the other only this server knows. The `state` must match the sealed
 * cookie, the cookie must belong to the person now signed in, and the cookie is
 * burned on read — so a link replayed later, or opened in another session,
 * finds nothing to complete.
 *
 * Every outcome is a redirect with one short word saying what happened. The
 * screen words it; no provider text is passed along. A new connection goes back
 * to step 3 of the wizard, which shows who connected and carries on to step 4; a
 * reconnection goes back to the overview.
 *
 * ## A trip the iPhone app began
 *
 * It comes back here too, because a provider only returns to the address it was
 * registered with, but in a browser that holds none of the app's cookies. There
 * is nothing to complete it with, so nothing is attempted: the browser is sent
 * on to the app with what the provider said, and the app finishes the trip
 * itself, signed in, at `oauth/[kind]/complete`. This happens before the cookie
 * is looked at, so a link made to look like an app's trip cannot cost a trip
 * from this browser the cookie it is waiting on.
 *
 * A code handed on that way is no use to another app that claimed the same
 * scheme: the verifier it needs is sealed in the cookie the app holds.
 */

/** Where `ASWebAuthenticationSession` waits for the browser to be sent. */
const APP_RETURN = "balancia://backup-connected";

const querySchema = z.object({
  code: z.string().min(1).max(4096).optional(),
  state: z.string().min(1).max(512).optional(),
  error: z.string().max(200).optional(),
});

function redirectTo(path: string, params: Record<string, string>) {
  const url = new URL(path, getEnv().appOrigin);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return NextResponse.redirect(url, 303);
}

export async function GET(
  request: Request,
  context: RouteContext<"/api/backup/oauth/[kind]/callback">,
) {
  return trackRoute("/api/backup/oauth/[kind]/callback", "GET", () =>
    handleGet(request, context),
  );
}

async function handleGet(
  request: Request,
  context: RouteContext<"/api/backup/oauth/[kind]/callback">,
) {
  const params = new URL(request.url).searchParams;
  if (isAppTrip(params.get("state") ?? "")) {
    return onToTheApp((await context.params).kind, params);
  }

  // Single-use whatever happens next.
  const pending = await takePendingConnection();

  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.redirect(new URL("/sign-in", getEnv().appOrigin), 303);
  }

  const { kind } = await context.params;
  const reconnecting = Boolean(pending?.reconnectId);

  /** Back to wherever the person was: the wizard's step 3, or the overview. */
  const back = (params: Record<string, string>) =>
    reconnecting || !isOAuthKind(kind)
      ? redirectTo("/settings/backup", params)
      : redirectTo("/settings/backup/setup", {
          step: "connect",
          provider: PROVIDER_OF[kind],
          ...params,
        });

  const query = querySchema.safeParse(Object.fromEntries(params));
  if (!query.success) return back({ connect: "failed" });

  if (query.data.error) {
    return back({ connect: refusalOf(kind, query.data.error) });
  }

  try {
    const connected = await finishConnection(
      "web",
      { ...query.data, pending, userId: user.userId, kind },
      { stillSignedIn: () => isStillSignedIn(user.userId) },
    );
    if (!connected) return back({ connect: "expired" });
    return back(
      connected.reconnected
        ? { reconnected: "1" }
        : { connected: connected.destinationId },
    );
  } catch (error) {
    if (error instanceof BackupError || error instanceof BackupInputError) {
      return back({ connect: error.code });
    }
    throw error;
  }
}

/**
 * `access_denied` is someone pressing Cancel on the provider's page. The
 * wizard draws that as a quiet "access wasn't allowed", not as an error.
 */
function refusalOf(kind: string, error: string): "denied" | "failed" {
  if (error === "access_denied") return "denied";
  logger.warn(
    { kind, reason: error },
    "A backup provider returned an authorization error",
  );
  return "failed";
}

/** The provider's answer, in the words this route uses, for the app to act on. */
function onToTheApp(kind: string, params: URLSearchParams) {
  const query = querySchema.safeParse(Object.fromEntries(params));
  const url = new URL(APP_RETURN);
  if (query.success && query.data.error) {
    url.searchParams.set("error", refusalOf(kind, query.data.error));
  } else if (query.success && query.data.code && query.data.state) {
    url.searchParams.set("code", query.data.code);
    url.searchParams.set("state", query.data.state);
  } else {
    url.searchParams.set("error", "failed");
  }
  return NextResponse.redirect(url, 303);
}
