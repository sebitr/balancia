import { EventEmitter } from "node:events";
import type { ClientRequest, IncomingMessage } from "node:http";
import type { RequestOptions } from "node:https";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  fetchClientMetadataDocument,
  MetadataFetchError,
} from "./client-metadata-fetch";

/**
 * The one outbound request agent access makes. No test here reaches a
 * network: either the guard refuses before a socket is opened, or the request
 * function is a stand-in that records what it was asked to do and answers
 * with what the test says.
 */

const CLIENT = "https://tools.example/oauth/client.json";

const resolving =
  (...addresses: string[]) =>
  async () =>
    addresses;

async function failure(promise: Promise<unknown>): Promise<MetadataFetchError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof MetadataFetchError) return error;
    throw error;
  }
  throw new Error("expected the fetch to fail");
}

/** A stand-in for `https.request` that answers with `chunks`. */
function answering(
  chunks: readonly string[],
  head: { status?: number; headers?: Record<string, string> } = {},
) {
  const seen: { options?: RequestOptions; destroyed: boolean } = {
    destroyed: false,
  };
  const request = (
    options: RequestOptions,
    callback: (response: IncomingMessage) => void,
  ) => {
    seen.options = options;
    const emitter = new EventEmitter() as EventEmitter & {
      end: () => void;
      destroy: () => void;
    };
    emitter.destroy = () => {
      seen.destroyed = true;
    };
    emitter.end = () => {
      const response = Readable.from(
        chunks.map((chunk) => Buffer.from(chunk)),
      ) as unknown as IncomingMessage;
      Object.assign(response, {
        statusCode: head.status ?? 200,
        headers: head.headers ?? { "content-type": "application/json" },
      });
      callback(response);
    };
    return emitter as unknown as ClientRequest;
  };
  return { request, seen };
}

describe("fetchClientMetadataDocument", () => {
  it("never opens a socket to a name that resolves inside the network", async () => {
    // The real `https.request`: the guard is its lookup, so the refusal comes
    // before any connection is attempted.
    for (const address of [
      "127.0.0.1",
      "10.0.0.5",
      "169.254.169.254",
      "::ffff:7f00:1",
    ]) {
      const error = await failure(
        fetchClientMetadataDocument(CLIENT, {
          resolve: resolving(address),
        }),
      );
      expect(error.kind).toBe("blocked");
    }
  });

  it("refuses an IP literal, which would skip the lookup", async () => {
    for (const address of [
      "https://127.0.0.1/client.json",
      "https://[::1]/client.json",
      "https://93.184.216.34/client.json",
    ]) {
      const { request, seen } = answering(["{}"]);
      const error = await failure(
        fetchClientMetadataDocument(address, { request }),
      );
      expect(error.kind).toBe("blocked");
      expect(seen.options).toBeUndefined();
    }
  });

  it("refuses anything but https", async () => {
    const error = await failure(
      fetchClientMetadataDocument("http://tools.example/client.json"),
    );
    expect(error.kind).toBe("blocked");
  });

  it("connects through the guard, to the address it checked, with nothing of ours attached", async () => {
    const { request, seen } = answering(['{"client_id":"x"}'], {
      headers: {
        "content-type": "application/json",
        "cache-control": "max-age=600",
      },
    });
    // A rebinding name: public to the first question, loopback to the next.
    let asked = 0;
    const rebinding = async () => [
      asked++ === 0 ? "93.184.216.34" : "127.0.0.1",
    ];

    const fetched = await fetchClientMetadataDocument(CLIENT, {
      request,
      resolve: rebinding,
    });
    expect(fetched).toEqual({
      status: 200,
      contentType: "application/json",
      contentEncoding: null,
      cacheControl: "max-age=600",
      body: '{"client_id":"x"}',
    });

    const options = seen.options!;
    expect(options).toMatchObject({
      protocol: "https:",
      hostname: "tools.example",
      port: 443,
      path: "/oauth/client.json",
      method: "GET",
      agent: false,
      headers: { Accept: "application/json", "Accept-Encoding": "identity" },
    });
    expect(options.headers).not.toHaveProperty("Cookie");
    expect(options.headers).not.toHaveProperty("Authorization");
    expect(options.signal).toBeInstanceOf(AbortSignal);

    // The socket asks this lookup where to connect; each answer it can get is
    // one the guard judged, so the rebound answer is refused, not connected to.
    const lookup = options.lookup!;
    const ask = () =>
      new Promise((resolve, reject) =>
        lookup("tools.example", { all: true }, (error, address) =>
          error ? reject(error) : resolve(address),
        ),
      );
    await expect(ask()).resolves.toEqual([
      { address: "93.184.216.34", family: 4 },
    ]);
    await expect(ask()).rejects.toMatchObject({ reason: "private" });
  });

  it("stops reading at the cap, counted as the body arrives", async () => {
    const { request, seen } = answering(["x".repeat(3000), "x".repeat(3000)]);
    const error = await failure(
      fetchClientMetadataDocument(CLIENT, { request, maxBytes: 5120 }),
    );
    expect(error.kind).toBe("tooLarge");
    expect(seen.destroyed).toBe(true);
  });

  it("hands a redirect back as an answer rather than following it", async () => {
    const { request } = answering([""], {
      status: 302,
      headers: { location: "https://169.254.169.254/" },
    });
    const fetched = await fetchClientMetadataDocument(CLIENT, { request });
    expect(fetched.status).toBe(302);
  });
});
