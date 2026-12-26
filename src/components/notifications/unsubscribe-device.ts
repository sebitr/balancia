/**
 * Taking this browser off push, as part of leaving an account on it.
 *
 * A push subscription belongs to the browser, not to the session. Before this,
 * signing out left it registered to the account that had turned push on, so
 * that account's notifications — the expense, the amount, who added it — went
 * on arriving on the lock screen of a phone somebody else was now using. And
 * nothing on the server can take it off unasked: a subscription row records
 * the account and the endpoint, and no session, so the server cannot tell
 * which of an account's devices is the one signing out. Only this browser
 * knows its own endpoint.
 *
 * **Signing out does not call this.** It sends the endpoint along with the
 * request that ends the session and unsubscribes the browser only once that
 * has succeeded, so a sign-out that failed leaves push on (`sign-out.ts`).
 * What calls this is a deleted account (`leaveDevice`), in two steps:
 *
 *  1. **The server forgets it**, through the same `DELETE
 *     /api/push/subscriptions` the push switch uses, by endpoint. The
 *     account's rows have gone with it, so this answers 401 and changes
 *     nothing.
 *  2. **The browser unsubscribes**, which kills the endpoint at the push
 *     service. This is the step that actually stops the notifications: an
 *     endpoint that is dead is answered 404 or 410, and any row left behind is
 *     deleted then (`delivery.ts`).
 *
 * The next person to sign in finds push off on this device and turns it on for
 * themselves if they want it — the settings screen reads the browser's live
 * subscription, not anything remembered (`usePushSubscription`).
 *
 * Never throws, and never waits on a worker that is not there: no service
 * worker, no subscription, a request that fails — none of them is a reason to
 * stop clearing the device.
 */
export async function unsubscribeThisDevice(): Promise<void> {
  const subscription = await currentSubscription();
  if (!subscription) return;

  try {
    await fetch("/api/push/subscriptions", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ endpoint: subscription.endpoint }),
    });
  } catch {
    // Left for the next send to prune; see step 2 above.
  }

  try {
    await subscription.unsubscribe();
  } catch {
    // Nothing more this page can do about it.
  }
}

/**
 * This browser's push subscription, if it has one. Sign-out reads it to tell
 * the server which one to forget (`sign-out.ts`).
 *
 * `getRegistration()` rather than `serviceWorker.ready`: `ready` never settles
 * on a page no worker controls — a development server, plain HTTP, a browser
 * that refused to install it — and sign-out would hang on it. A subscription
 * belongs to a registration, so no registration means no subscription.
 */
export async function currentSubscription(): Promise<PushSubscription | null> {
  try {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
      return null;
    }
    const registration = await navigator.serviceWorker.getRegistration();
    return (await registration?.pushManager?.getSubscription()) ?? null;
  } catch {
    return null;
  }
}
