import { NextResponse } from "next/server";
import { resolveRequestLocale } from "@/i18n/request";
import { applyStoredPreferences } from "@/i18n/cookie";
import { getEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { getClientIp } from "@/lib/security/actor";
import {
  enforcePasswordSignInLimits,
  RateLimitedError,
} from "@/lib/security/rate-limit";
import {
  clearMailedLinkCookie,
  clearRegistrationCookie,
  isRegistrationBrowser,
  setMailedLinkCookie,
} from "@/modules/auth/cookies";
import {
  postedAnswer,
  VERIFY_EMAIL_PAGE,
  type Problem,
} from "@/modules/auth/mailed-link";
import {
  addressLinkIsDone,
  readAddressLink,
  signInWithPassword,
  verifyEmail,
  verifyEmailWithPassword,
} from "@/modules/auth/service";
import { settleNewSession } from "@/modules/auth/session-handoff";
import { createSession } from "@/modules/auth/sessions";

/**
 * The link registration mails out.
 *
 * Opening it spends it in one browser only: the one that registered, by the
 * cookie registration left there for the password still on the account. There
 * it is the last step of a sign-up already under way, so it confirms the
 * address and signs the person in, and landing them on an empty sign-in form
 * would ask for the same thing twice. The session is settled the same way
 * every other new one is, so the guest seats this browser holds are offered,
 * and the link lands on Home, which opens on the checklist that brings them
 * in. That much is safe on a GET, because the only thing a GET made by
 * accident could do here is finish what this browser itself began.
 *
 * Anywhere else the link is only a URL somebody had, in an inbox whose owner
 * may never have asked for an account. Opening it changes nothing and leads to
 * the page that asks (`/verify-email/confirm`), whose form posts back here.
 * See mailed-link.ts for why the page is not at this address.
 */
export async function GET(request: Request) {
  const token = new URL(request.url).searchParams.get("token") ?? "";

  const link = await readAddressLink(token, "email_verification");
  if (!link) return linkInvalid();

  if (link.credential && (await isRegistrationBrowser(link.credential))) {
    const verified = await verifyEmail(token, link.credential);
    if (verified) {
      await clearRegistrationCookie();
      const session = await createSession(verified.userId, {
        userAgent: request.headers.get("user-agent"),
        ipAddress: await getClientIp(),
        locale: await resolveRequestLocale(),
      });
      await settleNewSession(verified.userId, session, {});
      // Home, which opens on the checklist when this browser holds guest
      // seats (board B4): they were offered with the session, and none is
      // linked yet.
      return seeOther("/dashboard");
    }
  }

  // Proved some other way since the mail went out: a reset, or a code.
  if (link.proved) return seeOther("/sign-in?verified=1");

  await setMailedLinkCookie(VERIFY_EMAIL_PAGE, token);
  return seeOther(VERIFY_EMAIL_PAGE);
}

/**
 * The page's form: the link, and the password chosen at sign-up.
 *
 * The right one confirms the address and signs in, which is what the same
 * person would do next on the sign-in form. It is that form in everything that
 * guards it — the same two ceilings, spent before any password work, and the
 * same check — and a session comes of the password, never of the link alone:
 * whoever was sent somebody else's link does not have it, and stays exactly
 * who they were (registration-browser.ts). A cross-site post is refused by
 * `proxy.ts`, as one to any other handler is.
 */
export async function POST(request: Request) {
  const { token, password } = await postedAnswer(request);

  const link = await readAddressLink(token, "email_verification");
  if (!link) {
    await clearMailedLinkCookie(VERIFY_EMAIL_PAGE);
    // A second press: the first one spent the link, and did what it was for.
    return (await addressLinkIsDone(token, "email_verification"))
      ? seeOther("/sign-in?verified=1")
      : linkInvalid();
  }
  if (link.proved) {
    await clearMailedLinkCookie(VERIFY_EMAIL_PAGE);
    return seeOther("/sign-in?verified=1");
  }
  if (password === "") return askAgain(token, "password");

  const ipAddress = await getClientIp();
  try {
    await enforcePasswordSignInLimits(ipAddress, link.address);
  } catch (error) {
    if (error instanceof RateLimitedError) return askAgain(token, "tooMany");
    throw error;
  }

  const outcome = await verifyEmailWithPassword(token, password);
  if (outcome === "refused") return askAgain(token, "password");

  await clearMailedLinkCookie(VERIFY_EMAIL_PAGE);
  if (outcome === "invalid") {
    // Pressed twice at once, and the other request got there first.
    return (await addressLinkIsDone(token, "email_verification"))
      ? seeOther("/sign-in?verified=1")
      : linkInvalid();
  }

  // From here it is an ordinary sign-in, and settled as one.
  const { user, session, preferences } = await signInWithPassword(
    { email: link.address, password },
    {
      userAgent: request.headers.get("user-agent"),
      ipAddress,
      locale: await resolveRequestLocale(),
    },
  );
  await clearRegistrationCookie();
  await applyStoredPreferences(preferences);
  await settleNewSession(user.userId, session, {});
  return seeOther("/dashboard");
}

/** The page again, about the link that was answered and not a later one. */
async function askAgain(
  token: string,
  problem: Problem,
): Promise<NextResponse> {
  await setMailedLinkCookie(VERIFY_EMAIL_PAGE, token);
  return seeOther(`${VERIFY_EMAIL_PAGE}?problem=${problem}`);
}

function linkInvalid(): NextResponse {
  logger.info("Email verification link was invalid, expired or already used");
  return seeOther("/sign-in?error=confirmLinkInvalid");
}

function seeOther(path: string): NextResponse {
  return NextResponse.redirect(new URL(path, getEnv().appOrigin), {
    status: 303,
  });
}
