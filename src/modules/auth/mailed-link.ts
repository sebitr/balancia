import { readRequestText } from "@/lib/http/read-capped";

/**
 * The links that prove an address, and the page that asks before they do.
 *
 * Anybody can type an address that is not theirs, into the registration form
 * or into "change your email", and the link then arrives in somebody else's
 * inbox. Opening it used to be enough: out of curiosity, or by a mail scanner
 * that follows every link it is sent. The address was then proved on an
 * account whose password a stranger held.
 *
 * So opening a link now changes nothing, except in the one browser that is
 * already known to be the account's own. Everywhere else it leads to a page
 * that says what is about to happen, and the form on it is what does it. For a
 * new account that form asks for the password chosen at sign-up, because "was
 * this you?" can be answered yes, truthfully, about an account that somebody
 * else has begun again since. For a change of address it is a button.
 *
 * The page cannot be at the link's own address: Next will not have a page and
 * a route handler share one, and the handler has to be there, because the
 * mails already sent name it and only a handler can set the cookies the
 * account's own browser is signed in with. So the handler redirects to a page
 * just under it, with the token in a cookie rather than in the address — out
 * of the history, the referrer and anything that counts pages — and the page
 * posts back to the handler.
 */

export const VERIFY_EMAIL_PATH = "/verify-email";
export const CONFIRM_EMAIL_PATH = "/confirm-email";

/** The pages that ask, one under each link. */
export const VERIFY_EMAIL_PAGE = `${VERIFY_EMAIL_PATH}/confirm`;
export const CONFIRM_EMAIL_PAGE = `${CONFIRM_EMAIL_PATH}/confirm`;

export type AskingPage = typeof VERIFY_EMAIL_PAGE | typeof CONFIRM_EMAIL_PAGE;

export const MAILED_LINK_COOKIE_NAME = "balancia_mailed_link";

/**
 * An hour, like the join link's: long enough to read one page and reload it.
 * Past it the mail is still there to be opened again.
 */
export const MAILED_LINK_COOKIE_TTL_SECONDS = 60 * 60;

/** The fields on the pages' forms; only a new account's has a password. */
export const TOKEN_FIELD = "token";
export const PASSWORD_FIELD = "password";

/** Why a new account's page is being shown again. */
export const PROBLEMS = ["password", "tooMany"] as const;
export type Problem = (typeof PROBLEMS)[number];

/**
 * A token and a password, whose 512 characters can take twelve bytes each once
 * they are encoded; anything larger is not one of these forms.
 */
const MAX_FORM_BYTES = 16 * 1024;

/**
 * What the page's form posted, with nothing for whatever it did not.
 *
 * The token is taken from here and never from the cookie: a second link opened
 * in another tab replaces the cookie, and the form would then act on an
 * address other than the one written above it.
 */
export async function postedAnswer(
  request: Request,
): Promise<{ token: string; password: string }> {
  let fields = new URLSearchParams();
  try {
    fields = new URLSearchParams(
      (await readRequestText(request, MAX_FORM_BYTES)) ?? "",
    );
  } catch {
    // A body that stopped halfway is a form nobody finished sending.
  }
  return {
    token: fields.get(TOKEN_FIELD) ?? "",
    password: fields.get(PASSWORD_FIELD) ?? "",
  };
}
