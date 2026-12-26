import { unstable_rethrow } from "next/navigation";
import { forgetDevice } from "@/lib/offline/forget";
import { forgetKnownGroups } from "@/components/layout/known-groups";
import {
  currentSubscription,
  unsubscribeThisDevice,
} from "@/components/notifications/unsubscribe-device";
import { signOutAction } from "@/modules/auth/actions";

const REQUEST_TIMEOUT_MS = 15_000;

/** Absent on browsers too old to have it, which then wait as long as they do. */
function deadline(): AbortSignal | null {
  return AbortSignal.timeout?.(REQUEST_TIMEOUT_MS) ?? null;
}

/**
 * What signing out does on this side of the network, in the order it happens.
 *
 * Nothing on the device is touched until the server says the session is over.
 * Deleting first and ending the session after left somebody with no connection
 * signed in all the same, with the expenses they had not sent yet gone.
 *
 * 1. **The session ends, with the header.** `DELETE /api/auth/session` revokes
 *    the session and clears the cookie, and its answer carries
 *    `Clear-Site-Data: "cache"` for the browser's own HTTP cache. That header
 *    is why this is a request: a Server Action cannot set one. The request
 *    names this browser's push endpoint, so the server forgets the
 *    subscription while it still knows whose it is, and only if the session
 *    really ended: a failed sign-out leaves push as it was.
 * 2. **The device forgets.** The list of groups the sidebar keeps in memory
 *    for the length of the page (see `known-groups.tsx`), since nothing reloads
 *    the page on the way out or on the next sign-in, then the worker's page
 *    cache and the offline database (see `forget.ts`).
 * 3. **The browser unsubscribes** from push, which kills the endpoint at the
 *    push service even if the server's half of step 1 failed.
 * 4. **The Server Action** contributes the redirect, to the homepage or
 *    wherever a demo sends people, along with the router-cache purge Next
 *    performs after any action that writes a cookie. If it cannot be reached,
 *    a full load of `/` stands in: the person is signed out by then, and the
 *    page must not stay up as if they were not.
 *
 * Each wait, the action included, ends after `REQUEST_TIMEOUT_MS`, since the sheet cannot be
 * closed while this runs. A request that timed out may still have been acted
 * on, which the question about who is signed in settles like any lost answer.
 *
 * `false` means the server could not end the session and nothing was touched.
 * It never throws.
 */
export async function signOut(): Promise<boolean> {
  // Read, not removed: push stays on until the session is known to be over.
  const subscription = await currentSubscription();

  if (!(await endSession(subscription?.endpoint))) {
    // The server may have ended it and only the answer got lost.
    if (!(await isSignedOut())) return false;
    // Again, for the header that went missing with that answer.
    await endSession(subscription?.endpoint);
  }

  forgetKnownGroups();
  await forgetDevice();
  try {
    await subscription?.unsubscribe();
  } catch {
    // Nothing more this page can do about it.
  }

  try {
    await beforeDeadline(signOutAction());
  } catch (error) {
    // A full load, not a router push: it drops everything the page holds.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    if (!isNextRedirect(error)) window.location.assign("/");
  }
  return true;
}

/**
 * The same cleanup for a closed account.
 *
 * The session has already gone with the account there, and so have its push
 * rows, which are deleted with the user, so the server's half of unsubscribing
 * answers 401 and changes nothing. The browser's half is the one that matters:
 * without it the endpoint stays live at the push service. Nothing here waits
 * on the server: there is no session left to keep this device's copy for.
 */
export async function leaveDevice(): Promise<void> {
  forgetKnownGroups();
  await forgetDevice();
  await unsubscribeThisDevice();
  // For the header. The route answers the same without a session.
  await endSession();
}

/**
 * Asks the server to end the session, and says whether it did.
 *
 * Only the route's own answer counts: a captive portal answers 200 too, with a
 * page of its own.
 */
async function endSession(pushEndpoint?: string): Promise<boolean> {
  try {
    const response = await fetch("/api/auth/session", {
      method: "DELETE",
      credentials: "same-origin",
      signal: deadline(),
      ...(pushEndpoint && {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pushEndpoint }),
      }),
    });
    if (!response.ok) return false;
    const answer = (await response.json()) as { ok?: unknown };
    return answer.ok === true;
  } catch {
    return false;
  }
}

/**
 * Whether Balancia says nobody's account is signed in here.
 *
 * The status alone is not its word: a login proxy in front of an instance
 * answers 401 itself, to this and to the DELETE, while the session behind it is
 * as live as before. So the route's 401 is told by its `code`.
 */
async function isSignedOut(): Promise<boolean> {
  try {
    const response = await fetch("/api/auth/session", {
      credentials: "same-origin",
      signal: deadline(),
    });
    const answer = (await response.json()) as {
      user?: unknown;
      code?: unknown;
    };
    if (response.status === 401) return answer.code === "signedOut";
    // A guest cookie answers 200 with no user.
    return response.ok && answer.user === null;
  } catch {
    return false;
  }
}

/** Gives up on an action that neither answers nor fails. */
function beforeDeadline<T>(work: Promise<T>): Promise<T> {
  const signal = deadline();
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      signal?.addEventListener("abort", () => reject(signal.reason));
    }),
  ]);
}

/** A `redirect()` in an action reaches its caller as a thrown error. */
function isNextRedirect(error: unknown): boolean {
  try {
    unstable_rethrow(error);
    return false;
  } catch {
    return true;
  }
}
