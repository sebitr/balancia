import "server-only";
import {
  constants,
  createPublicKey,
  verify,
  type KeyObject,
} from "node:crypto";
import { z } from "zod";
import { getEnv, isLoopbackHost } from "@/lib/env";
import { challengeFor } from "@/modules/agent-access/pkce";
import { OIDC_CALLBACK_PATH } from "./oidc-paths";

/**
 * Single sign-on through the operator's own OpenID Connect provider —
 * Authentik, Keycloak and the like. The protocol half.
 *
 * On `node:crypto`, for the reason `apple.ts` is (decisions 19 and 35 of
 * docs/architecture.md): one flow, the authorization code with PKCE, and one
 * signed token to verify against a published key set. It is a file of its own
 * rather than a generalisation of Apple's because what differs is the part
 * that has to be exact: here the endpoints come from discovery, the algorithm
 * is any of several, and the client proves itself with a secret.
 *
 * Nothing here touches the database or decides who is signed in;
 * `signInWithOidc` in service.ts does that with what this returns.
 *
 *   1. /api/auth/oidc/start sends the browser to `buildAuthorizationUrl`,
 *      having put `state`, `nonce` and the PKCE verifier in a signed cookie.
 *   2. The provider redirects back to /api/auth/oidc/callback with a code.
 *   3. `exchangeAuthorizationCode` trades the code and the verifier for an
 *      id_token, over TLS, with this instance's client secret.
 *   4. `verifyIdToken` checks signature, issuer, audience, expiry and nonce
 *      before a single claim in it is believed.
 */

const SCOPE = "openid email profile";

/** Tolerance for clock drift between this instance and the provider. */
const CLOCK_SKEW_SECONDS = 60;

const REQUEST_TIMEOUT_MS = 10_000;

/** For the discovery document and the key set alike. */
const CACHE_TTL_MS = 60 * 60 * 1000;

/** Floor between refetches for a key the cache does not hold. */
const JWKS_REFETCH_COOLDOWN_MS = 60 * 1000;

export class OidcError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "OidcError";
  }
}

/** No key in the set fits the token: the one failure worth a second fetch. */
class UnknownKeyError extends OidcError {}

export interface OidcConfig {
  /** `OIDC_ISSUER`, as the operator wrote it. */
  readonly issuer: string;
  readonly clientId: string;
  readonly clientSecret: string;
  /** Absolute, and byte-identical to what is registered at the provider. */
  readonly redirectUri: string;
  /** What the button calls the provider. */
  readonly providerName: string;
}

/** The configuration, or null on an instance that has not turned this on. */
export function getOidcConfig(): OidcConfig | null {
  const env = getEnv();
  if (!env.oidcProviderName) return null;
  return {
    issuer: env.OIDC_ISSUER!,
    clientId: env.OIDC_CLIENT_ID!,
    clientSecret: env.OIDC_CLIENT_SECRET!,
    redirectUri: `${env.appOrigin}${OIDC_CALLBACK_PATH}`,
    providerName: env.oidcProviderName,
  };
}

/** What discovery says about the provider. */
export interface OidcProvider {
  /** As the provider spells it. Every token must say exactly this. */
  readonly issuer: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly userinfoEndpoint: string | null;
  readonly jwksUri: string;
  readonly tokenAuthMethod: "client_secret_basic" | "client_secret_post";
}

interface FetchOptions {
  readonly fetchImpl?: typeof fetch;
  readonly now?: number;
}

/**
 * Every request to the provider: never cached, never followed elsewhere, and
 * given ten seconds. A redirect is refused rather than followed because two of
 * these carry a secret or a token.
 */
