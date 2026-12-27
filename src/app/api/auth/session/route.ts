import { z } from "zod";
import { eq } from "drizzle-orm";
import { resolveRequestLocale } from "@/i18n/request";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { getClientIp, getCurrentActor } from "@/lib/security/actor";
import {
  consumeRateLimit,
  enforcePasswordSignInLimits,
  RateLimitedError,
} from "@/lib/security/rate-limit";
import { signInWithPassword } from "@/modules/auth/service";
import { signInWithAppCode } from "@/modules/auth/app-sign-in";
import { signInWithCode } from "@/modules/auth/signup";
import { normalizeCode } from "@/modules/auth/code-format";
import { resolveSession, revokeSession } from "@/modules/auth/sessions";
import { deleteSubscription } from "@/modules/notifications/subscriptions";
import { logger } from "@/lib/logger";
import {
  clearGuestOffer,
  clearSessionCookie,
  readSessionCookie,
  setSessionCookie,
} from "@/modules/auth/cookies";
import {
  invalidInput,
  mobileApiError,
  noStore,
  readJsonBody,
} from "@/app/api/mobile";
import { resolveStoredAccent } from "@/modules/profile/accent";
import {
  DEFAULT_DATE_FORMAT,
  DEFAULT_NUMBER_FORMAT,
  isDateFormat,
  isNumberFormat,
} from "@/i18n/format";
import { DEFAULT_LOCALE, isAppLocale } from "@/i18n/locales";
import { trackRoute } from "@/lib/metrics/http";

/**
 * Sessions for native clients.
 *
 * The web signs in through a Server Action; a native client cannot, so this
 * route does the same work over JSON: the same rate limit before any scrypt
 * runs, the same `signInWithPassword`, the same `balancia_session` cookie.
 * URLSession and its kin store and return that cookie on their own, so a
 * native app gets the browser's session model without a parallel token
 * scheme to issue, rotate and revoke.
 *
 * POST takes one of two proofs beside the address: a `password`, or the
 * `code` that `POST /api/auth/code` mailed — the web's "Email me a sign-in
 * code", which is the only way in this route can offer an account that was
 * created with a code or a passkey and so has no password to type. Each
 * proof keeps the buckets the web's action holds it to: the password by
 * caller and by address, the code by address, because the guessing either
 * limit stops is guessing at *one account's* secret, and an attacker changing
 * IP between attempts must not get a fresh allowance for it.
 *
 * Or, with no address at all, the `appCode` a browser was sent back to the app
 * with and the `verifier` only that app holds: the end of a sign-in that
 * happened on this instance's own page (`modules/auth/app-sign-in.ts`). It is
 * limited by caller, there being no account to name until it has worked.
 *
 * GET answers "who am I" for app launch; DELETE is sign-out. A guest cookie
 * is reported by GET but never created here — guests come in through the
 * `/join` links, which are already plain HTTP routes.
 */

const passwordSchema = z.object({
  email: z.email("Enter a valid email address."),
  password: z.string().min(1, "Enter your password."),
});

const codeSchema = z.object({
  email: z.email("Enter a valid email address."),
  code: z.string().trim().min(1, "Enter the code from the email."),
});

const appCodeSchema = z.object({
  appCode: z.string().min(1).max(128),
  verifier: z.string().min(1).max(128),
});

/**
 * The password first, so a body carrying several is a password sign-in and a
 * body carrying none is refused with the sentence about the password —
 * the proof every account may have.
 */
const signInSchema = z.union([passwordSchema, codeSchema, appCodeSchema]);

export async function POST(request: Request) {
  return trackRoute("/api/auth/session", "POST", () => handlePost(request));
}

async function handlePost(request: Request) {
  const body = await readJsonBody(request);
  if (body === undefined) {
    return noStore({ error: "Send a JSON body." }, { status: 400 });
  }
  const parsed = signInSchema.safeParse(body);
  if (!parsed.success) {
    return invalidInput(parsed.error);
  }

  try {
    const ipAddress = await getClientIp();
    const context = {
      userAgent: request.headers.get("user-agent"),
      ipAddress,
      locale: await resolveRequestLocale(),
    };

    let result;
    if ("password" in parsed.data) {
      await enforcePasswordSignInLimits(ipAddress, parsed.data.email);
      result = await signInWithPassword(parsed.data, context);
    } else if ("appCode" in parsed.data) {
      const limit = await consumeRateLimit("signIn", ipAddress);
      if (!limit.allowed) {
        throw new RateLimitedError(limit.retryAfterSeconds);
      }
      result = await signInWithAppCode(parsed.data, context);
    } else {
      const limit = await consumeRateLimit(
        "verifyCode",
        parsed.data.email.toLowerCase(),
      );
      if (!limit.allowed) {
        throw new RateLimitedError(limit.retryAfterSeconds);
      }
      result = await signInWithCode(
        { email: parsed.data.email, code: normalizeCode(parsed.data.code) },
        context,
      );
    }
    await setSessionCookie(result.session.token, result.session.expiresAt);

    return noStore({ user: await currentUserPayload(result.user.userId) });
  } catch (error) {
    return mobileApiError(error, "/api/auth/session POST");
  }
}

