import "server-only";
import { cookies } from "next/headers";
import { getEnv } from "@/lib/env";
import { GUEST_COOKIE_NAME } from "@/lib/security/guest-session";
import {
  parseGuestCookie,
  serializeGuestCookie,
} from "@/lib/security/guest-device";
import { JOIN_COOKIE_NAME, JOIN_COOKIE_TTL_MS } from "@/lib/security/join-link";
import { resolveSession, SESSION_COOKIE_NAME } from "./sessions";
import {
  APPLE_STATE_COOKIE_NAME,
  APPLE_STATE_COOKIE_PATH,
  APPLE_STATE_TTL_SECONDS,
  decodePendingSignIn,
  encodePendingSignIn,
  type PendingAppleSignIn,
} from "./apple-state";
import {
  OIDC_STATE_COOKIE_NAME,
  OIDC_STATE_COOKIE_PATH,
  OIDC_STATE_TTL_SECONDS,
  decodePendingOidcSignIn,
  encodePendingOidcSignIn,
  type PendingOidcSignIn,
} from "./oidc-state";
import {
  MAILED_LINK_COOKIE_NAME,
  MAILED_LINK_COOKIE_TTL_SECONDS,
  type AskingPage,
} from "./mailed-link";
import {
  REGISTRATION_COOKIE_NAME,
  REGISTRATION_COOKIE_PATH,
  REGISTRATION_COOKIE_TTL_SECONDS,
  encodeRegistration,
  registeredHere,
} from "./registration-browser";

/** Where a group taken off this device waits for its Undo; see `writeGuestUndo`. */
const GUEST_UNDO_COOKIE_NAME = "balancia_guest_undo";

/** Long enough to outlast the toast's eight seconds, and not much more. */
const GUEST_UNDO_TTL_SECONDS = 60;

/** Says a sign-in on this device has a checklist to show; see `setGuestOffer`. */
const GUEST_OFFER_COOKIE_NAME = "balancia_guest_offer";

/** A day: the sign-in it follows, and the first visit Home after it. */
const GUEST_OFFER_TTL_SECONDS = 24 * 60 * 60;

/**
 * Cookie handling.
 *
 * One place decides every cookie's security attributes, so they cannot drift
 * between the sign-in and sign-out paths:
 *
 *  - HttpOnly: JavaScript, including anything injected, cannot read the token.
 *  - SameSite=Lax: the cookie is not sent on cross-site POSTs, which blocks
 *    the classic CSRF shape while keeping ordinary inbound links working.
 *  - Secure: set whenever the public URL is HTTPS. Omitted on localhost only,
 *    because browsers refuse Secure cookies over plain HTTP.
 *
 * The Apple state cookie at the bottom is the one exception to the second
 * rule, and it is here rather than beside its own module so that the exception
 * is visible next to what it departs from. See apple-state.ts for why it has
 * to be SameSite=None, and what is done to keep that narrow.
 */

export async function setSessionCookie(
  token: string,
  expiresAt: Date,
): Promise<void> {
  const env = getEnv();
  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: env.appOrigin.startsWith("https://"),
    path: "/",
    expires: expiresAt,
  });
}

export async function clearSessionCookie(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(SESSION_COOKIE_NAME);
}

export async function readSessionCookie(): Promise<string | undefined> {
  const cookieStore = await cookies();
  return cookieStore.get(SESSION_COOKIE_NAME)?.value;
}

/**
 * Whether this request's session is live now, and still this account's.
 *
 * `getCurrentUser` answers once per request and remembers. This asks again,
 * for a request that has been waiting on somebody else's server since.
 */
export async function isStillSignedIn(userId: string): Promise<boolean> {
  const session = await resolveSession(await readSessionCookie());
  return session?.userId === userId;
}

/**
 * The guest session cookie, which carries the same three attributes for the
 * same three reasons. It is here rather than in the redemption handler so that
 * the two cookies that stand for an identity cannot drift apart: sign-in reads
 * this one to claim the guest's participant, and takes that session out of it
 * once it has.
 *
 * It holds a list — every guest session this browser keeps, newest first, one
 * per group — written whole each time and never by hand: the arithmetic on it
 * is `guest-device.ts`, and what decides what goes in is
 * `modules/guests/device.ts`. It lives as long as the longest-lived session in
 * it; one that dies earlier is dropped the next time the list is written.
 */
