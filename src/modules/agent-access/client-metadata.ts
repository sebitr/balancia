import { isIP } from "node:net";
import { isInternalHost } from "@/lib/security/internal-hosts";
import { sanitizeClientName } from "./client-name";
import {
  CLIENT_ID_URL_MAX_LENGTH,
  CLIENT_METADATA_CACHE_CEILING_SECONDS,
  CLIENT_METADATA_CACHE_DEFAULT_SECONDS,
  CLIENT_METADATA_CACHE_ENTRIES,
  CLIENT_METADATA_CACHE_FLOOR_SECONDS,
  CLIENT_METADATA_STALE_SECONDS,
  REDIRECT_URIS_MAX,
  UNNAMED_CLIENT,
} from "./constants";
import { checkRedirectUri } from "./redirect-uri";

/**
 * Client ID Metadata Documents (draft-ietf-oauth-client-id-metadata-document,
 * which MCP 2026-07-28 prefers to registration): an application's `client_id`
 * is an HTTPS address, and what it would have registered — its name, where an
 * answer may be sent — is the JSON document served there.
 *
 * What that buys over registration is one fact a stranger cannot fake: the
 * document is served from its host, so whoever wrote it controls that host.
 * `https://claude.ai/…` was written by whoever runs claude.ai. The name inside
 * is still the application's own claim, exactly as a registered one is; the
 * host is the part Balancia has checked, and the consent screen says which is
 * which.
 *
 * The price is an outbound request to an address a stranger chose, which is
 * why the address is held to more than the draft asks and fetched through
 * `outbound-guard.ts` (see `client-metadata-fetch.ts`). Everything in this file
 * is pure — the address rules, the document rules, the cache — so it is
 * tested without a network or a database.
 */

/** Whether a `client_id` is meant as a metadata document rather than a registration. */
export function isClientMetadataUrl(clientId: string): boolean {
  return clientId.startsWith("https://");
}

export type ClientIdUrlCheck =
  | { readonly ok: true; readonly url: URL }
  | { readonly ok: false; readonly reason: string };

/**
 * Whether an address may be fetched as a client's metadata document.
 *
 * The draft's rules — `https`, a path that is not `/`, no dot segments, no
 * fragment, no credentials — and four of Balancia's own, each of which shrinks
 * what a stranger can make this server ask for:
 *
 *  - **Written in canonical form.** The draft compares a `client_id` as a
 *    plain string and forbids normalising it, so an address the URL parser
 *    would rewrite — an upper-case host, a `:443`, a `%2e%2e`, `127.1` for
 *    `127.0.0.1` — is refused rather than fetched under one spelling and
 *    stored under another. Every IPv4 spelling trick (`2130706433`,
 *    `0x7f.1`, `0177.0.0.1`) is a rewrite, and so is refused here before any
 *    resolver can read it.
 *  - **A name, not an address.** No IP literal: an application that publishes
 *    a document has a domain to publish it on, and a literal is the shortest
 *    way to aim at one machine.
 *  - **The default port.** A document is a web page; allowing any port would
 *    let a link make this server knock on every port of a public host.
 *  - **No query.** The draft discourages one; refusing it means one host
 *    cannot mint endless distinct `client_id`s that each miss the cache.
 *
 * Also refused: a name `internal-hosts.ts` already knows is inside a network
 * (`localhost`, a single label, `.local`), and this server's own origin,
 * which the draft says not to accept as a client.
 */
export function checkClientIdUrl(
  value: unknown,
  appOrigin: string,
): ClientIdUrlCheck {
  const refuse = (reason: string) => ({ ok: false, reason }) as const;

  if (typeof value !== "string" || value.length === 0) {
    return refuse("A client_id must be a string.");
  }
  if (value.length > CLIENT_ID_URL_MAX_LENGTH) {
    return refuse("That client_id address is too long.");
  }
  if (/[\s\p{Cc}\\]/u.test(value)) {
    return refuse("That client_id address has invalid characters.");
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return refuse("That client_id is not a valid address.");
  }
  if (url.protocol !== "https:") {
    return refuse("A client_id address must use https.");
  }
  if (url.username !== "" || url.password !== "") {
    return refuse("A client_id address cannot carry credentials.");
  }
  if (url.hash !== "" || value.includes("#")) {
    return refuse("A client_id address cannot have a fragment.");
  }
  if (url.search !== "" || value.includes("?")) {
    return refuse("A client_id address cannot have a query.");
  }
  if (url.href !== value) {
    return refuse(
      "A client_id address must be written in its canonical form: lower-case host, no default port, no dot segments.",
    );
  }
  if (url.pathname === "/" || url.pathname === "") {
    return refuse("A client_id address needs a path.");
  }
  if (url.port !== "") {
    return refuse("A client_id address must use the default https port.");
  }
  // `claude.ai.` is claude.ai to a resolver and a different string to the
  // screen, the cache and the impersonation check.
  if (url.hostname.endsWith(".")) {
    return refuse("A client_id address cannot end its host with a dot.");
  }
  if (isIP(url.hostname.replace(/^\[|\]$/g, "")) !== 0) {
    return refuse("A client_id address must name a host, not an IP address.");
  }
  if (isInternalHost(url.hostname)) {
    return refuse("A client_id address must be on the public internet.");
  }
  if (url.origin === new URL(appOrigin).origin) {
    return refuse("A client_id address cannot be on this server.");
  }
  return { ok: true, url };
}

