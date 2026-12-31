import { isCrossOriginWrite, setHardeningHeaders } from "./edge";

/**
 * Wraps a route that takes a file, and that `src/proxy.ts` leaves alone.
 *
 * Next copies the body of every request the proxy covers into memory before
 * the route runs, so a route behind it can refuse a stranger only after
 * holding everything they sent. The routes that take a large body are
 * therefore left out of the proxy's matcher: they check who is asking first,
 * and read the body, counted as it arrives, only then. This does for them the
 * two things the proxy would have done — the cross-origin refusal and the
 * headers.
 *
 * A route that calls this has to be in the matcher's exclusions, and the other
 * way round; `src/proxy-uploads.test.ts` fails when the two disagree.
 */
export async function uploadRoute(
  request: Request,
  handler: () => Promise<Response>,
): Promise<Response> {
  const response = isCrossOriginWrite(request)
    ? new Response("Cross-origin request rejected", { status: 403 })
    : await handler();

  setHardeningHeaders(response.headers, crypto.randomUUID());
  // These answer in JSON, which has nothing to load.
  response.headers.set(
    "Content-Security-Policy",
    "default-src 'none'; frame-ancestors 'none'",
  );
  return response;
}