async function request(
  url: string,
  what: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
): Promise<Response> {
  try {
    return await fetchImpl(url, {
      ...init,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new OidcError(`Could not reach the provider's ${what}.`, {
      cause: error,
    });
  }
}

async function readJson<T>(
  response: Response,
  what: string,
  schema: z.ZodType<T>,
): Promise<T> {
  if (!response.ok) {
    throw new OidcError(`The provider's ${what} answered ${response.status}.`);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    throw new OidcError(`The provider's ${what} did not answer with JSON.`, {
      cause: error,
    });
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new OidcError(`The provider's ${what} was not readable.`);
  }
  return parsed.data;
}

async function getJson<T>(
  url: string,
  what: string,
  schema: z.ZodType<T>,
  fetchImpl: typeof fetch,
): Promise<T> {
  const response = await request(
    url,
    what,
    { headers: { accept: "application/json" } },
    fetchImpl,
  );
  return readJson(response, what, schema);
}

const discoverySchema = z.object({
  issuer: z.url(),
  authorization_endpoint: z.url(),
  token_endpoint: z.url(),
  userinfo_endpoint: z.url().optional(),
  jwks_uri: z.url(),
  token_endpoint_auth_methods_supported: z.array(z.string()).optional(),
});

const withoutSlash = (url: string): string => url.replace(/\/+$/, "");

/** Whether two spellings name one issuer: a trailing slash aside. */
export function sameIssuer(a: string, b: string): boolean {
  return withoutSlash(a) === withoutSlash(b);
}

let discoveryCache: {
  issuer: string;
  provider: OidcProvider;
  fetchedAt: number;
} | null = null;

/**
 * Reads `<issuer>/.well-known/openid-configuration`.
 *
 * The document has to name the issuer it was fetched for, or a token from
 * somewhere else could be made to pass. And it may not send anything over
 * plain HTTP: only an issuer that is itself on this machine may, which is what
 * `env.ts` allows for development.
 */
export async function discoverProvider(
  config: OidcConfig,
  options: FetchOptions = {},
): Promise<OidcProvider> {
  const now = options.now ?? Date.now();
  if (
    discoveryCache?.issuer === config.issuer &&
    now - discoveryCache.fetchedAt < CACHE_TTL_MS
  ) {
    return discoveryCache.provider;
  }

  const document = await getJson(
    `${withoutSlash(config.issuer)}/.well-known/openid-configuration`,
    "discovery document",
    discoverySchema,
    options.fetchImpl ?? fetch,
  );

  if (!sameIssuer(document.issuer, config.issuer)) {
    throw new OidcError(
      `The discovery document names the issuer "${document.issuer}", and OIDC_ISSUER is "${config.issuer}".`,
    );
  }

  const localIssuer = new URL(config.issuer).protocol === "http:";
  for (const endpoint of [
    document.authorization_endpoint,
    document.token_endpoint,
    document.userinfo_endpoint,
    document.jwks_uri,
  ]) {
    if (!endpoint) continue;
    const url = new URL(endpoint);
    const allowed =
      url.protocol === "https:" ||
      (localIssuer && url.protocol === "http:" && isLoopbackHost(url.hostname));
    if (!allowed) {
      throw new OidcError(
        `The discovery document points at "${endpoint}", which is not HTTPS.`,
      );
    }
  }

  // `client_secret_basic` is the default when a provider does not say.
  const methods = document.token_endpoint_auth_methods_supported;
  const provider: OidcProvider = {
    issuer: document.issuer,
    authorizationEndpoint: document.authorization_endpoint,
    tokenEndpoint: document.token_endpoint,
    userinfoEndpoint: document.userinfo_endpoint ?? null,
    jwksUri: document.jwks_uri,
    tokenAuthMethod:
      methods &&
      !methods.includes("client_secret_basic") &&
      methods.includes("client_secret_post")
        ? "client_secret_post"
        : "client_secret_basic",
  };
  discoveryCache = { issuer: config.issuer, provider, fetchedAt: now };
  return provider;
}

/** Where to send the browser to start the ceremony. */
export function buildAuthorizationUrl(
  config: OidcConfig,
  provider: OidcProvider,
  {
    state,
    nonce,
    codeVerifier,
  }: { state: string; nonce: string; codeVerifier: string },
): string {
  const url = new URL(provider.authorizationEndpoint);
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", SCOPE);
  url.searchParams.set("state", state);
  url.searchParams.set("nonce", nonce);
  url.searchParams.set("code_challenge", challengeFor(codeVerifier));
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

const tokenResponseSchema = z.object({
  id_token: z.string().min(1),
  access_token: z.string().min(1).optional(),
});

/** RFC 6749 §2.3.1: each half is form-encoded before the two are joined. */
const formEncode = (value: string): string =>
  new URLSearchParams([["", value]]).toString().slice(1);

/** Trades the authorization code and the PKCE verifier for tokens. */
export async function exchangeAuthorizationCode(
  config: OidcConfig,
  provider: OidcProvider,
  { code, codeVerifier }: { code: string; codeVerifier: string },
  options: FetchOptions = {},
): Promise<{ idToken: string; accessToken: string | null }> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: config.redirectUri,
    code_verifier: codeVerifier,
  });
  const headers: Record<string, string> = {
    "content-type": "application/x-www-form-urlencoded",
    accept: "application/json",
  };
  if (provider.tokenAuthMethod === "client_secret_post") {
    body.set("client_id", config.clientId);
    body.set("client_secret", config.clientSecret);
  } else {
    const pair = `${formEncode(config.clientId)}:${formEncode(config.clientSecret)}`;
    headers.authorization = `Basic ${Buffer.from(pair).toString("base64")}`;
  }

  const response = await request(
    provider.tokenEndpoint,
    "token endpoint",
    { method: "POST", headers, body: body.toString() },
    options.fetchImpl ?? fetch,
  );

  if (!response.ok) {
    // The OAuth error code and nothing else: it is what tells an operator that
    // the secret or the redirect URI is wrong, and a description is free text
    // that could echo back what was sent.
    const { error } = (await response.json().catch(() => ({}))) as {
      error?: unknown;
    };
    const reason =
      typeof error === "string" && /^[a-z_]{1,64}$/.test(error)
        ? `: ${error}`
        : "";
    throw new OidcError(
      `The provider rejected the authorization code (${response.status}${reason}).`,
    );
  }

  const tokens = await readJson(
    response,
    "token endpoint",
    tokenResponseSchema,
  );
  return {
    idToken: tokens.id_token,
    accessToken: tokens.access_token ?? null,
  };
}