/** What a valid document says, as Balancia will use it. */
export interface ClientMetadata {
  /** The document's address, which is its `client_id`. */
  readonly clientId: string;
  /** Sanitised as a registered name is. Still the application's own claim. */
  readonly name: string;
  readonly redirectUris: readonly string[];
  /** The host the document was served from: the one thing Balancia checked. */
  readonly host: string;
}

export type ClientMetadataParse =
  | { readonly ok: true; readonly metadata: ClientMetadata }
  | { readonly ok: false; readonly reason: string };

/** Token endpoint methods that mean a shared secret this server would have to keep. */
const NO_SECRETS = "Balancia accepts public clients only";

/**
 * Whether a parsed JSON value is a usable document for `clientId`.
 *
 * Held to the rules a registration is held to, and to the draft's: the
 * `client_id` inside must be the address exactly; a name is required; the
 * redirect addresses pass `redirect-uri.ts` one by one; there is no secret,
 * and the token endpoint method is `none` or absent (the draft's default here
 * is `none`, not RFC 7591's `client_secret_basic`). Balancia has no
 * `private_key_jwt` either, so a document that asks for it is refused with
 * that said, rather than accepted and then failed at the token endpoint.
 *
 * `grant_types` and `response_types` may be left out; when present they have
 * to include the authorization code flow, because that is the only one there
 * is. Anything else in them — `refresh_token`, say — is fine.
 */
export function parseClientMetadata(
  raw: unknown,
  clientId: string,
): ClientMetadataParse {
  const refuse = (reason: string) => ({ ok: false, reason }) as const;

  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return refuse("The client metadata document must be a JSON object.");
  }
  const document = raw as Record<string, unknown>;

  if (document.client_id !== clientId) {
    return refuse(
      "The document's client_id does not match the address it was fetched from.",
    );
  }

  if (typeof document.client_name !== "string") {
    return refuse("The document must have a client_name.");
  }
  const name = sanitizeClientName(document.client_name);
  if (name === UNNAMED_CLIENT) {
    return refuse("The document's client_name is empty.");
  }

  if ("client_secret" in document || "client_secret_expires_at" in document) {
    return refuse(
      `${NO_SECRETS}: a client metadata document must not carry a client_secret.`,
    );
  }
  const method = document.token_endpoint_auth_method;
  if (method !== undefined && method !== "none") {
    return refuse(
      `${NO_SECRETS}: token_endpoint_auth_method must be "none" or absent, not ${JSON.stringify(method).slice(0, 40)}.`,
    );
  }

  const listIncludes = (field: string, required: string): boolean | null => {
    const value = document[field];
    if (value === undefined) return true;
    if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) {
      return null;
    }
    return value.includes(required);
  };
  const grants = listIncludes("grant_types", "authorization_code");
  if (grants === null) return refuse("grant_types must be a list of strings.");
  if (!grants) {
    return refuse("grant_types must include authorization_code.");
  }
  const responses = listIncludes("response_types", "code");
  if (responses === null) {
    return refuse("response_types must be a list of strings.");
  }
  if (!responses) return refuse("response_types must include code.");

  const uris = document.redirect_uris;
  if (
    !Array.isArray(uris) ||
    uris.length === 0 ||
    uris.length > REDIRECT_URIS_MAX
  ) {
    return refuse(
      `redirect_uris must list between 1 and ${REDIRECT_URIS_MAX} addresses.`,
    );
  }
  const redirectUris: string[] = [];
  for (const candidate of uris) {
    const check = checkRedirectUri(candidate);
    if (!check.ok) return refuse(check.reason);
    redirectUris.push(candidate as string);
  }

  return {
    ok: true,
    metadata: {
      clientId,
      name,
      redirectUris: [...new Set(redirectUris)],
      host: new URL(clientId).host,
    },
  };
}

/** A response as the fetcher hands it over: already capped, never followed. */
export interface FetchedDocument {
  readonly status: number;
  readonly contentType: string | null;
  readonly contentEncoding: string | null;
  readonly cacheControl: string | null;
  readonly body: string;
}

export type DocumentRead =
  | {
      readonly ok: true;
      readonly metadata: ClientMetadata;
      readonly lifetimeSeconds: number;
    }
  | {
      readonly ok: false;
      /**
       * `transient` keeps a previously valid document in use; `invalid` does
       * not. A server that is down has not changed its mind about its own
       * document. One that answers 404 or garbage has.
       */
      readonly kind: "transient" | "invalid";
      readonly reason: string;
    };

/** Whether a `Content-Type` is JSON: `application/json` or `application/…+json`. */
function isJsonType(contentType: string | null): boolean {
  if (contentType === null) return false;
  const type = contentType.split(";")[0]!.trim().toLowerCase();
  return (
    type === "application/json" || /^application\/[\w.-]+\+json$/.test(type)
  );
}

