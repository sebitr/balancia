import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createHmac,
  generateKeyPairSync,
  sign,
  constants,
  type KeyObject,
} from "node:crypto";
import {
  buildAuthorizationUrl,
  completeAuthorization,
  discoverProvider,
  exchangeAuthorizationCode,
  OidcError,
  resetOidcCaches,
  verifyIdToken,
  type OidcConfig,
  type OidcJwk,
  type OidcProvider,
} from "./oidc";

/**
 * The OpenID Connect protocol against a provider made up here.
 *
 * Tokens are signed by throwaway keys whose public halves are served as a JWK
 * set, so the happy path is a real round trip and each rejection is one change
 * to a token that would otherwise be accepted.
 */

const NOW = new Date("2026-08-14T12:00:00.000Z");
const SECONDS = Math.floor(NOW.getTime() / 1000);

const ISSUER = "https://auth.example.com/application/o/balancia/";

const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });

function jwk(key: KeyObject, kid: string, extra: Record<string, string> = {}) {
  return {
    ...(key.export({ format: "jwk" }) as Record<string, string>),
    kid,
    use: "sig",
    ...extra,
  } as OidcJwk;
}

const JWKS: OidcJwk[] = [
  jwk(rsa.publicKey, "rsa-1"),
  jwk(ec.publicKey, "ec-1"),
];

const config: OidcConfig = {
  issuer: ISSUER,
  clientId: "balancia",
  clientSecret: "s3cret:with/odd characters",
  redirectUri: "https://balancia.example.com/api/auth/oidc/callback",
  providerName: "Authentik",
};

const provider: OidcProvider = {
  issuer: ISSUER,
  authorizationEndpoint: "https://auth.example.com/authorize",
  tokenEndpoint: "https://auth.example.com/token",
  userinfoEndpoint: "https://auth.example.com/userinfo",
  jwksUri: "https://auth.example.com/jwks",
  tokenAuthMethod: "client_secret_basic",
};

const DISCOVERY = {
  issuer: ISSUER,
  authorization_endpoint: provider.authorizationEndpoint,
  token_endpoint: provider.tokenEndpoint,
  userinfo_endpoint: provider.userinfoEndpoint,
  jwks_uri: provider.jwksUri,
};

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function claimsWith(overrides: Record<string, unknown> = {}) {
  return {
    iss: ISSUER,
    aud: "balancia",
    sub: "user-1",
    iat: SECONDS - 10,
    exp: SECONDS + 300,
    nonce: "the-nonce",
    email: "Ada@Example.com",
    email_verified: true,
    name: "Ada Lovelace",
    ...overrides,
  };
}

function idToken(
  claims: Record<string, unknown> = {},
  {
    alg = "RS256",
    kid = "rsa-1",
    key = rsa.privateKey,
    header = {},
  }: {
    alg?: string;
    kid?: string;
    key?: KeyObject;
    header?: Record<string, unknown>;
  } = {},
): string {
  const input = `${encode({ alg, kid, ...header })}.${encode(claimsWith(claims))}`;
  const data = Buffer.from(input, "ascii");
  const signature = alg.startsWith("ES")
    ? sign("sha256", data, { key, dsaEncoding: "ieee-p1363" })
    : alg.startsWith("PS")
      ? sign("sha256", data, {
          key,
          padding: constants.RSA_PKCS1_PSS_PADDING,
          saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
        })
      : sign("sha256", data, key);
  return `${input}.${signature.toString("base64url")}`;
}

const verify = (token: string, nonce = "the-nonce") =>
  verifyIdToken(token, {
    config,
    issuer: ISSUER,
    nonce,
    jwks: JWKS,
    now: NOW,
  });

beforeEach(() => {
  resetOidcCaches();
});

describe("the authorization request", () => {
  it("asks for a code with PKCE, state and nonce", () => {
    const url = new URL(
      buildAuthorizationUrl(config, provider, {
        state: "the-state",
        nonce: "the-nonce",
        // RFC 7636 appendix B.
        codeVerifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
      }),
    );
    expect(url.origin + url.pathname).toBe(provider.authorizationEndpoint);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "balancia",
      redirect_uri: config.redirectUri,
      response_type: "code",
      scope: "openid email profile",
      state: "the-state",
      nonce: "the-nonce",
      code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
      code_challenge_method: "S256",
    });
  });
});

