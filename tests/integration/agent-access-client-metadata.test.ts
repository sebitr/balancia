import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { IntlMessageFormat } from "intl-messageformat";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import { agentClients, agentCodes, agentGrants } from "@/lib/db/schema";
import type { UserActor } from "@/lib/security/authorization";
import type { FetchedDocument } from "@/modules/agent-access/client-metadata";
import { sealConsent } from "@/modules/agent-access/consent-token";
import { challengeFor } from "@/modules/agent-access/pkce";
import { createTestUser } from "../helpers/factories";
import en from "../../messages/en.json";

/**
 * A client identified by a Client ID Metadata Document, from the link a person
 * opens to a tool call on `/mcp`, through the same doors a registered client
 * uses: the authorization request, the consent decision, the token endpoint,
 * `/mcp`, refresh, Settings and revocation.
 *
 * The network is replaced: `fetchClientMetadataDocument` answers with whatever
 * document the test has published at an address, and counts how often it was
 * asked. Nothing here leaves the machine. The guard on the real fetch is in
 * `outbound-guard.test.ts` and `client-metadata-fetch.test.ts`.
 */

vi.mock("next-intl/server", () => ({
  getLocale: async () => "en",
  getTranslations: async (namespace: string) => {
    const messages = (en as unknown as Record<string, Record<string, string>>)[
      namespace
    ];
    return (key: string, values?: Record<string, unknown>) =>
      new IntlMessageFormat(messages[key] ?? key, "en").format(
        values,
      ) as string;
  },
}));

vi.mock("@/i18n/preferences", async () => {
  const { createDateFormatter } = await import("@/i18n/format");
  return {
    getDateFormatter: async () =>
      createDateFormatter({
        dateFormat: "auto",
        formatLocale: "en",
        timeZone: "UTC",
      }),
  };
});

const cookieActor = vi.hoisted(() => ({ value: null as UserActor | null }));
vi.mock("@/lib/security/actor", () => ({
  getCurrentUser: async () => cookieActor.value,
  getCurrentActor: async () => cookieActor.value,
  getClientIp: async () => "203.0.113.7",
}));

/** What each address serves, and how often it was asked. */
const web = vi.hoisted(() => ({
  documents: new Map<string, FetchedDocument | Error>(),
  fetched: [] as string[],
}));
vi.mock("@/modules/agent-access/client-metadata-fetch", async (original) => {
  const actual =
    await original<
      typeof import("@/modules/agent-access/client-metadata-fetch")
    >();
  return {
    ...actual,
    fetchClientMetadataDocument: async (url: string) => {
      web.fetched.push(url);
      const answer = web.documents.get(url);
      if (answer instanceof Error) throw answer;
      if (!answer) {
        return {
          status: 404,
          contentType: "text/html",
          contentEncoding: null,
          cacheControl: null,
          body: "not found",
        };
      }
      return answer;
    },
  };
});

const mcp = await import("@/app/mcp/route");
const tokenRoute = await import("@/app/oauth/token/route");
const revokeRoute = await import("@/app/oauth/revoke/route");
const decisionRoute =
  await import("@/app/(auth)/oauth/authorize/decision/route");
const { parseAuthorizationRequest } =
  await import("@/modules/agent-access/authorization");
const {
  clearClientMetadataCache,
  capUnusedClients,
  loadClientMetadata,
  pruneUnusedClients,
  registerClient,
} = await import("@/modules/agent-access/clients");
const { listConnections, resolveAccessToken } =
  await import("@/modules/agent-access/grants");
const { MetadataFetchError } =
  await import("@/modules/agent-access/client-metadata-fetch");

const ORIGIN = "http://localhost:3000";
const CLIENT_ID = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";

function publish(
  url: string,
  document: Record<string, unknown>,
  cacheControl: string | null = "max-age=3600",
) {
  web.documents.set(url, {
    status: 200,
    contentType: "application/json",
    contentEncoding: null,
    cacheControl,
    body: JSON.stringify(document),
  });
}

