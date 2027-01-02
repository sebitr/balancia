import { NextResponse } from "next/server";
import { resolveRequestLocale } from "@/i18n/request";
import { getEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { trackRoute } from "@/lib/metrics/http";
import { signInDestination } from "@/modules/agent-access/sign-in-return";
import {
  readSessionCookie,
  setPendingOidcSignInCookie,
} from "@/modules/auth/cookies";
import {
  buildAuthorizationUrl,
  discoverProvider,
  getOidcConfig,
} from "@/modules/auth/oidc";
import { createPendingOidcSignIn } from "@/modules/auth/oidc-state";
import { resolveSession } from "@/modules/auth/sessions";

/**
 * Starts a single sign-on.
 *
 * A GET, because it is a plain navigation, as Apple's start route is. Someone
 * already signed in is linking rather than signing in, and their user ID and
 * session go into the signed pending cookie.
 *
 * Linking is not started for another site. A provider with a session of its
 * own answers without asking anything, so a link elsewhere on the web would
 * otherwise attach whoever the provider takes this browser to be, unasked.
 *
 * `?next=` is where the sign-in page was going to send the person; it is
 * checked as that page checks it.
 */

export async function GET(request: Request) {
  return trackRoute("/api/auth/oidc/start", "GET", () => handleGet(request));
}

function redirectTo(path: string) {
  return NextResponse.redirect(new URL(path, getEnv().appOrigin), 303);
}

async function handleGet(request: Request) {
  const config = getOidcConfig();
  // The button is not rendered without it: a stale bookmark or a guess.
  if (!config) return redirectTo("/sign-in");

  const session = await resolveSession(await readSessionCookie());
  const site = request.headers.get("sec-fetch-site");
  if (session && site && site !== "same-origin" && site !== "none") {
    return redirectTo("/settings/security");
  }

  const next = new URL(request.url).searchParams.get("next");
  const destination = next === null ? undefined : signInDestination(next);
  const pending = createPendingOidcSignIn({
    link: session
      ? { userId: session.userId, sessionId: session.sessionId }
      : undefined,
    locale: await resolveRequestLocale(),
    next: destination,
  });

  let provider;
  try {
    provider = await discoverProvider(config);
  } catch (error) {
    logger.error(
      { err: error },
      "The single sign-on provider's discovery document could not be read",
    );
    if (session) return redirectTo("/settings/security?error=oidcFailed");
    const query = new URLSearchParams({
      error: "oidcFailed",
      ...(destination ? { next: destination } : {}),
    });
    return redirectTo(`/sign-in?${query}`);
  }

  await setPendingOidcSignInCookie(pending);
  return NextResponse.redirect(
    buildAuthorizationUrl(config, provider, pending),
    303,
  );
}