export async function GET() {
  return trackRoute("/api/auth/session", "GET", handleGet);
}

async function handleGet() {
  try {
    const actor = await getCurrentActor();
    if (!actor) {
      // The code is how the web tells this from a 401 that something in front
      // of the instance answered: see `isSignedOut` in `sign-out.ts`.
      return noStore(
        { error: "Sign in to continue.", code: "signedOut" },
        { status: 401 },
      );
    }
    if (actor.kind === "guest") {
      return noStore({
        user: null,
        guest: {
          groupId: actor.groupId,
          participantId: actor.participantId,
          displayName: actor.displayName,
        },
      });
    }
    return noStore({
      user: await currentUserPayload(actor.userId),
      guest: null,
    });
  } catch (error) {
    return mobileApiError(error, "/api/auth/session GET");
  }
}

const signOutSchema = z.object({
  /** This device's push endpoint, to be forgotten along with the session. */
  pushEndpoint: z.string().min(1).max(2048),
});

export async function DELETE(request: Request) {
  return trackRoute("/api/auth/session", "DELETE", () => handleDelete(request));
}

/**
 * Sign-out, for a native client and for the web alike.
 *
 * The web's sign-out sheet calls this before anything else, and deletes
 * nothing on the device until it has answered. It is a route rather than the
 * Server Action that follows because an action cannot set a response header
 * and this answer carries one:
 * `Clear-Site-Data: "cache"`, which asks the browser to drop what its HTTP
 * cache holds for this origin — pages and images the next person on the
 * device has no business being served.
 *
 * `"cache"` and nothing more. `"storage"` would also unregister the service
 * worker, and with it the offline screen for whoever picks the device up
 * next. Everything it would take that belongs to the person signing out is
 * taken by the page itself, precisely, after this answer: the worker's page
 * cache and the offline database (`src/lib/offline/forget.ts`), and the
 * browser's half of its push subscription. A native client ignores the
 * header.
 *
 * The server's half of push, which a header could not do, is done here: a body
 * of `{pushEndpoint}` removes that subscription from the account, once the
 * session is revoked, so that a sign-out that failed leaves push on. Failing
 * to remove it does not fail the sign-out: the endpoint dies when the browser
 * unsubscribes, and the row is pruned at the next send.
 *
 * It answers the same with no session at all, so the web can also call it
 * after deleting an account, when the session has already gone with it.
 */
async function handleDelete(request: Request) {
  try {
    const body = signOutSchema.safeParse(await readJsonBody(request));
    const token = await readSessionCookie();
    if (token) {
      // Whose the subscription is, asked while the session can still say.
      const session = body.success ? await resolveSession(token) : null;
      await revokeSession(token);
      if (session && body.success) {
        await forgetSubscription(session.userId, body.data.pushEndpoint);
      }
    }
    await clearSessionCookie();
    // An offer made to this account is not one to make to the next.
    await clearGuestOffer();
    const response = noStore({ ok: true });
    response.headers.set("Clear-Site-Data", '"cache"');
    return response;
  } catch (error) {
    return mobileApiError(error, "/api/auth/session DELETE");
  }
}

async function forgetSubscription(userId: string, endpoint: string) {
  try {
    await deleteSubscription(userId, endpoint);
  } catch (error) {
    // Never log the endpoint: it is a capability to send to someone's device.
    logger.warn({ err: error }, "Could not forget a push subscription");
  }
}

/**
 * The account as the app's start screen needs it. `preferredCurrency` and the
 * favourites seed the expense form's currency picker, which is why this is a
 * fresh read rather than an echo of the actor.
 *
 * The four display preferences ride along because a native client has no
 * cookie to seed: the browser learns its accent and notation from cookies set
 * at sign-in, and the app learns them here, at the same moment and from the
 * same columns. They are resolved to the words the settings screens are
 * labelled with rather than sent as the nulls the columns hold — see the note
 * on `resolvedPreferences` in `/api/profile`.
 */
async function currentUserPayload(userId: string) {
  const db = getDb();
  const [row] = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      emailVerifiedAt: users.emailVerifiedAt,
      locale: users.locale,
      dateFormat: users.dateFormat,
      numberFormat: users.numberFormat,
      accentColor: users.accentColor,
      preferredCurrency: users.preferredCurrency,
      favoriteCurrencies: users.favoriteCurrencies,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    emailVerified: row.emailVerifiedAt !== null,
    locale: isAppLocale(row.locale) ? row.locale : DEFAULT_LOCALE,
    dateFormat: isDateFormat(row.dateFormat)
      ? row.dateFormat
      : DEFAULT_DATE_FORMAT,
    numberFormat: isNumberFormat(row.numberFormat)
      ? row.numberFormat
      : DEFAULT_NUMBER_FORMAT,
    accentColor: resolveStoredAccent(row.accentColor),
    preferredCurrency: row.preferredCurrency,
    favoriteCurrencies: row.favoriteCurrencies,
  };
}