function claude(overrides: Record<string, unknown> = {}) {
  return {
    client_id: CLIENT_ID,
    client_name: "Claude",
    redirect_uris: [REDIRECT],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    ...overrides,
  };
}

beforeEach(() => {
  cookieActor.value = null;
  web.documents.clear();
  web.fetched.length = 0;
  clearClientMetadataCache();
  publish(CLIENT_ID, claude());
});

function authorizeQuery(challenge: string, extra: Record<string, string> = {}) {
  return new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "st8",
    ...extra,
  });
}

function form(path: string, fields: Record<string, string>): Request {
  return new Request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
  });
}

/** The code on the page the decision answers with. */
async function codeFrom(response: Response): Promise<URL> {
  expect(response.status).toBe(200);
  const html = await response.text();
  const refresh = /<meta http-equiv="refresh" content="0;url=([^"]+)">/.exec(
    html,
  );
  expect(refresh).not.toBeNull();
  return new URL(refresh![1]!.replaceAll("&amp;", "&"));
}

/**
 * A person opens the link, reads the screen, and presses Allow — through the
 * parser the page uses and the route the form posts to.
 */
async function allow(person: UserActor) {
  const verifier = randomBytes(32).toString("base64url");
  const parsed = await parseAuthorizationRequest(
    authorizeQuery(challengeFor(verifier)),
    ORIGIN,
    { limitKey: "203.0.113.7" },
  );
  if (parsed.kind !== "ok") throw new Error(`unexpected ${parsed.kind}`);

  cookieActor.value = person;
  const response = await decisionRoute.POST(
    form("/oauth/authorize/decision", {
      request: sealConsent({
        u: person.userId,
        c: parsed.request.clientId,
        r: parsed.request.redirectUri,
        h: parsed.request.codeChallenge,
        s: "st8",
        m: parsed.request.maxScope,
      }),
      decision: "allow",
      scope: "write",
      group: "all",
    }),
  );
  const location = await codeFrom(response);
  return { parsed: parsed.request, verifier, location };
}

async function exchange(code: string, verifier: string) {
  return tokenRoute.POST(
    form("/oauth/token", {
      grant_type: "authorization_code",
      code,
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
      resource: `${ORIGIN}/mcp`,
    }),
  );
}

async function toolsList(token: string): Promise<Response> {
  return mcp.POST(
    new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    }),
  );
}

describe("with metadata documents switched off", () => {
  it("refuses an address as a client_id like an unknown client, and fetches nothing", async () => {
    const parsed = await parseAuthorizationRequest(
      authorizeQuery(challengeFor(randomBytes(32).toString("base64url"))),
      ORIGIN,
      { limitKey: "203.0.113.7", metadataDocuments: false },
    );
    expect(parsed).toEqual({ kind: "untrusted", reason: "unknownClient" });
    expect(web.fetched).toEqual([]);
  });

  it("refuses to load a document even when asked to directly", async () => {
    await expect(
      loadClientMetadata(CLIENT_ID, ORIGIN, { metadataDocuments: false }),
    ).rejects.toMatchObject({ kind: "invalid" });
    expect(web.fetched).toEqual([]);
  });

  it("still lets a registered client through", async () => {
    const registered = await registerClient({ redirect_uris: [REDIRECT] });
    const parsed = await parseAuthorizationRequest(
      authorizeQuery(challengeFor(randomBytes(32).toString("base64url")), {
        client_id: registered.id,
      }),
      ORIGIN,
      { metadataDocuments: false },
    );
    expect(parsed.kind).toBe("ok");
    expect(web.fetched).toEqual([]);
  });
});