export async function writeGuestSessions(
  held: readonly { readonly token: string; readonly expiresAt: Date }[],
): Promise<void> {
  const cookieStore = await cookies();
  if (held.length === 0) {
    cookieStore.delete(GUEST_COOKIE_NAME);
    return;
  }
  const env = getEnv();
  const expires = new Date(
    Math.max(...held.map((session) => session.expiresAt.getTime())),
  );
  cookieStore.set(
    GUEST_COOKIE_NAME,
    serializeGuestCookie(held.map((session) => session.token)),
    {
      httpOnly: true,
      sameSite: "lax",
      secure: env.appOrigin.startsWith("https://"),
      path: "/",
      expires,
    },
  );
}

/** The session tokens this browser holds, newest first. */
export async function readGuestTokens(): Promise<string[]> {
  const cookieStore = await cookies();
  return parseGuestCookie(cookieStore.get(GUEST_COOKIE_NAME)?.value);
}

/**
 * The groups just taken off this device, for the toast's Undo.
 *
 * The session token cannot go to the browser's script — it is the guest's
 * whole identity, and the main cookie is HttpOnly for that reason — so the
 * removal parks it here instead, beside the cookie it came out of, with the
 * same three attributes and a life a little longer than the toast's. Undo
 * moves it back; nothing else reads it, and it expires on its own.
 */
export async function writeGuestUndo(tokens: readonly string[]): Promise<void> {
  const cookieStore = await cookies();
  if (tokens.length === 0) {
    cookieStore.delete(GUEST_UNDO_COOKIE_NAME);
    return;
  }
  const env = getEnv();
  cookieStore.set(GUEST_UNDO_COOKIE_NAME, serializeGuestCookie(tokens), {
    httpOnly: true,
    sameSite: "lax",
    secure: env.appOrigin.startsWith("https://"),
    path: "/",
    maxAge: GUEST_UNDO_TTL_SECONDS,
  });
}

export async function readGuestUndo(): Promise<string[]> {
  const cookieStore = await cookies();
  return parseGuestCookie(cookieStore.get(GUEST_UNDO_COOKIE_NAME)?.value);
}

/**
 * That an account signed in on this device while it held guest seats, and has
 * not yet answered "Bring your groups into your account".
 *
 * A flag and nothing more: it names no seat, no group and no account. The
 * seats are the guest cookie's, read again when the checklist is drawn and
 * again when it is confirmed; this only says that Home should show the
 * checklist first (`/bring-groups`). Confirming it, "Not now" and signing out
 * all clear it, and it lapses on its own after a day.
 */
export async function setGuestOffer(): Promise<void> {
  const env = getEnv();
  const cookieStore = await cookies();
  cookieStore.set(GUEST_OFFER_COOKIE_NAME, "1", {
    httpOnly: true,
    sameSite: "lax",
    secure: env.appOrigin.startsWith("https://"),
    path: "/",
    maxAge: GUEST_OFFER_TTL_SECONDS,
  });
}

export async function clearGuestOffer(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(GUEST_OFFER_COOKIE_NAME);
}

export async function readGuestOffer(): Promise<boolean> {
  const cookieStore = await cookies();
  return cookieStore.get(GUEST_OFFER_COOKIE_NAME)?.value === "1";
}

/**
 * The in-flight group join.
 *
 * Same three attributes again, and a short life rather than an expiry date:
 * this one stands for a decision being made, not for an identity. It carries
 * the join link's own token — see join-link.ts for why that is the right
 * amount of power for it to have — and the flow clears it on the way out.
 */
export async function setJoinCookie(token: string): Promise<void> {
  const env = getEnv();
  const cookieStore = await cookies();
  cookieStore.set(JOIN_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: env.appOrigin.startsWith("https://"),
    path: "/",
    maxAge: Math.floor(JOIN_COOKIE_TTL_MS / 1000),
  });
}

export async function clearJoinCookie(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(JOIN_COOKIE_NAME);
}

export async function readJoinCookie(): Promise<string | undefined> {
  const cookieStore = await cookies();
  return cookieStore.get(JOIN_COOKIE_NAME)?.value;
}

/**
 * The browser that registered, for the confirmation link to recognise.
 *
 * `credential` is which password the registration set. The same three
 * attributes, a path that reaches only `/verify-email`, and the life of
 * the link. Lax is enough: the link arrives as a top-level GET
 * from a mail client, which is exactly the cross-site request Lax still sends
 * a cookie on. See registration-browser.ts for why it exists at all.
 */
export async function setRegistrationCookie(credential: string): Promise<void> {
  const env = getEnv();
  const cookieStore = await cookies();
  cookieStore.set(REGISTRATION_COOKIE_NAME, encodeRegistration(credential), {
    httpOnly: true,
    sameSite: "lax",
    secure: env.appOrigin.startsWith("https://"),
    path: REGISTRATION_COOKIE_PATH,
    maxAge: REGISTRATION_COOKIE_TTL_SECONDS,
  });
}

