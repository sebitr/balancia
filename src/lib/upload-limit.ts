/**
 * The largest file Balancia can receive, what is held of any other request, and
 * reading a body without trusting the request to say how large it is.
 *
 * `src/proxy.ts` runs in front of nearly every route, and because it does, Next
 * keeps a copy of each request body so the proxy and the handler can both read
 * it. That copy is made before anything is known about who is asking, for any
 * address, so it is kept small: `PROXY_BODY_LIMIT_BYTES`. It also stops
 * *silently*. The handler gets the first part, the stream ends as though that
 * were all of it, and a parser fails on the cut with an error nobody can act
 * on.
 *
 * So a route that takes more than that is left out of the proxy's matcher and
 * wrapped in `uploadRoute` instead, and reads its body here, once it knows the
 * sender may send one.
 *
 * No imports, on purpose: `next.config.ts` loads this file before anything
 * else in the application exists.
 */

/**
 * The most `UPLOAD_MAX_BYTES` may be set to: 25 MiB.
 *
 * A phone photo is a few megabytes before the browser re-encodes it and one or
 * two after; a scanned multi-page PDF can reach the teens. Twenty-five clears
 * both with room over. It is not higher because an upload is held in memory
 * several times over on its way to storage — the chunks as they arrive, the
 * parsed form, the buffer the type is sniffed from — and a small container
 * notices a few of those arriving at once.
 */
export const UPLOAD_CEILING_BYTES = 25 * 1024 * 1024;

/**
 * Room for the multipart envelope around the file: the boundaries, the
 * `Content-Disposition` line with its filename, the part's own
 * `Content-Type`, and any small field sent alongside, like the receipt
 * reader's currency.
 */
export const MULTIPART_ENVELOPE_BYTES = 4096;

/**
 * What the proxy is allowed to buffer of any one request: 2 MiB.
 *
 * Anybody can make the server hold this much by sending it, so it is as low as
 * the routes behind the proxy allow. The largest things they take are a
 * megabyte: a Server Action, an import among them, and a profile photo.
 *
 * The other megabyte is what makes a truncated body detectable. Node hands the
 * body over in chunks, and the proxy drops the whole chunk that crosses its
 * limit, so a cut-off body arrives short of the limit by up to a chunk. Even
 * the shortest is still longer than any of those routes accepts, and is
 * refused as too large instead of parsed as half a file.
 */
export const PROXY_BODY_LIMIT_BYTES = 2 * 1024 * 1024;

/**
 * Reads a `multipart/form-data` upload whose file may be at most
 * `maxFileBytes`, or answers `null` when the request is larger than that.
 *
 * `Content-Length` is checked first, because refusing a declared size costs
 * nothing. It is not trusted, though: a chunked request declares no length at
 * all, and those used to sail past the check and into a parser that buffered
 * whatever arrived. So the body is counted as it is read, and reading stops
 * the moment it passes the limit — the same `null`, and the same 413 from the
 * route, whichever way the size was learned.
 */
export async function readUploadForm(
  request: Request,
  maxFileBytes: number,
): Promise<FormData | null> {
  const limit = maxFileBytes + MULTIPART_ENVELOPE_BYTES;

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > limit) return null;

  const chunks: Uint8Array[] = [];
  if (request.body) {
    const reader = request.body.getReader();
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  }

  // Parsed from the bytes already counted rather than from the request, whose
  // body has been read. The Content-Type carries the multipart boundary.
  return new Response(new Blob(chunks as BlobPart[]), {
    headers: { "content-type": request.headers.get("content-type") ?? "" },
  }).formData();
}

/**
 * Reads a request body as text, or answers `null` when it is longer than
 * `maxBytes` — for a route that takes a large JSON document rather than a
 * multipart file, and has to know it got all of it.
 *
 * The same two checks as `readUploadForm`, for the same reasons: a declared
 * `Content-Length` refused for free, and the body counted as it arrives so a
 * chunked request cannot slip past.
 */
export async function readBodyText(
  request: Request,
  maxBytes: number,
): Promise<string | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) return null;

  const chunks: Uint8Array[] = [];
  if (request.body) {
    const reader = request.body.getReader();
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  }
  return new TextDecoder().decode(
    new Uint8Array(await new Blob(chunks as BlobPart[]).arrayBuffer()),
  );
}
