import "server-only";
import { createHmac, randomBytes } from "node:crypto";
import { z } from "zod";
import { getEnv } from "@/lib/env";
import { constantTimeEquals } from "./apple-state";

/**
 * The in-flight single sign-on, carried in a cookie between the two requests.
 *
 * Built as `apple-state.ts` is, and for its reasons: signed, so that only this
 * instance can name an account to link to; ending inside the signature, since
 * `Max-Age` is a request to a browser; and a link naming the session that
 * asked for it.
 *
 * Two differences. The provider comes back with a redirect, not a form post,
 * so this cookie is `SameSite=Lax` like the session's. And it carries the PKCE
 * verifier, which never leaves this browser until the server spends it.
 */

export const OIDC_STATE_COOKIE_NAME = "balancia_oidc_auth";

/** Long enough for a password prompt and a second factor. */
export const OIDC_STATE_TTL_SECONDS = 10 * 60;

/** The cookie rides along with the two single sign-on endpoints and no more. */
export const OIDC_STATE_COOKIE_PATH = "/api/auth/oidc";

const RANDOM_BYTES = 32;

const pendingSchema = z.object({
  state: z.string().min(1),
  nonce: z.string().min(1),
  codeVerifier: z.string().min(1),
  /** Milliseconds since the epoch, after which this is worth nothing. */
  expiresAt: z.number().int(),
  /** Set when the ceremony is a deliberate link, not a sign-in. */
  link: z.object({ userId: z.uuid(), sessionId: z.uuid() }).optional(),
  /** The language the ceremony was started in. */
  locale: z.string().optional(),
  /** Where signing in goes, already through `signInDestination`. */
  next: z.string().optional(),
});

export type PendingOidcSignIn = z.infer<typeof pendingSchema>;

export function createPendingOidcSignIn(
  options: {
    link?: PendingOidcSignIn["link"];
    locale?: string;
    next?: string;
    now?: Date;
  } = {},
): PendingOidcSignIn {
  const now = options.now ?? new Date();
  const random = () => randomBytes(RANDOM_BYTES).toString("base64url");
  return {
    state: random(),
    nonce: random(),
    codeVerifier: random(),
    expiresAt: now.getTime() + OIDC_STATE_TTL_SECONDS * 1000,
    ...(options.link ? { link: options.link } : {}),
    ...(options.locale ? { locale: options.locale } : {}),
    ...(options.next ? { next: options.next } : {}),
  };
}

/** Domain-separated from every other thing signed with this secret. */
function signPayload(payload: string): string {
  return createHmac("sha256", getEnv().AUTH_SECRET)
    .update(`oidc-sign-in.v1.${payload}`)
    .digest("base64url");
}

export function encodePendingOidcSignIn(pending: PendingOidcSignIn): string {
  const payload = Buffer.from(JSON.stringify(pending), "utf8").toString(
    "base64url",
  );
  return `${payload}.${signPayload(payload)}`;
}

export function decodePendingOidcSignIn(
  raw: string | undefined,
  now: Date = new Date(),
): PendingOidcSignIn | null {
  if (!raw) return null;

  const separator = raw.lastIndexOf(".");
  if (separator <= 0) return null;
  const payload = raw.slice(0, separator);
  const signature = raw.slice(separator + 1);

  if (!constantTimeEquals(signature, signPayload(payload))) return null;

  try {
    const parsed = pendingSchema.safeParse(
      JSON.parse(Buffer.from(payload, "base64url").toString("utf8")),
    );
    if (!parsed.success || parsed.data.expiresAt <= now.getTime()) return null;
    return parsed.data;
  } catch {
    return null;
  }
}