/** Whether `credential` was chosen by a registration made in this browser. */
export async function isRegistrationBrowser(
  credential: string,
): Promise<boolean> {
  const cookieStore = await cookies();
  return registeredHere(
    cookieStore.get(REGISTRATION_COOKIE_NAME)?.value,
    credential,
  );
}

export async function clearRegistrationCookie(): Promise<void> {
  const env = getEnv();
  const cookieStore = await cookies();
  // Expired on the path it was set on; a bare delete would name `/` and miss.
  cookieStore.set(REGISTRATION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: env.appOrigin.startsWith("https://"),
    path: REGISTRATION_COOKIE_PATH,
    maxAge: 0,
  });
}

/**
 * The mailed link a reader is being asked about, on its way to the page that
 * asks.
 *
 * It carries the token itself, as the join cookie does and for its reason: the
 * page is reached by a redirect, and this is what lets the address it is
 * reached at say nothing. Sent to that one page and no other. The page hands
 * the token on to its own form, so this is read when the page is drawn and
 * never when the button is pressed.
 */
export async function setMailedLinkCookie(
  page: AskingPage,
  token: string,
): Promise<void> {
  const env = getEnv();
  const cookieStore = await cookies();
  cookieStore.set(MAILED_LINK_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: env.appOrigin.startsWith("https://"),
    path: page,
    maxAge: MAILED_LINK_COOKIE_TTL_SECONDS,
  });
}

export async function readMailedLinkCookie(): Promise<string | undefined> {
  const cookieStore = await cookies();
  return cookieStore.get(MAILED_LINK_COOKIE_NAME)?.value;
}

export async function clearMailedLinkCookie(page: AskingPage): Promise<void> {
  const env = getEnv();
  const cookieStore = await cookies();
  // Expired on the path it was set on, as the registration cookie is.
  cookieStore.set(MAILED_LINK_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: env.appOrigin.startsWith("https://"),
    path: page,
    maxAge: 0,
  });
}

/**
 * The in-flight Apple sign-in.
 *
 * SameSite=None because Apple returns its result as a cross-site form POST,
 * on which a Lax cookie is deliberately not sent — this cookie would simply be
 * absent at the callback, and every sign-in would fail. Secure is
 * unconditional rather than derived from the origin, because SameSite=None is
 * only honoured on a Secure cookie and the environment already refuses to
 * enable Apple sign-in on anything but HTTPS.
 *
 * What keeps that narrow: a ten-minute life, a path that reaches only the two
 * Apple endpoints, deletion on first read, and an HMAC so the value cannot be
 * planted by anything that can write cookies for this host.
 */
export async function setPendingAppleSignInCookie(
  pending: PendingAppleSignIn,
): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(APPLE_STATE_COOKIE_NAME, encodePendingSignIn(pending), {
    httpOnly: true,
    secure: true,
    sameSite: "none",
    path: APPLE_STATE_COOKIE_PATH,
    maxAge: APPLE_STATE_TTL_SECONDS,
  });
}

export async function readPendingAppleSignInCookie(): Promise<PendingAppleSignIn | null> {
  const cookieStore = await cookies();
  return decodePendingSignIn(cookieStore.get(APPLE_STATE_COOKIE_NAME)?.value);
}

export async function clearPendingAppleSignInCookie(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(APPLE_STATE_COOKIE_NAME, "", {
    httpOnly: true,
    secure: true,
    sameSite: "none",
    path: APPLE_STATE_COOKIE_PATH,
    maxAge: 0,
  });
}

/**
 * The in-flight single sign-on.
 *
 * Lax, unlike Apple's above: the provider redirects the browser back, and a
 * Lax cookie is sent on a top-level GET. Scoped to the two endpoints, ten
 * minutes long, deleted on first read, and signed; see `oidc-state.ts`.
 */
async function writeOidcCookie(value: string, maxAge: number): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(OIDC_STATE_COOKIE_NAME, value, {
    httpOnly: true,
    secure: getEnv().appOrigin.startsWith("https://"),
    sameSite: "lax",
    path: OIDC_STATE_COOKIE_PATH,
    maxAge,
  });
}

export async function setPendingOidcSignInCookie(
  pending: PendingOidcSignIn,
): Promise<void> {
  await writeOidcCookie(
    encodePendingOidcSignIn(pending),
    OIDC_STATE_TTL_SECONDS,
  );
}

export async function readPendingOidcSignInCookie(): Promise<PendingOidcSignIn | null> {
  const cookieStore = await cookies();
  return decodePendingOidcSignIn(
    cookieStore.get(OIDC_STATE_COOKIE_NAME)?.value,
  );
}

export async function clearPendingOidcSignInCookie(): Promise<void> {
  await writeOidcCookie("", 0);
}
