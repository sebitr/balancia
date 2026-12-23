import { matchPublicPath } from "@/lib/public-pages";

/**
 * Screens whose answer depends on whether somebody is signed in, and whose
 * signed-out version is the one a stranger sees.
 *
 * `/` redirects a signed-in reader to the dashboard, and `/register` and the
 * sign-in screens say "create an account" to whoever is not. The server
 * answers each of these `no-store`, correctly. The service worker is what
 * used to keep a copy anyway, in the page cache shared with the signed-in
 * screens, and serve it whenever the server took longer than five seconds —
 * a cold start, a bad signal. Nothing emptied that copy on sign-in (only
 * sign-out does), so a reader who had looked at the homepage before they had
 * an account was shown it again afterwards, in the language they had then,
 * with "Create account" buttons, instead of the dashboard they were
 * entitled to.
 *
 * These are never cached by the worker. A reader offline on one of them gets
 * the offline screen, which is the answer to "there is no server" that does
 * not pretend to know who they are.
 */
const SIGNED_OUT_SCREENS = [
  "/register",
  "/sign-in",
  "/forgot-password",
  "/reset-password",
  // The two mailed links and the page under each: an answer about one link,
  // with its token in the form.
  "/verify-email",
  "/confirm-email",
];

export function isSignedOutPage(pathname: string): boolean {
  if (matchPublicPath(pathname) !== null) return true;
  return SIGNED_OUT_SCREENS.some(
    (screen) => pathname === screen || pathname.startsWith(`${screen}/`),
  );
}
