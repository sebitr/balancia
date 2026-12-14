import { describe, expect, it } from "vitest";
import {
  cacheLifetimeSeconds,
  checkClientIdUrl,
  ClientMetadataCache,
  isClientMetadataUrl,
  parseClientMetadata,
  readDocumentResponse,
  type ClientMetadata,
  type FetchedDocument,
} from "./client-metadata";
import {
  CLIENT_METADATA_CACHE_CEILING_SECONDS,
  CLIENT_METADATA_CACHE_DEFAULT_SECONDS,
  CLIENT_METADATA_CACHE_FLOOR_SECONDS,
  CLIENT_METADATA_STALE_SECONDS,
} from "./constants";

/**
 * The rules for a `client_id` that is an address: which addresses may be
 * fetched, which documents may be believed, and how long for. Pure, so no
 * network and no database; the fetch itself is in
 * `client-metadata-fetch.test.ts` and the flow in the integration tests.
 */

const ORIGIN = "https://balancia.example";
const CLAUDE = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";

describe("which client_id is a metadata document", () => {
  it("is one written as an https address, and nothing else", () => {
    expect(isClientMetadataUrl(CLAUDE)).toBe(true);
    expect(isClientMetadataUrl("4c1f6c4e-9f0e-4a43-9d6c-1d0d1b9a2f10")).toBe(
      false,
    );
    expect(isClientMetadataUrl("http://claude.ai/x")).toBe(false);
  });
});

describe("checkClientIdUrl", () => {
  it("accepts an https address with a path on a public name", () => {
    expect(checkClientIdUrl(CLAUDE, ORIGIN)).toMatchObject({ ok: true });
    expect(
      checkClientIdUrl("https://chatgpt.com/connector/oauth/abc.json", ORIGIN),
    ).toMatchObject({ ok: true });
  });

  it.each([
    ["plain http", "http://claude.ai/oauth/client"],
    ["no path", "https://claude.ai/"],
    ["no path at all", "https://claude.ai"],
    ["a fragment", "https://claude.ai/client#x"],
    ["an empty fragment", "https://claude.ai/client#"],
    ["a query", "https://claude.ai/client?v=1"],
    ["an empty query", "https://claude.ai/client?"],
    ["credentials", "https://user:pass@claude.ai/client"],
    ["a user name", "https://user@claude.ai/client"],
    ["a port", "https://claude.ai:8443/client"],
    ["the default port written out", "https://claude.ai:443/client"],
    ["an upper-case host", "https://Claude.ai/client"],
    ["a dot segment", "https://claude.ai/a/../client"],
    ["a single-dot segment", "https://claude.ai/./client"],
    ["an encoded dot segment", "https://claude.ai/a/%2e%2e/client"],
    ["a trailing dot on the host", "https://claude.ai./client"],
    ["a space", "https://claude.ai/my client"],
    ["a tab", "https://claude.ai/\tclient"],
    ["a backslash", "https://claude.ai\\client"],
    ["a different scheme", "ftp://claude.ai/client"],
    ["no scheme", "claude.ai/client"],
  ])("refuses %s", (_, value) => {
    expect(checkClientIdUrl(value, ORIGIN)).toMatchObject({ ok: false });
  });

  it.each([
    ["dotted IPv4", "https://127.0.0.1/client"],
    ["decimal IPv4", "https://2130706433/client"],
    ["octal IPv4", "https://0177.0.0.1/client"],
    ["hex IPv4", "https://0x7f.0.0.1/client"],
    ["shortened IPv4", "https://127.1/client"],
    ["a public IPv4", "https://93.184.216.34/client"],
    ["IPv6 loopback", "https://[::1]/client"],
    ["IPv4-mapped IPv6", "https://[::ffff:127.0.0.1]/client"],
    ["IPv4-mapped IPv6, as URL writes it", "https://[::ffff:7f00:1]/client"],
    ["the metadata service", "https://169.254.169.254/latest/meta-data"],
  ])("refuses an IP address, however it is spelled: %s", (_, value) => {
    expect(checkClientIdUrl(value, ORIGIN)).toMatchObject({ ok: false });
  });

  it.each([
    "https://localhost/client",
    "https://app.localhost/client",
    "https://printer.local/client",
    "https://intranet/client",
    "https://router.home.arpa/client",
  ])("refuses a name that is inside a network: %s", (value) => {
    expect(checkClientIdUrl(value, ORIGIN)).toMatchObject({ ok: false });
  });

  it("refuses this server's own address", () => {
    expect(
      checkClientIdUrl("https://balancia.example/client.json", ORIGIN),
    ).toMatchObject({ ok: false });
  });

  it("refuses an address too long to be anybody's client", () => {
    expect(
      checkClientIdUrl(`https://claude.ai/${"a".repeat(600)}`, ORIGIN),
    ).toMatchObject({ ok: false });
  });

  it("refuses what is not a string", () => {
    expect(checkClientIdUrl(undefined, ORIGIN)).toMatchObject({ ok: false });
    expect(checkClientIdUrl("", ORIGIN)).toMatchObject({ ok: false });
  });
});

