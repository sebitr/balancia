import { NextResponse, type NextRequest } from "next/server";
import { isWebAssemblyInferenceEnabled } from "@/lib/env";
import { LOCALE_HEADER_NAME } from "@/i18n/locales";
import { umamiDestination } from "@/lib/analytics/umami";
import { matchPublicPath } from "@/lib/public-pages";
import { offlineScriptSources } from "@/lib/pwa/offline-policy";
import { OFFLINE_URL } from "@/lib/pwa/precache-urls.mjs";
import { APPLE_CALLBACK_PATH } from "@/modules/auth/apple-paths";
import { SHARE_CARD_PREFIX } from "@/modules/groups/share-card";

/**
 * Security headers and origin validation.
 *
 * This is Next.js 16's `proxy` convention (the former `middleware`). It runs on
 * the Node.js runtime for every request and does three things:
 *
 *  1. Sets a strict Content-Security-Policy with a per-request nonce, plus the
 *     usual hardening headers. The offline page, a file written at build time,
 *     has hashes in the nonce's place; see `lib/pwa/offline-policy.ts`.
 *  2. Rejects cross-origin state-changing requests whose Origin header does not
 *     match the host — a defence-in-depth CSRF check on top of the framework's
 *     own Server Action origin validation and SameSite cookies.
 *  3. Reads the language off a public page's address — `/fr` is the homepage
 *     in French — and hands it to the render as a request header.
 *
 * A correlation ID is attached so a request can be followed through the logs.
 */

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * The one endpoint a cross-origin POST is supposed to reach.
 *
 * Sign in with Apple returns its result as a form POST from
 * appleid.apple.com, so the origin check below would reject every completed
 * sign-in. What stands in for it there is the `state` parameter: the callback
 * compares it against an HMAC-signed, browser-bound cookie before it does
 * anything, which is the defence this check approximates for everything else.
 *
 * Kept to an exact path — not a prefix — so it exempts that handler and no
 * route that might later be added beside it.
 */
const CROSS_ORIGIN_POST_ALLOWED = new Set([APPLE_CALLBACK_PATH]);

/** The share card, and only it — see the resource policy below. */
function isShareCard(pathname: string): boolean {
  return pathname.startsWith(`${SHARE_CARD_PREFIX}/`);
}

/**
 * Which scripts a page may start.
 *
 * 'strict-dynamic' lets Next's own bootstrap load its chunks; the nonce is
 * what actually authorizes the first script.
 *
 * Note what is *not* here: the Umami host. Under 'strict-dynamic' browsers
 * ignore host allowlists in this directive entirely, and the tracker tag
 * carries the nonce like everything else. Listing the host would suggest it
 * was doing something.
 *
 * `/offline` is the one page no nonce can be in, and is matched exactly so
 * that it stays the only one. A change to what it is sent has to reach devices
 * that already hold a copy: see `OFFLINE_POLICY_REVISION`.
 */
function scriptSources(
  pathname: string,
  nonce: string,
  isDevelopment: boolean,
): readonly string[] {
  if (pathname === OFFLINE_URL && !isDevelopment) {
    const offline = offlineScriptSources();
    if (offline) return offline;
  }
  return ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'"];
}

function buildCsp(scripts: readonly string[], isDevelopment: boolean): string {
  // Compiling WebAssembly needs its own token. Added only where the operator
  // asked for a local-inference feature — the embedding model, receipt
  // scanning, or both — so the default policy stays strict. It permits WASM
  // compilation and nothing else; it is not `unsafe-eval`.
  const localInference = isWebAssemblyInferenceEnabled();

  // Where public-page counts would go, if any are sent. Deliberately the
  // compiled-in destination rather than the live telemetry state: this runs on
  // every request and must not read the database, and a permission is not a
  // request. The directive is therefore a superset of when the tag actually
  // renders — it allows a connection that only an opted-in instance makes.
  //
  // Being a superset is also what removes a race: the policy does not have to
  // be recomputed when an administrator moves the telemetry switch.
  const umami = umamiDestination();

  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": [
      ...scripts,
      ...(localInference ? ["'wasm-unsafe-eval'"] : []),
      ...(isDevelopment ? ["'unsafe-eval'"] : []),
    ],
    // Next injects inline <style> for its CSS; a nonce cannot cover all of it.
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:"],
    "font-src": ["'self'", "data:"],
    // Balancia talks to its own origin, and — on a build that carries a
    // website ID — to the collector that counts the public pages. That host is
    // derived from the compiled-in script URL rather than stated separately,
    // so the address the tracker posts to and the address this admits cannot
    // drift apart.
    "connect-src": [
      "'self'",
      ...(umami ? [umami.origin] : []),
      ...(isDevelopment ? ["ws:", "wss:"] : []),
    ],
    "worker-src": ["'self'", "blob:"],
    "manifest-src": ["'self'"],
    "frame-ancestors": ["'none'"],
    "form-action": ["'self'"],
    "base-uri": ["'self'"],
    "object-src": ["'none'"],
  };

  const parts = Object.entries(directives).map(
    ([directive, values]) => `${directive} ${values.join(" ")}`,
  );
  if (!isDevelopment) {
    parts.push("upgrade-insecure-requests");
  }
  return parts.join("; ");
}