describe("a client identified by a metadata document", () => {
  it("connects end to end: authorize, consent, token, /mcp, refresh, revoke", async () => {
    const ada = await createTestUser({ name: "Ada" });
    const { parsed, verifier, location } = await allow(ada);

    // The screen is told which host was checked; the name is the document's.
    expect(parsed.clientId).toBe(CLIENT_ID);
    expect(parsed.clientName).toBe("Claude");
    expect(parsed.clientHost).toBe("claude.ai");

    expect(location.origin + location.pathname).toBe(REDIRECT);
    expect(location.searchParams.get("state")).toBe("st8");
    expect(location.searchParams.get("iss")).toBe(ORIGIN);
    const code = location.searchParams.get("code")!;

    const issued = await exchange(code, verifier);
    expect(issued.status).toBe(200);
    const tokens = (await issued.json()) as {
      access_token: string;
      refresh_token: string;
    };
    expect(tokens.access_token).toMatch(/^bla_/);

    const listed = await toolsList(tokens.access_token);
    expect(listed.status).toBe(200);
    expect(await listed.text()).toContain("balancia_list_groups");
    expect((await resolveAccessToken(tokens.access_token))?.clientName).toBe(
      "Claude",
    );

    const refreshed = await tokenRoute.POST(
      form("/oauth/token", {
        grant_type: "refresh_token",
        refresh_token: tokens.refresh_token,
        client_id: CLIENT_ID,
      }),
    );
    expect(refreshed.status).toBe(200);
    const next = (await refreshed.json()) as { access_token: string };

    // Settings lists it under the host that was checked.
    const [connection] = await listConnections(ada.userId);
    expect(connection).toMatchObject({
      clientName: "Claude",
      clientHost: "claude.ai",
    });

    const revoked = await revokeRoute.POST(
      form("/oauth/revoke", { token: next.access_token, client_id: CLIENT_ID }),
    );
    expect(revoked.status).toBe(200);
    expect((await toolsList(next.access_token)).status).toBe(401);
    expect(await listConnections(ada.userId)).toEqual([]);

    // One fetch for the whole of it: the screen's, cached for the rest.
    expect(web.fetched).toEqual([CLIENT_ID]);
  });

  it("is kept as one row, written when somebody allows it, that the sweeps leave alone", async () => {
    const ada = await createTestUser({ name: "Ada" });
    const ben = await createTestUser({ name: "Ben" });

    // Reading the request writes nothing.
    await parseAuthorizationRequest(
      authorizeQuery(challengeFor(randomBytes(32).toString("base64url"))),
      ORIGIN,
    );
    expect(await getDb().select().from(agentClients)).toEqual([]);

    await allow(ada);
    await allow(ben);
    const rows = await getDb().select().from(agentClients);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      metadataUrl: CLIENT_ID,
      name: "Claude",
      redirectUris: [REDIRECT],
    });
    expect(rows[0]!.lastUsedAt).not.toBeNull();

    const later = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    expect(await pruneUnusedClients({ now: later })).toBe(0);
    expect(await capUnusedClients()).toBe(0);
    const codes = await getDb()
      .select({ clientId: agentCodes.clientId })
      .from(agentCodes);
    expect(codes.map((c) => c.clientId)).toEqual([rows[0]!.id, rows[0]!.id]);
  });

  it("takes a changed document at the next fetch, for the name and for where codes may go", async () => {
    const ada = await createTestUser({ name: "Ada" });
    publish(CLIENT_ID, claude(), "max-age=60");
    await allow(ada);

    const moved = "https://claude.ai/api/mcp/new_callback";
    publish(
      CLIENT_ID,
      claude({ client_name: "Claude (new)", redirect_uris: [moved] }),
      "max-age=60",
    );
    // Still within the old copy's lifetime: the old copy stands.
    const cached = await parseAuthorizationRequest(
      authorizeQuery(challengeFor(randomBytes(32).toString("base64url"))),
      ORIGIN,
    );
    expect(cached.kind).toBe("ok");

    // Past it, the new document decides, and the old address is refused.
    const later = new Date(Date.now() + 61_000);
    const old = await parseAuthorizationRequest(
      authorizeQuery(challengeFor(randomBytes(32).toString("base64url"))),
      ORIGIN,
      { now: later },
    );
    expect(old).toEqual({ kind: "untrusted", reason: "badRedirect" });
    const fresh = await parseAuthorizationRequest(
      authorizeQuery(challengeFor(randomBytes(32).toString("base64url")), {
        redirect_uri: moved,
      }),
      ORIGIN,
      { now: later },
    );
    expect(fresh.kind === "ok" && fresh.request.clientName).toBe(
      "Claude (new)",
    );
    expect(web.fetched).toEqual([CLIENT_ID, CLIENT_ID]);
  });

  it("is untrusted when its document cannot be read, and nothing is redirected", async () => {
    const challenge = challengeFor(randomBytes(32).toString("base64url"));
    const cases: [string, FetchedDocument | Error][] = [
      [
        "a redirect",
        {
          status: 302,
          contentType: null,
          contentEncoding: null,
          cacheControl: null,
          body: "",
        },
      ],
      [
        "a page that is not JSON",
        {
          status: 200,
          contentType: "text/html",
          contentEncoding: null,
          cacheControl: null,
          body: "<html>",
        },
      ],
      ["a host inside the network", new MetadataFetchError("blocked", "no")],
      ["a server that is down", new MetadataFetchError("transient", "down")],
      ["a document too large", new MetadataFetchError("tooLarge", "big")],
    ];
    for (const [, answer] of cases) {
      clearClientMetadataCache();
      web.documents.set(CLIENT_ID, answer);
      expect(
        await parseAuthorizationRequest(authorizeQuery(challenge), ORIGIN),
      ).toEqual({ kind: "untrusted", reason: "clientMetadata" });
    }

    for (const document of [
      claude({ client_id: "https://evil.example/client" }),
      claude({ token_endpoint_auth_method: "client_secret_basic" }),
      claude({ redirect_uris: ["javascript:alert(1)"] }),
      claude({ grant_types: ["client_credentials"] }),
    ]) {
      clearClientMetadataCache();
      publish(CLIENT_ID, document);
      expect(
        await parseAuthorizationRequest(authorizeQuery(challenge), ORIGIN),
      ).toEqual({ kind: "untrusted", reason: "clientMetadata" });
    }
    expect(await getDb().select().from(agentClients)).toEqual([]);
  });

  it("is never fetched from an address that breaks the rules", async () => {
    const challenge = challengeFor(randomBytes(32).toString("base64url"));
    for (const clientId of [
      "https://127.0.0.1/client",
      "https://2130706433/client",
      "https://localhost/client",
      "https://claude.ai/",
      "https://claude.ai/client?x=1",
      "https://Claude.ai/client",
      `${ORIGIN.replace("http:", "https:")}/client`,
    ]) {
      expect(
        await parseAuthorizationRequest(
          authorizeQuery(challenge, { client_id: clientId }),
          ORIGIN,
        ),
      ).toEqual({ kind: "untrusted", reason: "clientMetadata" });
    }
    expect(web.fetched).toEqual([]);
  });

  it("uses the last good document when fetching it again fails for a while", async () => {
    publish(CLIENT_ID, claude(), "max-age=60");
    const challenge = challengeFor(randomBytes(32).toString("base64url"));
    expect(
      (await parseAuthorizationRequest(authorizeQuery(challenge), ORIGIN)).kind,
    ).toBe("ok");

    const later = new Date(Date.now() + 120_000);
    web.documents.set(CLIENT_ID, new MetadataFetchError("transient", "down"));
    expect(
      (
        await parseAuthorizationRequest(authorizeQuery(challenge), ORIGIN, {
          now: later,
        })
      ).kind,
    ).toBe("ok");

    // A document that is gone is gone at once.
    web.documents.delete(CLIENT_ID);
    expect(
      await parseAuthorizationRequest(authorizeQuery(challenge), ORIGIN, {
        now: later,
      }),
    ).toEqual({ kind: "untrusted", reason: "clientMetadata" });
  });

  it("charges each fetch to the requester, and refuses past the limit", async () => {
    const challenge = challengeFor(randomBytes(32).toString("base64url"));
    let refused = 0;
    for (let i = 0; i < 25; i++) {
      const clientId = `https://tools${i}.example/client`;
      publish(clientId, claude({ client_id: clientId }));
      const parsed = await parseAuthorizationRequest(
        authorizeQuery(challenge, { client_id: clientId }),
        ORIGIN,
        { limitKey: "198.51.100.9" },
      );
      if (parsed.kind === "untrusted") refused++;
    }
    expect(web.fetched).toHaveLength(20);
    expect(refused).toBe(5);

    // A cached document costs nothing, so the person connecting Claude is not
    // caught by somebody else's loop.
    const cached = await parseAuthorizationRequest(
      authorizeQuery(challenge, { client_id: "https://tools0.example/client" }),
      ORIGIN,
      { limitKey: "198.51.100.9" },
    );
    expect(cached.kind).toBe("ok");
  });

  it("is unknown at the token endpoint until somebody has allowed it, and nothing is fetched there", async () => {
    const response = await tokenRoute.POST(
      form("/oauth/token", {
        grant_type: "authorization_code",
        code: "A".repeat(43),
        client_id: "https://unknown.example/client",
        redirect_uri: REDIRECT,
        code_verifier: "v".repeat(43),
      }),
    );
    expect(response.status).toBe(401);
    expect((await response.json()).error).toBe("invalid_client");
    expect(web.fetched).toEqual([]);
  });

  it("cannot spend a code issued to it under another client's id, or the other way round", async () => {
    const ada = await createTestUser({ name: "Ada" });
    const { verifier, location } = await allow(ada);
    const code = location.searchParams.get("code")!;

    const [row] = await getDb().select().from(agentClients);
    // The row's UUID is not how this client names itself; the address is.
    // Either one opens the same row, and nothing else does.
    const other = "https://chatgpt.com/oauth/client";
    publish(other, claude({ client_id: other, client_name: "ChatGPT" }));
    const wrong = await tokenRoute.POST(
      form("/oauth/token", {
        grant_type: "authorization_code",
        code,
        client_id: other,
        redirect_uri: REDIRECT,
        code_verifier: verifier,
      }),
    );
    expect(wrong.status).toBe(401);

    const right = await exchange(code, verifier);
    expect(right.status).toBe(200);
    const [grant] = await getDb()
      .select({ clientId: agentGrants.clientId })
      .from(agentGrants)
      .where(eq(agentGrants.clientId, row!.id));
    expect(grant).toBeDefined();
  });

  it("is refused at consent when the document no longer lists the address", async () => {
    const ada = await createTestUser({ name: "Ada" });
    const verifier = randomBytes(32).toString("base64url");
    const parsed = await parseAuthorizationRequest(
      authorizeQuery(challengeFor(verifier)),
      ORIGIN,
    );
    if (parsed.kind !== "ok") throw new Error("setup");

    // Between the screen and the button, the document moved its callback.
    clearClientMetadataCache();
    publish(
      CLIENT_ID,
      claude({ redirect_uris: ["https://claude.ai/elsewhere"] }),
    );
    cookieActor.value = ada;
    const response = await decisionRoute.POST(
      form("/oauth/authorize/decision", {
        request: sealConsent({
          u: ada.userId,
          c: CLIENT_ID,
          r: REDIRECT,
          h: parsed.request.codeChallenge,
          m: "write",
        }),
        decision: "allow",
      }),
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe(
      "/oauth/authorize?problem=expired",
    );
    expect(await getDb().select().from(agentCodes)).toEqual([]);
  });
});