function document(overrides: Record<string, unknown> = {}) {
  return {
    client_id: CLAUDE,
    client_name: "Claude",
    redirect_uris: [REDIRECT],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    ...overrides,
  };
}

describe("parseClientMetadata", () => {
  it("reads a valid document, and the host it was served from", () => {
    expect(parseClientMetadata(document(), CLAUDE)).toEqual({
      ok: true,
      metadata: {
        clientId: CLAUDE,
        name: "Claude",
        redirectUris: [REDIRECT],
        host: "claude.ai",
      },
    });
  });

  it("needs only the three fields the specification requires", () => {
    expect(
      parseClientMetadata(
        { client_id: CLAUDE, client_name: "Claude", redirect_uris: [REDIRECT] },
        CLAUDE,
      ),
    ).toMatchObject({ ok: true });
  });

  it("refuses a document whose client_id is not exactly its address", () => {
    for (const clientId of [
      "https://evil.example/client",
      `${CLAUDE}/`,
      CLAUDE.toUpperCase(),
      undefined,
    ]) {
      expect(
        parseClientMetadata(document({ client_id: clientId }), CLAUDE),
      ).toMatchObject({ ok: false });
    }
  });

  it("needs a name, and cleans it as a registered one is cleaned", () => {
    expect(
      parseClientMetadata(document({ client_name: undefined }), CLAUDE),
    ).toMatchObject({ ok: false });
    expect(
      parseClientMetadata(document({ client_name: "‮  " }), CLAUDE),
    ).toMatchObject({ ok: false });
    const parsed = parseClientMetadata(
      document({ client_name: "Claude‮\n  (beta)" }),
      CLAUDE,
    );
    expect(parsed.ok && parsed.metadata.name).toBe("Claude (beta)");
  });

  it("holds every redirect address to the registration rules", () => {
    for (const uris of [
      [],
      "https://claude.ai/cb",
      ["javascript:alert(1)"],
      ["http://evil.example/cb"],
      ["https://claude.ai/cb#frag"],
      [REDIRECT, "data:text/html,hi"],
      Array.from({ length: 6 }, (_, i) => `https://claude.ai/cb${i}`),
    ]) {
      expect(
        parseClientMetadata(document({ redirect_uris: uris }), CLAUDE),
      ).toMatchObject({ ok: false });
    }
    const local = parseClientMetadata(
      document({
        redirect_uris: ["http://127.0.0.1:3000/cb", REDIRECT, REDIRECT],
      }),
      CLAUDE,
    );
    expect(local.ok && local.metadata.redirectUris).toEqual([
      "http://127.0.0.1:3000/cb",
      REDIRECT,
    ]);
  });

  it("refuses a client that wants to authenticate with a secret or a key, and says why", () => {
    for (const method of [
      "client_secret_basic",
      "client_secret_post",
      "client_secret_jwt",
      "private_key_jwt",
      "tls_client_auth",
      null,
    ]) {
      const parsed = parseClientMetadata(
        document({ token_endpoint_auth_method: method }),
        CLAUDE,
      );
      expect(parsed).toMatchObject({ ok: false });
      expect(!parsed.ok && parsed.reason).toMatch(/public clients only/);
    }
    expect(
      parseClientMetadata(document({ client_secret: "shh" }), CLAUDE),
    ).toMatchObject({ ok: false });
    expect(
      parseClientMetadata(document({ client_secret_expires_at: 0 }), CLAUDE),
    ).toMatchObject({ ok: false });
  });

  it("takes an absent token_endpoint_auth_method as none, not as RFC 7591's default", () => {
    expect(
      parseClientMetadata(
        document({ token_endpoint_auth_method: undefined }),
        CLAUDE,
      ),
    ).toMatchObject({ ok: true });
  });

  it("needs the authorization code flow among the grant and response types it names", () => {
    expect(
      parseClientMetadata(
        document({ grant_types: ["client_credentials"] }),
        CLAUDE,
      ),
    ).toMatchObject({ ok: false });
    expect(
      parseClientMetadata(document({ grant_types: ["refresh_token"] }), CLAUDE),
    ).toMatchObject({ ok: false });
    expect(
      parseClientMetadata(
        document({ grant_types: "authorization_code" }),
        CLAUDE,
      ),
    ).toMatchObject({ ok: false });
    expect(
      parseClientMetadata(document({ response_types: ["token"] }), CLAUDE),
    ).toMatchObject({ ok: false });
    expect(
      parseClientMetadata(
        document({
          grant_types: ["authorization_code"],
          response_types: undefined,
        }),
        CLAUDE,
      ),
    ).toMatchObject({ ok: true });
  });

  it("refuses anything that is not a JSON object", () => {
    for (const raw of [null, [], "Claude", 42]) {
      expect(parseClientMetadata(raw, CLAUDE)).toMatchObject({ ok: false });
    }
  });
});