/** A public key of the provider's. Loose: each kind carries its own members. */
const jwkSchema = z.looseObject({
  kty: z.string(),
  kid: z.string().optional(),
  alg: z.string().optional(),
  use: z.string().optional(),
  crv: z.string().optional(),
});

const jwksSchema = z.object({ keys: z.array(jwkSchema) });

export type OidcJwk = z.infer<typeof jwkSchema>;

let jwksCache: {
  uri: string;
  keys: readonly OidcJwk[];
  fetchedAt: number;
} | null = null;
let lastForcedFetch = Number.NEGATIVE_INFINITY;

async function getJwks(
  uri: string,
  options: FetchOptions & { force?: boolean } = {},
): Promise<readonly OidcJwk[]> {
  const now = options.now ?? Date.now();
  const cached = jwksCache?.uri === uri ? jwksCache : null;

  if (cached && !options.force && now - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.keys;
  }
  if (options.force) {
    if (cached && now - lastForcedFetch < JWKS_REFETCH_COOLDOWN_MS) {
      return cached.keys;
    }
    lastForcedFetch = now;
  }

  const { keys } = await getJson(
    uri,
    "public key set",
    jwksSchema,
    options.fetchImpl ?? fetch,
  );
  jwksCache = { uri, keys, fetchedAt: now };
  return keys;
}

