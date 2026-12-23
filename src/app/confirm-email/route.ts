import { NextResponse } from "next/server";
import { getEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { getCurrentUser } from "@/lib/security/actor";
import {
  clearMailedLinkCookie,
  setMailedLinkCookie,
} from "@/modules/auth/cookies";
import { CONFIRM_EMAIL_PAGE, postedAnswer } from "@/modules/auth/mailed-link";
import {
  addressLinkIsDone,
  confirmEmailChange,
  readAddressLink,
  type EmailChangeOutcome,
} from "@/modules/auth/service";

/**
 * The link that completes an email change.
 *
 * Opening it is enough only in a browser signed in to the very account that
 * asked. Its holder typed this address into that account, and is now reading
 * its inbox beside it; nobody else's address can be taken by their opening it.
 * In any other browser the reader may be somebody whose address was typed by
 * mistake or on purpose, so it leads to the page that asks
 * (`/confirm-email/confirm`), exactly as `/verify-email` does.
 */
export async function GET(request: Request) {
  const token = new URL(request.url).searchParams.get("token") ?? "";

  const link = await readAddressLink(token, "email_change");
  if (!link) return finish("invalid");

  if ((await getCurrentUser())?.userId !== link.userId) {
    await setMailedLinkCookie(CONFIRM_EMAIL_PAGE, token);
    return seeOther(CONFIRM_EMAIL_PAGE);
  }

  const outcome = await confirmEmailChange(token);
  // Every session of the account ended with the change, this one included.
  if (outcome === "changed") return seeOther("/sign-in?emailChange=changed");
  return finish(outcome);
}

/**
 * The button on the page.
 *
 * The token is the whole of the authority and no session comes of it, so a
 * form posted from another site has nothing of this browser's to borrow:
 * whoever could write one could press the button themselves. `proxy.ts`
 * refuses it all the same.
 */
export async function POST(request: Request) {
  const { token } = await postedAnswer(request);

  let outcome = await confirmEmailChange(token);
  if (
    outcome === "invalid" &&
    (await addressLinkIsDone(token, "email_change"))
  ) {
    outcome = "changed";
  }
  await clearMailedLinkCookie(CONFIRM_EMAIL_PAGE);

  return finish(outcome);
}

/**
 * Where the redirect lands depends on the browser, not on the account. This
 * link is opened wherever the new inbox is read, which is often a device that
 * has never signed in — so a session gets the profile screen and its notice,
 * and everyone else gets the sign-in page carrying the same outcome.
 */
async function finish(outcome: EmailChangeOutcome): Promise<NextResponse> {
  if (outcome !== "changed") {
    logger.info({ outcome }, "Email change link did not complete");
  }
  const destination = (await getCurrentUser())
    ? "/settings/account"
    : "/sign-in";
  return seeOther(`${destination}?emailChange=${outcome}`);
}

function seeOther(path: string): NextResponse {
  return NextResponse.redirect(new URL(path, getEnv().appOrigin), {
    status: 303,
  });
}