function response(overrides: Partial<FetchedDocument> = {}): FetchedDocument {
  return {
    status: 200,
    contentType: "application/json; charset=utf-8",
    contentEncoding: null,
    cacheControl: "max-age=3600",
    body: JSON.stringify(document()),
    ...overrides,
  };
}

describe("readDocumentResponse", () => {
  it("believes a 200 of JSON that is a valid document, for as long as it says", () => {
    expect(readDocumentResponse(response(), CLAUDE)).toMatchObject({
      ok: true,
      metadata: { clientId: CLAUDE, host: "claude.ai" },
      lifetimeSeconds: 3600,
    });
    expect(
      readDocumentResponse(
        response({ contentType: "application/oauth-client+json" }),
        CLAUDE,
      ),
    ).toMatchObject({ ok: true });
  });

  it("does not follow a redirect, and does not believe one", () => {
    for (const status of [301, 302, 303, 307, 308]) {
      expect(readDocumentResponse(response({ status }), CLAUDE)).toMatchObject({
        ok: false,
        kind: "invalid",
      });
    }
  });

  it("takes a missing document as gone, and a failing server as transient", () => {
    expect(
      readDocumentResponse(response({ status: 404 }), CLAUDE),
    ).toMatchObject({ ok: false, kind: "invalid" });
    for (const status of [408, 429, 500, 503]) {
      expect(readDocumentResponse(response({ status }), CLAUDE)).toMatchObject({
        ok: false,
        kind: "transient",
      });
    }
  });

  it("wants JSON, uncompressed", () => {
    for (const contentType of [
      "text/html",
      "text/plain",
      null,
      "application/jsonp",
    ]) {
      expect(
        readDocumentResponse(response({ contentType }), CLAUDE),
      ).toMatchObject({ ok: false, kind: "invalid" });
    }
    expect(
      readDocumentResponse(response({ contentEncoding: "gzip" }), CLAUDE),
    ).toMatchObject({ ok: false, kind: "invalid" });
    expect(
      readDocumentResponse(response({ body: "{not json" }), CLAUDE),
    ).toMatchObject({ ok: false, kind: "invalid" });
  });
});