/** Test hook. */
export function resetOidcCaches(): void {
  discoveryCache = null;
  jwksCache = null;
  lastForcedFetch = Number.NEGATIVE_INFINITY;
}

/**
 * The algorithms a token may be signed with, and what each needs of a key.
 *
 * A fixed list of asymmetric ones, and the key has to be of the matching kind.
 * That is what shuts out "none", and HMAC with a public key or the client
 * secret standing in as the shared one.
 */
const ALGORITHMS: Record<
  string,
  { hash: string; kty: "RSA" | "EC"; crv?: string; pss?: boolean }
> = {
  RS256: { hash: "sha256", kty: "RSA" },
  RS384: { hash: "sha384", kty: "RSA" },
  RS512: { hash: "sha512", kty: "RSA" },
  PS256: { hash: "sha256", kty: "RSA", pss: true },
  PS384: { hash: "sha384", kty: "RSA", pss: true },
  PS512: { hash: "sha512", kty: "RSA", pss: true },
  ES256: { hash: "sha256", kty: "EC", crv: "P-256" },
  ES384: { hash: "sha384", kty: "EC", crv: "P-384" },
  ES512: { hash: "sha512", kty: "EC", crv: "P-521" },
};

function signatureVerifies(
  alg: string,
  jwk: OidcJwk,
  signingInput: Buffer,
  signature: Buffer,
): boolean {
  const { hash, kty, pss } = ALGORITHMS[alg];
  let key: KeyObject;
  try {
    key = createPublicKey({ key: jwk, format: "jwk" });
  } catch (error) {
    throw new OidcError("The provider's public key was not usable.", {
      cause: error,
    });
  }
  if (kty === "EC") {
    return verify(
      hash,
      signingInput,
      { key, dsaEncoding: "ieee-p1363" },
      signature,
    );
  }
  return verify(
    hash,
    signingInput,
    pss
      ? {
          key,
          padding: constants.RSA_PKCS1_PSS_PADDING,
          saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
        }
      : { key, padding: constants.RSA_PKCS1_PADDING },
    signature,
  );
}

function decodeSegment(segment: string, label: string): unknown {
  try {
    return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
  } catch (error) {
    throw new OidcError(`The id_token's ${label} was not readable.`, {
      cause: error,
    });
  }
}

const headerSchema = z.object({
  alg: z.string(),
  kid: z.string().optional(),
  // No extension is understood here, so a token that requires one is refused.
  crit: z.never().optional(),
});

/** OpenID Connect Core §2: at most 255 characters. A NUL cannot be stored. */
const subjectSchema = z
  .string()
  .min(1)
  .max(255)
  .refine((value) => !value.includes("\0"));

const profileClaims = {
  email: z.unknown().optional(),
  email_verified: z.unknown().optional(),
  name: z.unknown().optional(),
  given_name: z.unknown().optional(),
  family_name: z.unknown().optional(),
};

const idTokenClaimsSchema = z.object({
  iss: z.string(),
  aud: z.union([z.string(), z.array(z.string())]),
  azp: z.string().optional(),
  sub: subjectSchema,
  exp: z.number(),
  iat: z.number(),
  nbf: z.number().optional(),
  nonce: z.string().optional(),
  ...profileClaims,
});

const userinfoSchema = z.object({ sub: subjectSchema, ...profileClaims });

type ProfileClaims = Omit<z.infer<typeof userinfoSchema>, "sub">;

export interface OidcIdentity {
  /** With `subject`, the only thing a person is recognised by. */
  readonly issuer: string;
  readonly subject: string;
  readonly email: string | null;
  /** True only where the provider says so in as many words. */
  readonly emailVerified: boolean;
  readonly name: string | null;
}

const text = (value: unknown): string =>
  typeof value === "string" ? value.replaceAll("\0", "").trim() : "";

