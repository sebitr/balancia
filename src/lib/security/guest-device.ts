import { isWellFormedToken } from "./tokens";

/**
 * The guest sessions one device holds.
 *
 * A guest session is one seat in one group, and stays that: nothing here
 * widens what a session reaches (see `guest-session.ts`). What changed is that
 * a browser used to hold exactly one, so opening a second group's personal
 * link replaced the first and the guest lost the group they already had. Now
 * the `balancia_guest` cookie holds a short list of session tokens, newest
 * first, and each request picks the one that belongs to the group it asks
 * about. Two links are two sessions, never one session with two groups.
 *
 * Everything in this file is arithmetic on that list, kept pure so that the
 * rules — one session per group, a cap, which one a request gets — can be
 * tested without a cookie jar or a database.
 */

/**
 * How many groups one browser keeps as a guest.
 *
 * The cap is the cookie's size, with room to spare: a token is 43 characters,
 * so ten of them and their separators come to 439 bytes, against the 4096 a
 * browser allows one cookie. Past it, the group whose link was opened longest
 * ago is taken off this device to make room. Nothing is lost by that — the
 * seat and its link are untouched on the server, and opening the link again
 * brings the group back — which is why it happens without a question.
 */
export const MAX_GUEST_SESSIONS = 10;

/** Not in the base64url alphabet, so it can never be part of a token. */
const SEPARATOR = ".";

/**
 * The tokens a cookie value holds, newest first.
 *
 * A value written before this list existed is one bare token, and reads as a
 * list of one. Anything malformed is dropped rather than refused, so a cookie
 * damaged in one place still opens the groups the rest of it holds; repeats
 * keep their first place; and a value longer than the cap is cut to it.
 */
export function parseGuestCookie(value: string | undefined): string[] {
  if (!value) return [];
  const tokens: string[] = [];
  for (const candidate of value.split(SEPARATOR)) {
    if (!isWellFormedToken(candidate) || tokens.includes(candidate)) continue;
    tokens.push(candidate);
    if (tokens.length === MAX_GUEST_SESSIONS) break;
  }
  return tokens;
}

export function serializeGuestCookie(tokens: readonly string[]): string {
  return tokens.join(SEPARATOR);
}

/** A session this device holds, by its token and the group it opens. */
export interface HeldGuestSession {
  readonly token: string;
  readonly groupId: string;
}

/**
 * The list after a newly redeemed session is added to it.
 *
 * It goes first, because it is the group the guest is opening now. A session
 * the device already held for the same group is replaced rather than kept
 * beside it: a request names a group and must find exactly one seat there,
 * and the newest link is the one its holder meant. What falls off the end
 * past the cap is returned as `dropped`, oldest last, so the caller can say
 * so.
 */
export function holdGuestSession<T extends HeldGuestSession>(
  held: readonly T[],
  added: T,
): { held: T[]; dropped: T[] } {
  const others = held.filter(
    (session) =>
      session.groupId !== added.groupId && session.token !== added.token,
  );
  const next = [added, ...others];
  return {
    held: next.slice(0, MAX_GUEST_SESSIONS),
    dropped: next.slice(MAX_GUEST_SESSIONS),
  };
}

/** The list without the session for `groupId`, and that session if there was one. */
export function releaseGuestGroup<T extends HeldGuestSession>(
  held: readonly T[],
  groupId: string,
): { held: T[]; released: T | null } {
  const released = held.find((session) => session.groupId === groupId) ?? null;
  return {
    held: held.filter((session) => session.groupId !== groupId),
    released,
  };
}

/**
 * The list with `groupId`'s session moved to the front, or null when the
 * device holds none for it.
 *
 * The front is the session a request that names no group gets: the invite
 * screen, the registration flow, and the claim that runs when this browser
 * signs in. Moving a group there is how "Create your account" pressed inside
 * one group makes an account of *that* seat rather than of whichever link
 * happened to be opened last.
 */
export function focusGuestGroup<T extends HeldGuestSession>(
  held: readonly T[],
  groupId: string,
): T[] | null {
  const focused = held.find((session) => session.groupId === groupId);
  if (!focused) return null;
  return [focused, ...held.filter((session) => session !== focused)];
}

/**
 * Which held session a request acts as.
 *
 * Asked about a group, the session for that group. Asked about a group the
 * device holds no session for — or about none — the first one: a request for
 * a stranger's group then reaches `authorizeGroup` as the guest of some other
 * group, and is refused there exactly as it was when a device held one
 * session. Never a lookup, never a widening.
 */
export function chooseGuestSession<T extends { readonly groupId: string }>(
  held: readonly T[],
  groupId?: string,
): T | null {
  if (groupId !== undefined) {
    const matching = held.find((session) => session.groupId === groupId);
    if (matching) return matching;
  }
  return held[0] ?? null;
}
