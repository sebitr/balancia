/// <reference lib="webworker" />
import { Serwist, NetworkFirst, NetworkOnly, CacheFirst } from "serwist";
import type { PrecacheEntry, SerwistGlobalConfig } from "serwist";
import { applicationServerKey } from "@/lib/push/application-server-key";
import { PAGES_CACHE } from "@/lib/offline/forget";
import { saveSharedPayload } from "@/lib/offline/shared";
import { isLivePath, LIVE_ENTRIES_PATTERN } from "@/lib/live/live-path";
import { answerSavedCopyQuestion, savedCopyPlugin } from "@/lib/pwa/saved-copy";
import { isSignedOutPage } from "@/lib/pwa/signed-out-pages";

/**
 * Balancia service worker.
 *
 * Caching rules, and why each one is what it is:
 *
 *  - Versioned build assets (/_next/static/**) are immutable, so CacheFirst.
 *  - Icons and the manifest are safe to cache and rarely change.
 *  - Authenticated financial views are NetworkFirst: always try the server, so
 *    a balance is never shown from a stale cache when the network is up. The
 *    cached copy exists only so a brief drop-out does not blank the screen,
 *    and the page it draws says when it is from (`FreshnessNotice`).
 *    Because those copies are somebody's balances, signing out deletes the
 *    cache that holds them — from the page, not from here; see `forget.ts`.
 *  - Pages whose answer depends on who is signed in — the homepage, the
 *    comparison pages, /register, /sign-in — are NetworkOnly. Cached under the
 *    page cache, the signed-out version was served to a signed-in reader
 *    whenever the server took over five seconds; see `signed-out-pages.ts`.
 *  - Authentication endpoints (/api/auth/**) are NEVER cached. A cached session
 *    response is a security problem, not a performance win.
 *  - Mutations (anything not GET) are never cached or replayed by the worker,
 *    and there is no Background Sync. Offline entry does exist, but it is the
 *    page's: new expenses, edits and repayments are queued in IndexedDB and
 *    sent by the page once it is back online, as the person who typed them
 *    (`src/lib/offline/`, `docs/offline.md`). An edit carries the version it
 *    started from, and the server refuses it if that has moved.
 *  - Anything not matched falls through to the network, with an offline shell
 *    for navigations.
 */

declare global {
  interface WorkerGlobalScope extends SerwistGlobalConfig {
    __SW_MANIFEST: (PrecacheEntry | string)[] | undefined;
  }
}

declare const self: ServiceWorkerGlobalScope;

const OFFLINE_URL = "/offline";

/**
 * Cache holding the optional model files. Bump the suffix when the models
 * installed under `public/models` change incompatibly, so browsers that
 * already cached the old ones fetch the new ones instead of serving a model
 * the current worker cannot use.
 */
const MODEL_CACHE = "balancia-models-v2";

/** Where the manifest's `share_target` posts, and the screen that reads it. */
const SHARE_PATH = "/share";

/**
 * Another app's share sheet, arriving as a POST.
 *
 * Registered **before** `serwist.addEventListeners()` on purpose. Both are
 * fetch listeners, the first to call `respondWith` wins, and Serwist's rules
 * would otherwise send this straight to the network as an uncached mutation —
 * where Next answers 405, because `/share` is a GET screen.
 *
 * What happens here is the whole of the share target's mechanism: take the
 * form, put it in the device's own store, and answer with a redirect to the
 * screen. The redirect matters as much as the store does. Rendering a page in
 * response to the POST would leave a form submission in the history, and the
 * back button would re-submit it; a 303 to a GET leaves the person on an
 * ordinary screen they can reload, leave and come back to.
 *
 * `event.respondWith` is called synchronously with a promise, rather than
 * after awaiting the form — a fetch handler that awaits first has already let
 * the event fall through to the network by the time it decides.
 */
async function stashShare(request: Request): Promise<Response> {
  try {
    const form = await request.formData();
    const file = form.get("media");
    await saveSharedPayload({
      sharedAt: Date.now(),
      title: fieldOf(form, "title"),
      text: fieldOf(form, "text"),
      url: fieldOf(form, "url"),
      file: file instanceof File && file.size > 0 ? file : null,
    });
  } catch {
    // A share that cannot be stored still lands on the screen, which then
    // shows its empty state. Failing the navigation instead would leave
    // somebody looking at a browser error after tapping Balancia in a share
    // sheet, which is a worse answer than an empty drawer.
  }
  return Response.redirect(new URL(SHARE_PATH, self.location.origin), 303);
}

