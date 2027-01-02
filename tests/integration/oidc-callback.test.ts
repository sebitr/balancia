import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { resetEnvCache } from "@/lib/env";
import { challengeFor } from "@/modules/agent-access/pkce";
import { resetOidcCaches } from "@/modules/auth/oidc";
import { OIDC_STATE_COOKIE_NAME } from "@/modules/auth/oidc-state";
import { getLinkedOidcIdentity } from "@/modules/auth/service";
import {
  createSession,
  resolveSession,
  revokeSession,
  SESSION_COOKIE_NAME,
} from "@/modules/auth/sessions";
import { createTestUser } from "../helpers/factories";

/**
 * Single sign-on through its two routes, with the provider faked at `fetch`.
 * Everything on this side of the network is real: the cookie, PKCE, the token
 * exchange, the signature and the linking rule.
 */

const browser = vi.hoisted(() => {
  const jar = new Map<string, string>();
  const options = new Map<string, Record<string, unknown>>();
  return {
    jar,
    options,
    store: {
      get: (name: string) =>
        jar.has(name) ? { name, value: jar.get(name)! } : undefined,
      set: (name: string, value: string, given?: { maxAge?: number }) => {
        if (value === "" || given?.maxAge === 0) jar.delete(name);
        else {
          jar.set(name, value);
          options.set(name, { ...given });
        }
      },
      delete: (name: string) => {
        jar.delete(name);
      },
    },
  };
});

vi.mock("next/headers", () => ({
  cookies: async () => browser.store,
  headers: async () => new Headers({ "user-agent": "vitest" }),
}));

const { GET: start } = await import("@/app/api/auth/oidc/start/route");
const { GET: callback } = await import("@/app/api/auth/oidc/callback/route");

const ISSUER = "https://auth.example.test/realms/home";
const OIDC = {
  OIDC_ISSUER: ISSUER,
  OIDC_CLIENT_ID: "balancia",
  OIDC_CLIENT_SECRET: "a-client-secret",
} as const;

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });

/** What the provider knows: who is signed in there, and what it was asked. */
const provider = {
  subject: "",
  email: "",
  emailVerified: true,
  nonce: "",
  challenge: "",
  down: false,
};

const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

function idToken(): string {
  const now = Math.floor(Date.now() / 1000);
  const input = `${encode({ alg: "RS256", kid: "k1" })}.${encode({
    iss: ISSUER,
    aud: OIDC.OIDC_CLIENT_ID,
    sub: provider.subject,
    iat: now,
    exp: now + 300,
    nonce: provider.nonce,
    email: provider.email,
    email_verified: provider.emailVerified,
    name: "Ada Lovelace",
  })}`;
  const signature = sign("sha256", Buffer.from(input), keys.privateKey);
  return `${input}.${signature.toString("base64url")}`;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

const fakeProvider: typeof fetch = async (input, init) => {
  const url = String(input);
  if (provider.down) throw new TypeError("connect ECONNREFUSED");
  if (url === `${ISSUER}/.well-known/openid-configuration`) {
    return json({
      issuer: ISSUER,
      authorization_endpoint: `${ISSUER}/authorize`,
      token_endpoint: `${ISSUER}/token`,
      jwks_uri: `${ISSUER}/jwks`,
    });
  }
  if (url === `${ISSUER}/jwks`) {
    return json({
      keys: [{ ...keys.publicKey.export({ format: "jwk" }), kid: "k1" }],
    });
  }
  const body = new URLSearchParams(String(init?.body));
  const verifier = body.get("code_verifier") ?? "";
  return challengeFor(verifier) === provider.challenge
    ? json({ id_token: idToken() })
    : json({ error: "invalid_grant" }, 400);
};

const PROTECTED = ["APP_URL"] as const;
const before = new Map(PROTECTED.map((key) => [key, process.env[key]]));

beforeEach(() => {
  Object.assign(process.env, OIDC, { APP_URL: "http://localhost:3000" });
  resetEnvCache();
  resetOidcCaches();
  browser.jar.clear();
  browser.options.clear();
  provider.subject = randomUUID();
  provider.email = `holder-${randomUUID()}@example.test`;
  provider.emailVerified = true;
  provider.down = false;
  vi.stubGlobal("fetch", fakeProvider);
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const key of Object.keys(OIDC)) delete process.env[key];
  for (const [key, value] of before) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetEnvCache();
});

/** Presses the button; answers with what the provider would send back. */
async function begin(
  query = "",
  headers: Record<string, string> = {},
): Promise<{ state: string; code: string }> {
  const response = await start(
    new Request(`http://localhost:3000/api/auth/oidc/start${query}`, {
      headers,
    }),
  );
  const asked = new URL(response.headers.get("location")!);
  provider.nonce = asked.searchParams.get("nonce")!;
  provider.challenge = asked.searchParams.get("code_challenge")!;
  return { state: asked.searchParams.get("state")!, code: "a-code" };
}

async function comeBack(params: Record<string, string>): Promise<URL> {
  const address = new URL("http://localhost:3000/api/auth/oidc/callback");
  address.search = new URLSearchParams(params).toString();
  const response = await callback(new Request(address));
  return new URL(response.headers.get("location")!);
}