describe("cacheLifetimeSeconds", () => {
  it("honours max-age between the floor and the ceiling", () => {
    expect(cacheLifetimeSeconds("max-age=900")).toBe(900);
    expect(cacheLifetimeSeconds("public, max-age=1200, must-revalidate")).toBe(
      1200,
    );
    expect(cacheLifetimeSeconds("max-age=5")).toBe(
      CLIENT_METADATA_CACHE_FLOOR_SECONDS,
    );
    expect(cacheLifetimeSeconds("max-age=31536000")).toBe(
      CLIENT_METADATA_CACHE_CEILING_SECONDS,
    );
  });

  it("gives a document that asks not to be kept the floor, not nothing", () => {
    expect(cacheLifetimeSeconds("no-store")).toBe(
      CLIENT_METADATA_CACHE_FLOOR_SECONDS,
    );
    expect(cacheLifetimeSeconds("no-cache, max-age=3600")).toBe(
      CLIENT_METADATA_CACHE_FLOOR_SECONDS,
    );
  });

  it("gives a document that says nothing the default", () => {
    expect(cacheLifetimeSeconds(null)).toBe(
      CLIENT_METADATA_CACHE_DEFAULT_SECONDS,
    );
    expect(cacheLifetimeSeconds("max-age=soon")).toBe(
      CLIENT_METADATA_CACHE_DEFAULT_SECONDS,
    );
  });
});

describe("ClientMetadataCache", () => {
  const at = (seconds: number) =>
    new Date(Date.UTC(2026, 11, 1) + seconds * 1000);
  const metadata = (clientId: string, name = "Claude"): ClientMetadata => ({
    clientId,
    name,
    redirectUris: [REDIRECT],
    host: new URL(clientId).host,
  });

  it("is fresh for its lifetime, stale after, and forgotten once stale for long enough", () => {
    const cache = new ClientMetadataCache();
    cache.set(metadata(CLAUDE), 600, at(0));

    expect(cache.get(CLAUDE, at(599))).toMatchObject({ fresh: true });
    expect(cache.get(CLAUDE, at(600))).toMatchObject({ fresh: false });
    expect(
      cache.get(CLAUDE, at(600 + CLIENT_METADATA_STALE_SECONDS - 1)),
    ).toMatchObject({ fresh: false });
    expect(
      cache.get(CLAUDE, at(600 + CLIENT_METADATA_STALE_SECONDS)),
    ).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it("takes a changed document as soon as it is stored again", () => {
    const cache = new ClientMetadataCache();
    cache.set(metadata(CLAUDE, "Claude"), 600, at(0));
    cache.set(metadata(CLAUDE, "Claude (new)"), 600, at(700));
    expect(cache.get(CLAUDE, at(701))?.metadata.name).toBe("Claude (new)");
  });

  it("holds a bounded number, dropping the least recently used", () => {
    const cache = new ClientMetadataCache(2);
    const a = "https://a.example/client";
    const b = "https://b.example/client";
    const c = "https://c.example/client";
    cache.set(metadata(a), 600, at(0));
    cache.set(metadata(b), 600, at(0));
    // Reading `a` makes `b` the least recently used.
    cache.get(a, at(1));
    cache.set(metadata(c), 600, at(2));

    expect(cache.size).toBe(2);
    expect(cache.get(a, at(3))).toBeDefined();
    expect(cache.get(b, at(3))).toBeUndefined();
    expect(cache.get(c, at(3))).toBeDefined();
  });

  it("forgets one on request", () => {
    const cache = new ClientMetadataCache();
    cache.set(metadata(CLAUDE), 600, at(0));
    cache.delete(CLAUDE);
    expect(cache.get(CLAUDE, at(1))).toBeUndefined();
  });
});
