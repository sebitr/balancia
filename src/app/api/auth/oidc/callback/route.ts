import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { z } from "zod";
import { applyStoredPreferences } from "@/i18n/cookie";
import { getEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { trackRoute } from "@/lib/metrics/http";
import { getClientIp } from "@/lib/security/actor";
import { consumeRateLimit } from "@/lib/security/rate-limit";
import { constantTimeEquals } from "@/modules/auth/apple-state";
import {
  clearPendingOidcSignInCookie,
  readPendingOidcSignInCookie,
  readSessionCookie,
  setSessionCookie,
} from "@/modules/auth/cookies";
import { completeAuthorization, getOidcConfig } from "@/modules/auth/oidc";
import {
  AuthError,
  linkOidcIdentity,
  signInWithOidc,
} from "@/modules/auth/service";
import { offerGuestSeats } from "@/modules/auth/session-handoff";
import { resolveSession } from "@/modules/auth/sessions";

/**
 * Where the single sign-on provider sends the browser back.
 *
 * A top-level GET, so the Lax cookies come with it: the pending one, and the
 * session of whoever is linking. Nothing in the address is trusted. `state`
 * has to match the signed cookie only this browser holds, the code is spent
 * with a verifier only that cookie carries and a secret only this instance
 * holds, and every claim acted on comes from the verified id_token.
 */

const callbackSchema = z.object({
  code: z.string().min(1).max(4096).optional(),
  state: z.string().max(512).optional(),
  error: z.string().max(200).optional(),
  /** RFC 9207: which provider is answering, from those that say. */
  iss: z.string().max(2000).optional(),
});

function redirectTo(path: string, params: Record<string, string> = {}) {
  const url = new URL(path, getEnv().appOrigin);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return NextResponse.redirect(url, 303);
}

export async function GET(request: Request) {
  return trackRoute("/api/auth/oidc/callback", "GET", () => handleGet(request));
}

async function handleGet(request: Request) {
  const ip = await getClientIp();

  const limit = await consumeRateLimit("signIn", ip);
  if (!limit.allowed) {
    return redirectTo("/sign-in", { error: "rateLimited" });
  }

  const parsed = callbackSchema.safeParse(
    Object.fromEntries(new URL(request.url).searchParams),
  );
  if (!parsed.success) return redirectTo("/sign-in", { error: "generic" });
  const fields = parsed.data;

  // Single-use whatever happens next.
  const pending = await readPendingOidcSignInCookie();
  await clearPendingOidcSignInCookie();

  // A refusal keeps the way back, so that trying again still gets there.
  const backToSignIn = (reason?: string) =>
    redirectTo("/sign-in", {
      ...(reason ? { error: reason } : {}),
      ...(pending?.next ? { next: pending.next } : {}),
    });
  const isLink = pending?.link !== undefined;
  const failedLink = (reason: string) =>
    redirectTo("/settings/security", { error: reason });

  if (fields.error) {
    // Somebody pressing "cancel" at the provider is not an error to report.
    if (fields.error === "access_denied") {
      return isLink ? redirectTo("/settings/security") : backToSignIn();
    }
    logger.warn(
      { reason: fields.error },
      "The single sign-on provider returned an error",
    );
    return isLink ? failedLink("oidcFailed") : backToSignIn("oidcFailed");
  }

  if (
    !pending ||
    !fields.state ||
    !constantTimeEquals(pending.state, fields.state)
  ) {
    logger.warn(
      { hadCookie: pending !== null },
      "Single sign-on callback did not match a pending sign-in",
    );
    return backToSignIn("oidcExpired");
  }

  const config = getOidcConfig();
  if (!fields.code || !config) return backToSignIn("generic");

  let identity;
  try {
    identity = await completeAuthorization(config, {
      code: fields.code,
      codeVerifier: pending.codeVerifier,
      nonce: pending.nonce,
      responseIssuer: fields.iss,
    });
  } catch (error) {
    logger.error({ err: error }, "Single sign-on could not be completed");
    return isLink ? failedLink("oidcFailed") : backToSignIn("oidcFailed");
  }

  if (pending.link) {
    const { userId, sessionId } = pending.link;
    // Asked last, after the provider has answered: the session that began the
    // link has to be the one this browser still holds. Signing out, a new
    // password or signing in as somebody else all end it.
    const session = await resolveSession(await readSessionCookie());
    if (session?.sessionId !== sessionId || session.userId !== userId) {
      logger.warn(
        { userId },
        "Single sign-on link refused: the session that began it has ended",
      );
      return backToSignIn("oidcExpired");
    }
    try {
      await linkOidcIdentity(userId, identity);
    } catch (error) {
      if (error instanceof AuthError) {
        return failedLink(error.code ?? "generic");
      }
      logger.error({ err: error }, "Linking a single sign-on identity failed");
      return failedLink("generic");
    }
    return redirectTo("/settings/security", { linked: "oidc" });
  }

  const requestHeaders = await headers();
  try {
    const result = await signInWithOidc(identity, {
      userAgent: requestHeaders.get("user-agent"),
      ipAddress: ip,
      locale: pending.locale ?? null,
    });
    await setSessionCookie(result.session.token, result.session.expiresAt);
    // Seed the display cookies from the account, as password sign-in does.
    await applyStoredPreferences(result.preferences);
    // Guest seats on this device wait for the checklist Home opens on.
    await offerGuestSeats(result.user.userId);
  } catch (error) {
    if (error instanceof AuthError) {
      return backToSignIn(error.code ?? "generic");
    }
    logger.error({ err: error }, "Single sign-on failed");
    return backToSignIn("generic");
  }

  return redirectTo(pending.next ?? "/dashboard");
}