export function proxy(request: NextRequest): NextResponse {
  const isDevelopment = process.env.NODE_ENV === "development";

  // Origin check for state-changing requests. Server Actions are additionally
  // protected by Next.js itself; this covers route handlers too.
  if (
    !SAFE_METHODS.has(request.method) &&
    !CROSS_ORIGIN_POST_ALLOWED.has(request.nextUrl.pathname)
  ) {
    const origin = request.headers.get("origin");
    if (origin) {
      const host = request.headers.get("host");
      let originHost: string | null = null;
      try {
        originHost = new URL(origin).host;
      } catch {
        originHost = null;
      }
      if (!originHost || (host && originHost !== host)) {
        return new NextResponse("Cross-origin request rejected", {
          status: 403,
        });
      }
    }
  }

  // A public page has one address per language and no other. A spelling that
  // names one but is not that address — `/en`, or a French page under its
  // English slug — is sent on to it rather than served, so that a crawler
  // never finds the same words at two URLs. Permanent, and 308 rather than
  // 301 so a Server Action posted from the old address is not turned into a
  // GET on the way.
  const publicRoute = matchPublicPath(request.nextUrl.pathname);
  if (publicRoute && publicRoute.path !== request.nextUrl.pathname) {
    const moved = request.nextUrl.clone();
    moved.pathname = publicRoute.path;
    return NextResponse.redirect(moved, 308);
  }

  const nonce = crypto.randomUUID().replace(/-/g, "");
  const requestId = crypto.randomUUID();

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("x-request-id", requestId);

  // The language of a public page is its address, never the reader's cookie:
  // the same URL has to say the same words to everybody, or the copy a
  // crawler files it under is whichever one it happened to be served. Removed
  // first, on every request, so the header is only ever this file's word —
  // sent by a client it would otherwise choose the language of any screen.
  requestHeaders.delete(LOCALE_HEADER_NAME);
  if (publicRoute) {
    requestHeaders.set(LOCALE_HEADER_NAME, publicRoute.locale);
  }

  // Deliberately `next()` for a page in another language too, and not a
  // rewrite to the English page's file, which is the obvious way to serve
  // one file at two addresses. Next runs this function a second time on the
  // path a rewrite points at — so `/fr`, rewritten to `/`, came back through
  // here as `/`, had the header above set to English, and was rendered in
  // English at a French address. Nothing in a unit test shows it: the first
  // pass's response is exactly right. The other languages have route files
  // of their own instead (`app/fr/`), and this runs once.
  const response = NextResponse.next({ request: { headers: requestHeaders } });

  response.headers.set(
    "Content-Security-Policy",
    buildCsp(
      scriptSources(request.nextUrl.pathname, nonce, isDevelopment),
      isDevelopment,
    ),
  );
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  response.headers.set(
    "Permissions-Policy",
    // camera=(self): the receipt scanner's live document camera. Frames are
    // processed on the device and never uploaded; see src/lib/doc-scan.
    // microphone=(self): saying an entry instead of typing it, in
    // src/components/entries/voice-button.tsx. The recogniser is the
    // browser's own and nothing here keeps or uploads audio. Leaving this
    // empty does not merely withhold a permission prompt — it disables the
    // microphone for the document, so the recogniser is refused before the
    // reader is ever asked, which is how the voice button spent a release
    // listening and hearing nothing.
    "camera=(self), microphone=(self), geolocation=(), interest-cohort=()",
  );
  response.headers.set("X-Request-Id", requestId);
  response.headers.set("Cross-Origin-Opener-Policy", "same-origin");
  // Nothing here is meant to be pulled into another site's page. Receipts are
  // already behind an authorized handler that answers with
  // `Content-Disposition: attachment`, so this is the same rule stated once
  // more at the edge, where it also covers whatever is added next.
  //
  // The share card is the one thing that is. `/join/og/<accent>/<icon>` is
  // the picture in the bubble a join link is pasted into, and being drawn
  // inside somebody else's app is its entire job — a card refused there is a
  // broken image, which is worse than the naked URL it replaced. Opening it
  // costs nothing: the path holds no token and no group id, and the drawing
  // is an icon and a colour. See `src/app/join/og/[color]/[icon]/route.tsx`.
  response.headers.set(
    "Cross-Origin-Resource-Policy",
    isShareCard(request.nextUrl.pathname) ? "cross-origin" : "same-origin",
  );
  // Adobe's crossdomain.xml convention. Long dead in browsers, still read by
  // some PDF and Flash-descended clients, and one line to close.
  response.headers.set("X-Permitted-Cross-Domain-Policies", "none");

  if (!isDevelopment) {
    response.headers.set(
      "Strict-Transport-Security",
      "max-age=63072000; includeSubDomains",
    );
  }

  return response;
}

export const config = {
  matcher: [
    // Everything except static assets and the service worker, which must be
    // served without a nonce-bearing CSP to stay cacheable.
    //
    // `.well-known/` is here for that same reason and one more. The Apple App
    // Site Association document is the same bytes for everybody and is read
    // through Apple's CDN, so a per-request nonce would make it uncacheable;
    // and Apple's fetcher wants a plain 200, so nothing that could ever learn
    // to redirect belongs in front of it.
    "/((?!_next/static|_next/image|favicon.ico|sw.js|manifest.webmanifest|icons/|\\.well-known/).*)",
  ],
};