describe("verifying an id_token", () => {
  it("accepts a good one, identified by issuer and subject", () => {
    expect(verify(idToken())).toEqual({
      issuer: ISSUER,
      subject: "user-1",
      email: "ada@example.com",
      emailVerified: true,
      name: "Ada Lovelace",
    });
  });

  it.each([
    ["RS256", "rsa-1", rsa.privateKey],
    ["PS256", "rsa-1", rsa.privateKey],
    ["ES256", "ec-1", ec.privateKey],
  ])("accepts %s", (alg, kid, key) => {
    expect(verify(idToken({}, { alg, kid, key })).subject).toBe("user-1");
  });

  it.each([
    ["is missing", undefined, false],
    ["is false", false, false],
    ['is "false"', "false", false],
    ["is a number", 1, false],
    ["is true", true, true],
    ['is "true"', "true", true],
  ])("reads an address whose email_verified %s", (_what, claim, expected) => {
    expect(verify(idToken({ email_verified: claim })).emailVerified).toBe(
      expected,
    );
  });

  it("never calls a missing address verified", () => {
    const identity = verify(idToken({ email: undefined }));
    expect(identity).toMatchObject({ email: null, emailVerified: false });
  });

  it("ignores an address that is not one", () => {
    expect(verify(idToken({ email: "ada" }))).toMatchObject({
      email: null,
      emailVerified: false,
    });
  });

  it("makes a name from its parts, without NUL characters", () => {
    expect(
      verify(
        idToken({
          name: undefined,
          given_name: "A\u0000da",
          family_name: "Lovelace",
        }),
      ).name,
    ).toBe("Ada Lovelace");
    expect(verify(idToken({ name: undefined })).name).toBeNull();
  });

  it("refuses a signature from another key", () => {
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
    expect(() => verify(idToken({}, { key: other.privateKey }))).toThrow(
      /signature/,
    );
  });

  it("refuses a changed payload", () => {
    const [header, , signature] = idToken().split(".");
    const forged = `${header}.${encode(claimsWith({ sub: "somebody-else" }))}.${signature}`;
    expect(() => verify(forged)).toThrow(/signature/);
  });

  it('refuses "none"', () => {
    const token = `${encode({ alg: "none", kid: "rsa-1" })}.${encode(claimsWith())}.`;
    expect(() => verify(token)).toThrow(/none/);
  });

  it("refuses HMAC, even keyed with the client secret", () => {
    const input = `${encode({ alg: "HS256", kid: "rsa-1" })}.${encode(claimsWith())}`;
    const mac = createHmac("sha256", config.clientSecret)
      .update(input)
      .digest("base64url");
    expect(() => verify(`${input}.${mac}`)).toThrow(/HS256/);
  });

  it("refuses an algorithm that does not fit the key", () => {
    expect(() =>
      verify(idToken({}, { alg: "ES256", kid: "rsa-1", key: ec.privateKey })),
    ).toThrow(/key/);
    expect(() =>
      verify(idToken({}, { alg: "RS256", kid: "ec-1", key: rsa.privateKey })),
    ).toThrow(/key/);
  });

  it("refuses a header that demands an extension", () => {
    expect(() => verify(idToken({}, { header: { crit: ["b64"] } }))).toThrow(
      OidcError,
    );
  });

  it.each([
    ["another issuer", { iss: "https://evil.example.com/" }, /issued by/],
    ["the issuer without its slash", { iss: ISSUER.slice(0, -1) }, /issued by/],
    ["another audience", { aud: "another-app" }, /different client/],
    ["a second audience", { aud: ["balancia", "other"] }, /audience/],
    ["another authorized party", { azp: "other" }, /audience|party/],
    ["an expired token", { exp: SECONDS - 120 }, /expired/],
    ["a token from the future", { iat: SECONDS + 120 }, /future/],
    ["a token not yet valid", { nbf: SECONDS + 120 }, /not valid yet/],
    ["another nonce", { nonce: "another" }, /nonce/],
    ["no nonce", { nonce: undefined }, /nonce/],
    ["no subject", { sub: "" }, /claims/],
    ["a subject with a NUL", { sub: "a\u0000b" }, /claims/],
    ["no expiry", { exp: undefined }, /claims/],
  ])("refuses %s", (_what, claims, message) => {
    expect(() => verify(idToken(claims))).toThrow(message);
  });

  it("accepts several audiences when it is the authorized party", () => {
    expect(
      verify(idToken({ aud: ["balancia", "other"], azp: "balancia" })).subject,
    ).toBe("user-1");
  });

  it("allows a minute of clock drift", () => {
    expect(() => verify(idToken({ exp: SECONDS - 30 }))).not.toThrow();
  });
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** A whole provider behind `fetch`. */
function fakeFetch({
  discovery = DISCOVERY as Record<string, unknown>,
  token = () =>
    json({ id_token: idToken(), access_token: "at", token_type: "Bearer" }),
  userinfo = () => json({ sub: "user-1" }),
  jwks = () => json({ keys: JWKS }),
} = {}) {
  return vi.fn<typeof fetch>(async (input) => {
    const url = String(input);
    if (url.endsWith("/.well-known/openid-configuration")) {
      return json(discovery);
    }
    if (url === provider.tokenEndpoint) return token();
    if (url === provider.userinfoEndpoint) return userinfo();
    if (url === provider.jwksUri) return jwks();
    return json({}, 404);
  });
}

describe("discovery", () => {
  it("reads the document under the issuer, once an hour", async () => {
    const fetchImpl = fakeFetch();
    await expect(discoverProvider(config, { fetchImpl })).resolves.toEqual(
      provider,
    );
    await discoverProvider(config, { fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(String(fetchImpl.mock.calls[0][0])).toBe(
      "https://auth.example.com/application/o/balancia/.well-known/openid-configuration",
    );
  });

  it("forgives a trailing slash in the setting, and no more", async () => {
    const found = await discoverProvider(
      { ...config, issuer: ISSUER.slice(0, -1) },
      { fetchImpl: fakeFetch() },
    );
    expect(found.issuer).toBe(ISSUER);
  });

  it("refuses a document that names another issuer", async () => {
    await expect(
      discoverProvider(config, {
        fetchImpl: fakeFetch({
          discovery: { ...DISCOVERY, issuer: "https://evil.example.com/" },
        }),
      }),
    ).rejects.toThrow(/issuer/);
  });

  it.each(["authorization_endpoint", "token_endpoint", "jwks_uri"])(
    "refuses a plain-http %s",
    async (field) => {
      await expect(
        discoverProvider(config, {
          fetchImpl: fakeFetch({
            discovery: { ...DISCOVERY, [field]: "http://auth.example.com/x" },
          }),
        }),
      ).rejects.toThrow(OidcError);
    },
  );

  it("posts the secret in the body only when Basic is not offered", async () => {
    const found = await discoverProvider(config, {
      fetchImpl: fakeFetch({
        discovery: {
          ...DISCOVERY,
          token_endpoint_auth_methods_supported: ["client_secret_post"],
        },
      }),
    });
    expect(found.tokenAuthMethod).toBe("client_secret_post");
  });
});

describe("exchanging the code", () => {
  it("proves the client with Basic and the browser with the verifier", async () => {
    const fetchImpl = fakeFetch();
    await exchangeAuthorizationCode(
      config,
      provider,
      { code: "the-code", codeVerifier: "the-verifier" },
      { fetchImpl },
    );
    const [, init] = fetchImpl.mock.calls[0];
    const headers = new Headers(init!.headers);
    expect(headers.get("authorization")).toBe(
      `Basic ${Buffer.from("balancia:s3cret%3Awith%2Fodd+characters").toString("base64")}`,
    );
    expect(init!.redirect).toBe("error");
    expect(Object.fromEntries(new URLSearchParams(String(init!.body)))).toEqual(
      {
        grant_type: "authorization_code",
        code: "the-code",
        redirect_uri: config.redirectUri,
        code_verifier: "the-verifier",
      },
    );
  });

  it("sends the secret in the body for client_secret_post", async () => {
    const fetchImpl = fakeFetch();
    await exchangeAuthorizationCode(
      config,
      { ...provider, tokenAuthMethod: "client_secret_post" },
      { code: "the-code", codeVerifier: "the-verifier" },
      { fetchImpl },
    );
    const [, init] = fetchImpl.mock.calls[0];
    expect(new Headers(init!.headers).get("authorization")).toBeNull();
    const body = new URLSearchParams(String(init!.body));
    expect(body.get("client_id")).toBe("balancia");
    expect(body.get("client_secret")).toBe(config.clientSecret);
  });

  it("never repeats the secret in a refusal", async () => {
    const attempt = exchangeAuthorizationCode(
      config,
      provider,
      { code: "the-code", codeVerifier: "v" },
      {
        fetchImpl: fakeFetch({
          token: () =>
            json(
              {
                error: "invalid_client",
                error_description: config.clientSecret,
              },
              401,
            ),
        }),
      },
    );
    await expect(attempt).rejects.toThrow(/invalid_client/);
    await expect(attempt).rejects.not.toThrow(/s3cret/);
  });
});

describe("the whole exchange", () => {
  const complete = (fetchImpl: typeof fetch) =>
    completeAuthorization(config, {
      code: "the-code",
      codeVerifier: "the-verifier",
      nonce: "the-nonce",
      now: NOW,
      fetchImpl,
    });

  it("returns who the provider says this is", async () => {
    await expect(complete(fakeFetch())).resolves.toMatchObject({
      subject: "user-1",
      email: "ada@example.com",
    });
  });

  it("does not spend a code answered by another issuer", async () => {
    const fetchImpl = fakeFetch();
    await expect(
      completeAuthorization(config, {
        code: "the-code",
        codeVerifier: "the-verifier",
        nonce: "the-nonce",
        responseIssuer: "https://evil.example.com/",
        now: NOW,
        fetchImpl,
      }),
    ).rejects.toThrow(/issuer/);
    expect(fetchImpl.mock.calls.map(([url]) => String(url))).not.toContain(
      provider.tokenEndpoint,
    );
  });

  const withoutEmail = () =>
    json({
      id_token: idToken({ email: undefined, email_verified: undefined }),
      access_token: "at",
    });

  it("asks userinfo for an address the id_token left out", async () => {
    const identity = await complete(
      fakeFetch({
        token: withoutEmail,
        userinfo: () =>
          json({
            sub: "user-1",
            email: "ada@example.com",
            email_verified: true,
          }),
      }),
    );
    expect(identity).toMatchObject({
      email: "ada@example.com",
      emailVerified: true,
    });
  });

  it("refuses userinfo about somebody else", async () => {
    await expect(
      complete(
        fakeFetch({
          token: withoutEmail,
          userinfo: () => json({ sub: "user-2", email: "grace@example.com" }),
        }),
      ),
    ).rejects.toThrow(/subject/);
  });

  it("does not take a verification flag from the other document", async () => {
    const identity = await complete(
      fakeFetch({
        token: () =>
          json({
            id_token: idToken({ email_verified: undefined }),
            access_token: "at",
          }),
        userinfo: () => json({ sub: "user-1", email_verified: true }),
      }),
    );
    expect(identity.emailVerified).toBe(false);
  });

  it("carries on without an address when userinfo fails", async () => {
    await expect(
      complete(
        fakeFetch({ token: withoutEmail, userinfo: () => json({}, 500) }),
      ),
    ).resolves.toMatchObject({ subject: "user-1", email: null });
  });

  it("fetches the keys again once when they have been rotated", async () => {
    const next = generateKeyPairSync("rsa", { modulusLength: 2048 });
    let fetched = 0;
    const identity = await complete(
      fakeFetch({
        token: () =>
          json({
            id_token: idToken({}, { kid: "rsa-2", key: next.privateKey }),
          }),
        jwks: () =>
          json({
            keys: ++fetched === 1 ? JWKS : [jwk(next.publicKey, "rsa-2")],
          }),
      }),
    );
    expect(identity.subject).toBe("user-1");
    expect(fetched).toBe(2);
  });

  it("skips keys it cannot use rather than rejecting the whole set", async () => {
    await expect(
      complete(
        fakeFetch({
          jwks: () => json({ keys: [{ kty: "oct", k: "abc" }, ...JWKS] }),
        }),
      ),
    ).resolves.toMatchObject({ subject: "user-1" });
  });
});
