import "server-only";
import { z } from "zod";
import { open, seal } from "@/lib/security/secret-box";

/**
 * Which browser registered the account a confirmation link is for.
 *
 * Spending the link proves control of the inbox, and nothing about who is
 * holding the browser it was opened in. For a long time that did not matter,
 * because the link only marked the address verified. It started to matter the
 * day `/verify-email` began signing the opener in, since a new session is
 * settled like any other — which claims whatever guest seat the browser's
 * cookie holds. A link is only a URL, and a URL can be forwarded: somebody
 * registers their own address, leaves the mail unopened, and sends the link
 * to a guest in some group. One click signs the guest's browser into the
 * sender's account and moves the guest's seat, their history and their
 * balance, across to it, retiring the guest's own link on the way.
 *
 * So registration leaves this cookie behind, and only a browser that carries
 * it for the password now on the account is signed in by the link, or spends
 * it by opening it at all. Everywhere else the reader is asked for that
 * password first: they may simply have read their mail on another device, or
 * may never have asked for an account, and the forwarder, by construction,
 * never handed it over.
 *
 * It names the password that was set here (`passwordCredential`), and not the
 * account. An account whose address is unproved can be begun again by anybody
 * who types that address (`reclaimUnclaimedAccount`), and it is then the same
 * row with somebody else's name and password on it. A cookie naming the
 * account would go on vouching for that second attempt in the browser that
 * made the first.
 *
 * The value is sealed rather than merely random, so the route needs no row to
 * check it against: it opens only under this instance's `AUTH_SECRET`, only
 * for this purpose, and it says when it stops counting. A cookie planted from
 * elsewhere, or one lifted from another registration, opens to the wrong
 * answer or to nothing.
 */

export const REGISTRATION_COOKIE_NAME = "balancia_registration";

/**
 * Sent to the route that spends the link, and to the page under it that asks
 * first, which does not read it. Nothing else in the app sees it.
 */
export const REGISTRATION_COOKIE_PATH = "/verify-email";

/**
 * As long as the link it vouches for (`EMAIL_VERIFICATION_TTL_MS`): a
 * confirmation read after supper should still sign in the browser that asked
 * for it.
 */
export const REGISTRATION_COOKIE_TTL_SECONDS = 24 * 60 * 60;

const PURPOSE = "registration-browser";

const payloadSchema = z.object({
  credential: z.string().min(1),
  /** Milliseconds since the epoch. */
  expiresAt: z.number().int(),
});

/** `credential` is which password was set, as `registerUser` returns it. */
export function encodeRegistration(
  credential: string,
  now = new Date(),
): string {
  return seal(
    PURPOSE,
    JSON.stringify({
      credential,
      expiresAt: now.getTime() + REGISTRATION_COOKIE_TTL_SECONDS * 1000,
    }),
  );
}

/**
 * Whether the cookie says `credential` was chosen in a registration made in
 * this browser, and still counts.
 *
 * The expiry travels inside the seal as well as on the cookie, because the
 * browser's own expiry is a courtesy the server cannot see: a value copied
 * out of a cookie jar would otherwise vouch for its account forever.
 */
export function registeredHere(
  raw: string | undefined,
  credential: string,
  now = new Date(),
): boolean {
  const opened = open(PURPOSE, raw ?? null);
  if (!opened) return false;

  try {
    const parsed = payloadSchema.safeParse(JSON.parse(opened));
    return (
      parsed.success &&
      parsed.data.credential === credential &&
      parsed.data.expiresAt > now.getTime()
    );
  } catch {
    return false;
  }
}