function fieldOf(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (
    event.request.method === "POST" &&
    url.origin === self.location.origin &&
    url.pathname === SHARE_PATH
  ) {
    event.respondWith(stashShare(event.request));
  }
});

const serwist = new Serwist({
  precacheEntries: self.__SW_MANIFEST,
  skipWaiting: true,
  clientsClaim: true,
  navigationPreload: true,
  runtimeCaching: [
    {
      // Authentication: never cached, never served from a cache.
      matcher: ({ url }) => url.pathname.startsWith("/api/auth"),
      handler: new NetworkOnly(),
    },
    {
      // Receipt downloads carry private content; keep them off disk.
      matcher: ({ url }) => url.pathname.includes("/attachments/"),
      handler: new NetworkOnly(),
    },
    {
      // Every other API call, and all mutations, go straight to the network.
      // Save one, which nothing here may answer: see `live-path.ts`.
      matcher: ({ url, request }) =>
        !isLivePath(url.pathname) &&
        (url.pathname.startsWith("/api/") || request.method !== "GET"),
      handler: new NetworkOnly(),
    },
    {
      // Immutable, content-hashed build output.
      matcher: ({ url }) => url.pathname.startsWith("/_next/static/"),
      handler: new CacheFirst({
        cacheName: "balancia-static",
      }),
    },
    {
      /*
       * Optional local-inference assets: the OCR models, the embedding model,
       * the onnxruntime WebAssembly binary, and pdf.js's image codecs for the
       * scanned PDFs no browser decodes natively.
       *
       * CacheFirst, and deliberately *not* precached. Together these are tens
       * of megabytes, and precaching them would download the lot on every
       * install — including for the majority of people who never scan a
       * receipt. Cached on first use instead, which also means the second scan
       * needs no network at all.
       *
       * The cache name carries a version because these files are served from
       * stable paths: an operator who reinstalls a newer model bumps
       * MODEL_CACHE, and the old bytes are dropped rather than served forever.
       * The same applies to `/pdfjs/`, which `pnpm build` refreshes from
       * whichever pdfjs-dist the lockfile pins.
       */
      matcher: ({ url }) =>
        url.pathname.startsWith("/models/") ||
        url.pathname.startsWith("/pdfjs/"),
      handler: new CacheFirst({ cacheName: MODEL_CACHE }),
    },
    {
      // Manifest icons, plus the app icons Next.js links into <head>. Those
      // carry a cache-busting query, so match on the path alone.
      matcher: ({ url }) =>
        url.pathname.startsWith("/icons/") ||
        url.pathname === "/icon.svg" ||
        url.pathname === "/apple-icon.png" ||
        url.pathname === "/favicon.ico" ||
        url.pathname === "/manifest.webmanifest",
      handler: new CacheFirst({ cacheName: "balancia-assets" }),
    },
    {
      // Signed-out screens: never kept, so never served to somebody who has
      // since signed in. The offline fallback below still answers a failure.
      matcher: ({ request, url }) =>
        request.mode === "navigate" && isSignedOutPage(url.pathname),
      handler: new NetworkOnly(),
    },
    {
      // Financial views: network first, cache only as a stop-gap.
      matcher: ({ request }) => request.mode === "navigate",
      handler: new NetworkFirst({
        cacheName: PAGES_CACHE,
        networkTimeoutSeconds: 5,
        // So the page can say it is a copy; see `saved-copy.ts`.
        plugins: [savedCopyPlugin],
      }),
    },
  ],
  fallbacks: {
    entries: [
      {
        url: OFFLINE_URL,
        matcher: ({ request }) => request.mode === "navigate",
      },
    ],
  },
});

serwist.addEventListeners();

self.addEventListener("message", (event) => {
  answerSavedCopyQuestion(event);
});

