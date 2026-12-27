/**
 * Where the iPhone app's trip through the browser goes, and how it ends.
 *
 * Free of imports, like `apple-paths.ts`, because the sign-in page, the screen
 * that asks, the route that answers and the tests all name them.
 */

/** The screen that asks whether to sign the app in. */
export const APP_SIGN_IN_PATH = "/sign-in/app";

/** What that screen's form posts to. */
export const APP_SIGN_IN_DECISION_PATH = "/sign-in/app/decision";

/** Where `ASWebAuthenticationSession` waits for the browser to be sent. */
export const APP_SIGN_IN_RETURN = "balancia://signed-in";