function profileOf(
  claims: ProfileClaims,
): Pick<OidcIdentity, "email" | "emailVerified" | "name"> {
  const address = z.email().safeParse(text(claims.email).toLowerCase());
  const email = address.success ? address.data : null;
  const name =
    text(claims.name) ||
    [text(claims.given_name), text(claims.family_name)]
      .filter(Boolean)
      .join(" ");
  return {
    email,
    // Some providers send the string. Missing, or anything else, is no.
    emailVerified:
      email !== null &&
      (claims.email_verified === true || claims.email_verified === "true"),
    name: name.slice(0, 120) || null,
  };
}

interface VerificationInput {
  readonly config: OidcConfig;
  /** The issuer discovery named, which `iss` must equal exactly. */
  readonly issuer: string;
  /** The nonce this instance issued. A token without it is rejected. */
  readonly nonce: string;
  readonly jwks: readonly OidcJwk[];
  readonly now?: Date;
}

/** The token's claims, once everything about it has been checked. */
function verifiedClaims(
  idToken: string,
  { config, issuer, nonce, jwks, now = new Date() }: VerificationInput,
): z.infer<typeof idTokenClaimsSchema> {
  const parts = idToken.split(".");
  if (parts.length !== 3) {
    throw new OidcError("The id_token was not a JWT.");
  }
  const [headerPart, payloadPart, signaturePart] = parts;

  const header = headerSchema.safeParse(decodeSegment(headerPart, "header"));
  if (!header.success) {
    throw new OidcError("The id_token's header was not readable.");
  }
  const { alg, kid } = header.data;
  if (!Object.hasOwn(ALGORITHMS, alg)) {
    throw new OidcError(
      `The id_token is signed with "${alg}". An RSA or elliptic-curve signature is required: ` +
        "give the provider a signing key for this client.",
    );
  }

  const { kty, crv } = ALGORITHMS[alg];
  const candidates = jwks.filter(
    (jwk) =>
      jwk.kty === kty &&
      (crv === undefined || jwk.crv === crv) &&
      jwk.use !== "enc" &&
      (jwk.alg === undefined || jwk.alg === alg) &&
      (kid === undefined || jwk.kid === kid),
  );
  if (candidates.length === 0) {
    throw new UnknownKeyError(
      `No public key of the provider's matches the id_token's key ID "${kid ?? ""}" and "${alg}".`,
    );
  }

  const signingInput = Buffer.from(`${headerPart}.${payloadPart}`, "ascii");
  const signature = Buffer.from(signaturePart, "base64url");
  if (
    !candidates.some((jwk) =>
      signatureVerifies(alg, jwk, signingInput, signature),
    )
  ) {
    throw new OidcError("The id_token's signature did not verify.");
  }

  const claims = idTokenClaimsSchema.safeParse(
    decodeSegment(payloadPart, "payload"),
  );
  if (!claims.success) {
    throw new OidcError("The id_token was missing required claims.");
  }
  const payload = claims.data;

  if (payload.iss !== issuer) {
    throw new OidcError(
      `The id_token was issued by "${payload.iss}", not "${issuer}".`,
    );
  }

  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audiences.includes(config.clientId)) {
    throw new OidcError(
      "The id_token was issued for a different client than this instance.",
    );
  }
  // Core §3.1.3.7: with company in the audience, or an authorized party named,
  // that party has to be this client.
  if (
    (audiences.length > 1 || payload.azp !== undefined) &&
    payload.azp !== config.clientId
  ) {
    throw new OidcError(
      "The id_token's audience names another authorized party than this instance.",
    );
  }

  const seconds = Math.floor(now.getTime() / 1000);
  if (payload.exp + CLOCK_SKEW_SECONDS < seconds) {
    throw new OidcError("The id_token has expired.");
  }
  if (payload.iat - CLOCK_SKEW_SECONDS > seconds) {
    throw new OidcError("The id_token was issued in the future.");
  }
  if (payload.nbf !== undefined && payload.nbf - CLOCK_SKEW_SECONDS > seconds) {
    throw new OidcError("The id_token is not valid yet.");
  }
  if (!payload.nonce || payload.nonce !== nonce) {
    throw new OidcError("The id_token's nonce did not match this sign-in.");
  }

  return payload;
}

