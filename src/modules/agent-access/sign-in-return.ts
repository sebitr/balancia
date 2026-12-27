import { APP_SIGN_IN_PATH } from "@/modules/auth/app-paths";
import { OAUTH_AUTHORIZE_PATH } from "./constants";

/**
 * Where signing in sends a person afterwards.
 *
 * Almost always the dashboard, and the sign-in page has never honoured a
 * `next` in the address. Two screens need it to, and for the same reason:
 * something outside the browser is waiting for an answer that only they give.
 *
 *  - The consent page for an AI agent. Somebody who adds Balancia to Claude
 *    while signed out is sent to sign in, and landing on the dashboard
 *    afterwards would strand the connection they were in the middle of.
 *  - The page that signs the iPhone app in (`modules/auth/app-sign-in.ts`),
 *    which is open in a sheet over the app and has nothing else to show.
 *
 * So this honours `next` for those paths and refuses everything else. A
 * return address accepted from the address bar is an open redirect waiting for
 * somebody to write to it, and a general one would be exactly that; an
 * allowlist of two paths, with the query kept as given, is not. The query is
 * the request each screen was opened with, which it validates in full before
 * it shows anything.
 */
const DEFAULT_DESTINATION = "/dashboard";

const RETURN_PATHS = [OAUTH_AUTHORIZE_PATH, APP_SIGN_IN_PATH];

const HOST = "http://return.invalid";

export function signInDestination(next: unknown): string {
  if (typeof next !== "string") return DEFAULT_DESTINATION;
  const path = RETURN_PATHS.find((known) => next.startsWith(`${known}?`));
  if (!path) return DEFAULT_DESTINATION;
  if (next.length > 4096) return DEFAULT_DESTINATION;
  // The parser drops tabs and newlines before it reads anything, and treats a
  // backslash as a slash; none belongs in an address the app wrote.
  if (/[\\\s\p{Cc}]/u.test(next)) return DEFAULT_DESTINATION;

  let url: URL;
  try {
    url = new URL(next, HOST);
  } catch {
    return DEFAULT_DESTINATION;
  }
  if (url.origin !== HOST || url.pathname !== path) {
    return DEFAULT_DESTINATION;
  }
  return `${url.pathname}${url.search}`;
}
