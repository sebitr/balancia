import "server-only";
import { request as httpsRequest, type RequestOptions } from "node:https";
import type { ClientRequest, IncomingMessage } from "node:http";
import {
  AddressRefusedError,
  guardedLookup,
  type Resolver,
} from "@/lib/security/outbound-guard";
import type { FetchedDocument } from "./client-metadata";
import {
  CLIENT_METADATA_MAX_BYTES,
  CLIENT_METADATA_TIMEOUT_MS,
} from "./constants";

/**
 * The one request agent access makes to an address a stranger chose: a GET of
 * a client metadata document.
 *
 * Everything that makes it safe is in how the request is opened, not in what
 * is done with the answer:
 *
 *  - **Only addresses on the public internet.** The socket's own `lookup` is
 *    `guardedLookup`, which resolves the name, refuses the whole answer if any
 *    address in it is private, loopback, link-local, CGNAT, multicast,
 *    unspecified, an IPv4 one of those dressed as IPv6, or a cloud's metadata
 *    service — and hands the socket exactly the addresses it judged. There is
 *    no second lookup for a rebinding name to answer differently.
 *  - **IP literals never get here.** Node does not call `lookup` for one, so
 *    `checkClientIdUrl` refuses them before a request is built; this file
 *    refuses them again rather than trust that.
 *  - **No redirects.** `https.request` follows none; a 3xx is an answer, and
 *    `readDocumentResponse` refuses it.
 *  - **Five seconds, five kilobytes.** One deadline covers connecting, TLS and
 *    the whole body. The body is counted as it arrives and the socket is
 *    destroyed the moment it passes the cap, so a server that streams forever
 *    costs this one five kilobytes and five seconds.
 *  - **Nothing of ours goes out.** No cookie, no credential, no `Referer`, an
 *    `Accept` for JSON and `Accept-Encoding: identity`, so there is no
 *    decompression to bomb. An environment proxy is not used: `https.request`
 *    reads none.
 *
 * Tests replace this whole function (see `ClientMetadataFetcher`); the guard
 * underneath has its own tests in `outbound-guard.test.ts`.
 */

export type ClientMetadataFetcher = (url: string) => Promise<FetchedDocument>;

/** A failure to get any answer at all: refused, unreachable, too slow, too big. */
export class MetadataFetchError extends Error {
  /** `blocked` is the guard; everything else is the network's. */
  readonly kind: "blocked" | "transient" | "tooLarge";
  constructor(kind: "blocked" | "transient" | "tooLarge", message: string) {
    super(message);
    this.name = "MetadataFetchError";
    this.kind = kind;
  }
}

export interface FetchOptions {
  readonly resolve?: Resolver;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  /** The `https.request` to use. Replaceable so the wiring can be tested. */
  readonly request?: (
    options: RequestOptions,
    callback: (response: IncomingMessage) => void,
  ) => ClientRequest;
}

function header(response: IncomingMessage, name: string): string | null {
  const value = response.headers[name];
  if (value === undefined) return null;
  return Array.isArray(value) ? value.join(", ") : value;
}

export function fetchClientMetadataDocument(
  address: string,
  options: FetchOptions = {},
): Promise<FetchedDocument> {
  const url = new URL(address);
  if (url.protocol !== "https:") {
    return Promise.reject(
      new MetadataFetchError("blocked", "Only https is fetched."),
    );
  }
  if (/^\[|^\d+\.\d+\.\d+\.\d+$/.test(url.hostname)) {
    return Promise.reject(
      new MetadataFetchError("blocked", "An IP address is not fetched."),
    );
  }

  const maxBytes = options.maxBytes ?? CLIENT_METADATA_MAX_BYTES;
  const send = options.request ?? httpsRequest;

  return new Promise<FetchedDocument>((resolve, reject) => {
    let settled = false;
    const fail = (error: MetadataFetchError) => {
      if (settled) return;
      settled = true;
      reject(error);
    };

    const request = send(
      {
        protocol: "https:",
        hostname: url.hostname,
        port: 443,
        path: url.pathname,
        method: "GET",
        headers: {
          Accept: "application/json",
          "Accept-Encoding": "identity",
          "User-Agent": "Balancia (OAuth client metadata)",
        },
        lookup: guardedLookup({
          allowPrivate: false,
          ...(options.resolve ? { resolve: options.resolve } : {}),
        }),
        // Not a pooled socket: an agent could hand this request a connection
        // that some other code opened to wherever it liked.
        agent: false,
        signal: AbortSignal.timeout(
          options.timeoutMs ?? CLIENT_METADATA_TIMEOUT_MS,
        ),
      },
      (response) => {
        const chunks: Buffer[] = [];
        let received = 0;
        response.on("data", (chunk: Buffer) => {
          received += chunk.length;
          if (received > maxBytes) {
            request.destroy();
            fail(
              new MetadataFetchError(
                "tooLarge",
                `The document is larger than ${maxBytes} bytes.`,
              ),
            );
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () => {
          if (settled) return;
          settled = true;
          resolve({
            status: response.statusCode ?? 0,
            contentType: header(response, "content-type"),
            contentEncoding: header(response, "content-encoding"),
            cacheControl: header(response, "cache-control"),
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
        response.on("error", () =>
          fail(
            new MetadataFetchError("transient", "The document was cut short."),
          ),
        );
      },
    );

    request.on("error", (error: Error) => {
      if (error instanceof AddressRefusedError) {
        fail(
          new MetadataFetchError(
            error.reason === "unresolvable" ? "transient" : "blocked",
            error.reason === "unresolvable"
              ? "The document's host does not resolve."
              : "The document's host is not on the public internet.",
          ),
        );
        return;
      }
      fail(
        new MetadataFetchError(
          "transient",
          error.name === "AbortError" || error.name === "TimeoutError"
            ? "The document took too long to arrive."
            : "The document's server could not be reached.",
        ),
      );
    });
    request.end();
  });
}