/*
 * What an open form says about itself does not come through here at all.
 *
 * Leaving it alone below is not enough: the browser still asks this worker,
 * on behalf of the page, and the last thing a form says is said while its page
 * goes away. With nobody left to ask for, it was lost more often than not, and
 * the group went on reading "Grace is editing" for a minute. A browser that
 * cannot be told this ahead of time still has that minute to fall back on.
 */
self.addEventListener("install", (event) => {
  const routes = event as ExtendableEvent & {
    addRoutes?: (rule: {
      condition: { urlPattern: URLPatternInit };
      source: "network";
    }) => Promise<void>;
  };
  void routes
    .addRoutes?.({
      condition: { urlPattern: { pathname: LIVE_ENTRIES_PATTERN } },
      source: "network",
    })
    .catch(() => {});
});

/**
 * Push notifications.
 *
 * The payload arrives encrypted end to end (RFC 8291) and is decrypted by the
 * browser before this handler sees it, so the push service in the middle
 * relayed ciphertext it could not read. What lands here is the JSON the server
 * rendered in the recipient's language.
 */

interface PushPayload {
  readonly title: string;
  readonly body: string;
  readonly url: string;
  readonly tag: string;
  readonly notificationId: string;
}

/** Everything Balancia sends is a real event; nothing here is promotional. */
const FALLBACK_TITLE = "Balancia";

function parsePayload(event: PushEvent): PushPayload | null {
  if (!event.data) return null;
  try {
    const parsed: unknown = event.data.json();
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      typeof (parsed as PushPayload).title !== "string" ||
      typeof (parsed as PushPayload).body !== "string"
    ) {
      return null;
    }
    return parsed as PushPayload;
  } catch {
    return null;
  }
}

self.addEventListener("push", (event) => {
  const payload = parsePayload(event);

  // Chrome revokes the push permission from an origin that receives a message
  // and shows nothing, so there is always a notification — even for a payload
  // that failed to parse.
  const title = payload?.title ?? FALLBACK_TITLE;
  const options: NotificationOptions = {
    body: payload?.body ?? "",
    icon: "/icons/icon-192.png",
    badge: "/icons/badge-72.png",
    // Collapses repeated news about one expense into a single card.
    tag: payload?.tag ?? "balancia",
    data: { url: payload?.url ?? "/notifications" },
  };

  event.waitUntil(
    (async () => {
      await self.registration.showNotification(title, options);

      // Tell any open tab to re-read its unread count. Without this the lock
      // screen updates and the header does not, until the next navigation.
      const clients = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      for (const client of clients) {
        client.postMessage({ type: "balancia:notification" });
      }
    })(),
  );
});

/**
 * Opening a notification.
 *
 * Focuses a tab that already has Balancia open rather than piling up windows;
 * only when there is none does it open one.
 */
self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const data = event.notification.data as { url?: string } | undefined;
  const target = new URL(data?.url ?? "/notifications", self.location.origin);
  // Never navigate somewhere else because a payload said so.
  const path =
    target.origin === self.location.origin
      ? `${target.pathname}${target.search}`
      : "/notifications";

  event.waitUntil(
    (async () => {
      const clients = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      for (const client of clients) {
        if (new URL(client.url).origin !== self.location.origin) continue;
        await client.focus();
        if ("navigate" in client) {
          await client.navigate(path);
        }
        return;
      }
      await self.clients.openWindow(path);
    })(),
  );
});

/**
 * Endpoint rotation.
 *
 * A push service may retire a subscription and hand the browser a new one. The
 * server has to be told, or this device silently stops being notified — the
 * failure mode nobody reports because nothing visibly breaks.
 */
self.addEventListener("pushsubscriptionchange", (event) => {
  const change = event as PushSubscriptionChangeEvent;
  event.waitUntil(
    (async () => {
      try {
        const response = await fetch("/api/push/key");
        if (!response.ok) return;
        const { publicKey } = (await response.json()) as {
          publicKey: string | null;
        };
        if (!publicKey) return;

        const subscription = await self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: applicationServerKey(publicKey),
        });

        await fetch("/api/push/subscriptions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            subscription,
            // Lets the server drop the row this one replaces.
            previousEndpoint: change.oldSubscription?.endpoint ?? null,
          }),
        });
      } catch {
        // Nothing useful to do here: the settings page re-subscribes on its
        // next visit, and the server drops the endpoint when it 404s.
      }
    })(),
  );
});