const signedInAs = async () => {
  const session = await resolveSession(browser.jar.get(SESSION_COOKIE_NAME));
  return session?.email ?? null;
};

describe("signing in", () => {
  it("goes out with a Lax cookie and comes back signed in", async () => {
    const answer = await begin();
    expect(browser.options.get(OIDC_STATE_COOKIE_NAME)).toMatchObject({
      httpOnly: true,
      sameSite: "lax",
      path: "/api/auth/oidc",
    });

    const landed = await comeBack(answer);

    expect(landed.href).toBe("http://localhost:3000/dashboard");
    expect(await signedInAs()).toBe(provider.email);
    expect(browser.jar.has(OIDC_STATE_COOKIE_NAME)).toBe(false);
  });

  it("goes where the sign-in page was going", async () => {
    const next = "/sign-in/app?challenge=abc&state=def";
    const landed = await comeBack(
      await begin(`?next=${encodeURIComponent(next)}`),
    );
    expect(landed.pathname + landed.search).toBe(next);
  });

  it.each([
    ["another state", { state: "another" }],
    ["no state", { state: "" }],
    ["an issuer that is not the provider's", { iss: "https://evil.example" }],
  ])("refuses a return with %s", async (_what, change) => {
    const landed = await comeBack({ ...(await begin()), ...change });

    expect(landed.pathname).toBe("/sign-in");
    expect(landed.searchParams.get("error")).toMatch(
      /^(oidcExpired|oidcFailed|generic)$/,
    );
    expect(await signedInAs()).toBeNull();
  });

  it("spends the cookie whatever happens", async () => {
    const answer = await begin();
    await comeBack({ ...answer, state: "another" });

    const landed = await comeBack(answer);

    expect(landed.searchParams.get("error")).toBe("oidcExpired");
    expect(await signedInAs()).toBeNull();
  });

  it("refuses a return nobody started", async () => {
    const landed = await comeBack({ state: "s", code: "c" });
    expect(landed.searchParams.get("error")).toBe("oidcExpired");
  });

  it("says nothing when the person said no at the provider", async () => {
    const { state } = await begin();
    const landed = await comeBack({ state, error: "access_denied" });
    expect(landed.href).toBe("http://localhost:3000/sign-in");
  });

  it("says why an unverified address is turned away", async () => {
    await createTestUser({ email: provider.email });
    provider.emailVerified = false;

    const landed = await comeBack(await begin());

    expect(landed.searchParams.get("error")).toBe("oidcEmailTaken");
    expect(await signedInAs()).toBeNull();
  });

  it("goes back to the sign-in page when the provider is down", async () => {
    provider.down = true;
    const response = await start(
      new Request("http://localhost:3000/api/auth/oidc/start"),
    );
    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/sign-in?error=oidcFailed",
    );
  });

  it("does nothing on an instance without single sign-on", async () => {
    delete process.env.OIDC_ISSUER;
    delete process.env.OIDC_CLIENT_ID;
    delete process.env.OIDC_CLIENT_SECRET;
    resetEnvCache();

    const out = await start(
      new Request("http://localhost:3000/api/auth/oidc/start"),
    );
    expect(out.headers.get("location")).toBe("http://localhost:3000/sign-in");
    const back = await comeBack({ state: "s", code: "c" });
    expect(back.pathname).toBe("/sign-in");
  });
});

describe("linking from the security page", () => {
  async function signedIn() {
    const user = await createTestUser();
    const session = await createSession(user.userId);
    browser.jar.set(SESSION_COOKIE_NAME, session.token);
    return { user, session };
  }

  it("links the account whose session asked", async () => {
    const { user } = await signedIn();
    provider.emailVerified = false;

    const landed = await comeBack(await begin());

    expect(landed.pathname + landed.search).toBe(
      "/settings/security?linked=oidc",
    );
    expect(await getLinkedOidcIdentity(user.userId)).not.toBeNull();
  });

  it.each([
    [
      "that session signed out",
      async (token: string) => {
        await revokeSession(token);
        browser.jar.delete(SESSION_COOKIE_NAME);
      },
    ],
    [
      "somebody else signed in meanwhile",
      async () => {
        await signedIn();
      },
    ],
    [
      "the account was disabled",
      async (_token: string, userId: string) => {
        await getDb()
          .update(users)
          .set({ disabledAt: new Date() })
          .where(eq(users.id, userId));
      },
    ],
  ])("links nothing once %s", async (_what, happens) => {
    const { user, session } = await signedIn();
    const answer = await begin();

    await happens(session.token, user.userId);
    const landed = await comeBack(answer);

    expect(landed.searchParams.get("error")).toBe("oidcExpired");
    expect(await getLinkedOidcIdentity(user.userId)).toBeNull();
  });

  it("is not something another site can start", async () => {
    await signedIn();

    const response = await start(
      new Request("http://localhost:3000/api/auth/oidc/start", {
        headers: { "sec-fetch-site": "cross-site" },
      }),
    );

    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/settings/security",
    );
    expect(browser.jar.has(OIDC_STATE_COOKIE_NAME)).toBe(false);
  });
});