/** Interprets what the fetcher got: a 200 of JSON that is a valid document. */
export function readDocumentResponse(
  response: FetchedDocument,
  clientId: string,
): DocumentRead {
  const { status } = response;
  if (status === 408 || status === 429 || status >= 500) {
    return {
      ok: false,
      kind: "transient",
      reason: `The document's server answered ${status}.`,
    };
  }
  if (status >= 300 && status < 400) {
    return {
      ok: false,
      kind: "invalid",
      reason: `The document's address redirected (${status}); redirects are not followed.`,
    };
  }
  if (status !== 200) {
    return {
      ok: false,
      kind: "invalid",
      reason: `The document's server answered ${status}.`,
    };
  }
  const encoding = response.contentEncoding?.trim().toLowerCase() ?? "";
  if (encoding !== "" && encoding !== "identity") {
    return {
      ok: false,
      kind: "invalid",
      reason: "The document was sent compressed after being asked not to be.",
    };
  }
  if (!isJsonType(response.contentType)) {
    return {
      ok: false,
      kind: "invalid",
      reason: "The document is not served as JSON.",
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(response.body);
  } catch {
    return {
      ok: false,
      kind: "invalid",
      reason: "The document is not valid JSON.",
    };
  }
  const document = parseClientMetadata(parsed, clientId);
  if (!document.ok) {
    return { ok: false, kind: "invalid", reason: document.reason };
  }
  return {
    ok: true,
    metadata: document.metadata,
    lifetimeSeconds: cacheLifetimeSeconds(response.cacheControl),
  };
}

/**
 * How long a document is believed, from its `Cache-Control`.
 *
 * `max-age` is honoured between the floor and the ceiling. `no-store` and
 * `no-cache` get the floor rather than nothing: a document that asks never to
 * be kept would otherwise turn every opening of an authorization link into a
 * request to its server, and the draft asks for a floor for exactly that.
 * `Expires` is ignored, as the draft allows. A header that says nothing gets
 * the default.
 */
export function cacheLifetimeSeconds(cacheControl: string | null): number {
  const directives = (cacheControl ?? "")
    .toLowerCase()
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  if (directives.some((d) => d === "no-store" || d === "no-cache")) {
    return CLIENT_METADATA_CACHE_FLOOR_SECONDS;
  }
  const maxAge = directives
    .map((d) => /^max-age\s*=\s*"?(\d+)"?$/.exec(d))
    .find((match) => match !== null);
  if (!maxAge) return CLIENT_METADATA_CACHE_DEFAULT_SECONDS;
  const seconds = Number(maxAge[1]);
  return Math.min(
    CLIENT_METADATA_CACHE_CEILING_SECONDS,
    Math.max(CLIENT_METADATA_CACHE_FLOOR_SECONDS, seconds),
  );
}

interface CacheEntry {
  readonly metadata: ClientMetadata;
  readonly expiresAt: number;
}

export interface CachedMetadata {
  readonly metadata: ClientMetadata;
  /** Within its lifetime. A stale one is only for when fetching again fails. */
  readonly fresh: boolean;
}

/**
 * The documents fetched lately, in memory, bounded.
 *
 * Least recently used goes first once `capacity` is reached, so a flood of
 * distinct `client_id`s costs the flood's own entries and not Claude's. An
 * entry is forgotten entirely once it is stale by more than
 * `CLIENT_METADATA_STALE_SECONDS`. In memory and per process on purpose:
 * losing it on a restart costs one request per client, and putting it in the
 * database would be a table a stranger can write to.
 *
 * Invalid documents and failures are never stored — the draft forbids caching
 * them — which is why the rate limit, not this, is what bounds a stranger's
 * misses.
 */
export class ClientMetadataCache {
  readonly #entries = new Map<string, CacheEntry>();
  readonly #capacity: number;

  constructor(capacity: number = CLIENT_METADATA_CACHE_ENTRIES) {
    this.#capacity = capacity;
  }

  get size(): number {
    return this.#entries.size;
  }

  get(clientId: string, now: Date): CachedMetadata | undefined {
    const entry = this.#entries.get(clientId);
    if (!entry) return undefined;
    const at = now.getTime();
    if (at >= entry.expiresAt + CLIENT_METADATA_STALE_SECONDS * 1000) {
      this.#entries.delete(clientId);
      return undefined;
    }
    // Re-inserted, so the Map's order stays least-recently-used first.
    this.#entries.delete(clientId);
    this.#entries.set(clientId, entry);
    return { metadata: entry.metadata, fresh: at < entry.expiresAt };
  }

  set(metadata: ClientMetadata, lifetimeSeconds: number, now: Date): void {
    this.#entries.delete(metadata.clientId);
    this.#entries.set(metadata.clientId, {
      metadata,
      expiresAt: now.getTime() + lifetimeSeconds * 1000,
    });
    while (this.#entries.size > this.#capacity) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) break;
      this.#entries.delete(oldest);
    }
  }

  delete(clientId: string): void {
    this.#entries.delete(clientId);
  }

  clear(): void {
    this.#entries.clear();
  }
}
