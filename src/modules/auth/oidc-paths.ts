/**
 * The two single sign-on endpoint paths, and nothing else.
 *
 * Apart from oidc.ts for the reason `apple-paths.ts` is: the button that
 * renders in the browser and the server both name them, and an operator
 * registers the callback with their provider. Free of imports so it stays safe
 * on either side.
 */

export const OIDC_START_PATH = "/api/auth/oidc/start";
export const OIDC_CALLBACK_PATH = "/api/auth/oidc/callback";
