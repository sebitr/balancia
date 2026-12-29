/**
 * What `src/proxy.ts` does for a request whatever its address: refuse one that
 * changes something on another site's behalf, and put the hardening headers on
 * the answer.
 *
 * Here rather than in the proxy because a few routes are left out of its
 * matcher and do both for themselves; see `upload-route.ts`.
 */

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * A state-changing request whose `Origin` is not the host it was sent to.
 *
 * A client that sends no `Origin` is not a browser acting for another site, and
 * passes. One that cannot be read, `null` included, does not.
 */
export function isCrossOriginWrite(request: {
  method: string;
  headers: Headers;
}): boolean {
  if (SAFE_METHODS.has(request.method)) return false;

  const origin = request.headers.get("origin");
  if (!origin) return false;

  const host = request.headers.get("host");
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    return true;
  }
  return !originHost || (host !== null && host !== "" && originHost !== host);
}

/** Every hardening header but the Content-Security-Policy, which varies. */
export function setHardeningHeaders(headers: Headers, requestId: string): void {
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set(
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
  headers.set("X-Request-Id", requestId);
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  // Nothing here is meant to be pulled into another site's page. Receipts are
  // already behind an authorized handler that answers with
  // `Content-Disposition: attachment`, so this is the same rule stated once
  // more at the edge, where it also covers whatever is added next. The share
  // card is the one exception, and the proxy makes it.
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  // Adobe's crossdomain.xml convention. Long dead in browsers, still read by
  // some PDF and Flash-descended clients, and one line to close.
  headers.set("X-Permitted-Cross-Domain-Policies", "none");

  if (process.env.NODE_ENV !== "development") {
    headers.set(
      "Strict-Transport-Security",
      "max-age=63072000; includeSubDomains",
    );
  }
}