/** Verifies an id_token and returns who it says this is. */
export function verifyIdToken(
  idToken: string,
  input: VerificationInput,
): OidcIdentity {
  const claims = verifiedClaims(idToken, input);
  return { issuer: claims.iss, subject: claims.sub, ...profileOf(claims) };
}

/**
 * The claims of the userinfo endpoint, or null when it could not be read.
 *
 * Some providers keep the address out of the id_token. Failing to read it is
 * not a failed sign-in — somebody already linked needs no address — but an
 * answer about a different subject is (Core §5.3.2).
 */
async function fetchUserinfo(
  endpoint: string,
  accessToken: string,
  subject: string,
  fetchImpl: typeof fetch,
): Promise<ProfileClaims | null> {
  let claims;
  try {
    const response = await request(
      endpoint,
      "userinfo endpoint",
      {
        headers: {
          accept: "application/json",
          authorization: `Bearer ${accessToken}`,
        },
      },
      fetchImpl,
    );
    claims = await readJson(response, "userinfo endpoint", userinfoSchema);
  } catch (error) {
    if (error instanceof OidcError) return null;
    throw error;
  }
  if (claims.sub !== subject) {
    throw new OidcError(
      "The userinfo endpoint answered about another subject than the id_token.",
    );
  }
  return claims;
}

/**
 * The whole server-side exchange: code in, verified identity out.
 *
 * Retries once against a freshly fetched key set, because the one legitimate
 * reason for an unknown key is that the provider rotated its keys.
 */
export async function completeAuthorization(
  config: OidcConfig,
  {
    code,
    codeVerifier,
    nonce,
    responseIssuer,
    now,
    fetchImpl = fetch,
  }: {
    code: string;
    codeVerifier: string;
    nonce: string;
    /** The `iss` of the authorization response, when it carried one. */
    responseIssuer?: string;
    now?: Date;
    fetchImpl?: typeof fetch;
  },
): Promise<OidcIdentity> {
  const provider = await discoverProvider(config, { fetchImpl });
  // Before the code is sent anywhere: it may be another provider's (RFC 9207).
  if (responseIssuer !== undefined && responseIssuer !== provider.issuer) {
    throw new OidcError(
      `The authorization response names the issuer "${responseIssuer}", not "${provider.issuer}".`,
    );
  }
  const { idToken, accessToken } = await exchangeAuthorizationCode(
    config,
    provider,
    { code, codeVerifier },
    { fetchImpl },
  );

  const expected = { config, issuer: provider.issuer, nonce, now };
  let claims;
  try {
    const jwks = await getJwks(provider.jwksUri, { fetchImpl });
    claims = verifiedClaims(idToken, { ...expected, jwks });
  } catch (error) {
    if (!(error instanceof UnknownKeyError)) throw error;
    const jwks = await getJwks(provider.jwksUri, { fetchImpl, force: true });
    claims = verifiedClaims(idToken, { ...expected, jwks });
  }

  let profile: ProfileClaims = claims;
  if (claims.email === undefined && accessToken && provider.userinfoEndpoint) {
    const userinfo = await fetchUserinfo(
      provider.userinfoEndpoint,
      accessToken,
      claims.sub,
      fetchImpl,
    );
    // The address and its flag travel together, from one document.
    if (userinfo) {
      profile = {
        email: userinfo.email,
        email_verified: userinfo.email_verified,
        name: claims.name ?? userinfo.name,
        given_name: claims.given_name ?? userinfo.given_name,
        family_name: claims.family_name ?? userinfo.family_name,
      };
    }
  }

  return { issuer: claims.iss, subject: claims.sub, ...profileOf(profile) };
}
