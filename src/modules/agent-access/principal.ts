import "server-only";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { agentClients, agentGrants, apiTokens, users } from "@/lib/db/schema";
import type { UserActor } from "@/lib/security/authorization";
import { resolveApiToken } from "@/modules/api-tokens/service";
import type { TokenScope } from "@/modules/api-tokens/scope";
import { resolveAccessToken } from "./grants";
import { mcpResourceUrl } from "./metadata";
import { scopeNames } from "./scopes";
import { ACCESS_TOKEN_PREFIX } from "./tokens";

/**
 * Who is on the other end of an MCP request.
 *
 * Two kinds of bearer credential open `/mcp`, and they reach it by different
 * roads. An **OAuth access token** (`bla_…`) is what Claude and ChatGPT end up
 * holding after a person clicked Allow; it lives an hour and is replaced from a
 * refresh token. An **API key** (`blc_…`) is what a person pastes into a client
 * that takes a header — Claude Code, Cursor, a script. Both mean the same thing
 * from here on: a signed-in account, narrowed to read or to read and write,
 * and optionally held to one group. That sameness is the `Principal`.
 *
 * The OAuth token is accepted here and **nowhere else**. The REST API's
 * `apiActor` knows only keys, and `/mcp` is the only door a grant opens —
 * which is what the MCP specification means by a token valid only for its own
 * resource, and what keeps a stolen access token from being replayed against a
 * route that was never meant to see one.
 */
export interface Principal {
  readonly kind: "grant" | "key";
  /** The grant's or the key's id: what a rate limit is keyed by. */
  readonly credentialId: string;
  readonly userId: string;
  readonly email: string;
  readonly name: string;
  readonly scope: TokenScope;
  /** The one group this credential may touch, or null for all of them. */
  readonly groupId: string | null;
  /** What the person would call it: the application's name, or "an API key". */
  readonly label: string;
  readonly expiresAt: Date | null;
}

/** The credential a bearer value names, or null if it names nothing live. */
export async function resolvePrincipal(
  bearer: string,
): Promise<Principal | null> {
  if (bearer.startsWith(ACCESS_TOKEN_PREFIX)) {
    const grant = await resolveAccessToken(bearer);
    return grant
      ? {
          kind: "grant",
          credentialId: grant.grantId,
          userId: grant.userId,
          email: grant.email,
          name: grant.name,
          scope: grant.scope,
          groupId: grant.groupId,
          label: grant.clientName,
          expiresAt: grant.expiresAt,
        }
      : null;
  }

  const key = await resolveApiToken(bearer);
  return key
    ? {
        kind: "key",
        credentialId: key.tokenId,
        userId: key.userId,
        email: key.email,
        name: key.name,
        scope: key.scope,
        groupId: key.groupId,
        label: "API key",
        expiresAt: null,
      }
    : null;
}

/**
 * The credential a signed address was issued to, if it is still the same one.
 *
 * Something minted on a call (`upload-token.ts`) outlives the bearer that made
 * it by minutes, and is presented without one. So when it comes back the
 * credential is looked up again by id: revoked since, or its account disabled,
 * and it names nothing. The scope and the group it is pinned to are read from
 * the row now, not from the address, so a connection narrowed in between is
 * held to what it is today.
 */
export async function resolveLivePrincipal(ref: {
  kind: "grant" | "key";
  credentialId: string;
  userId: string;
}): Promise<Principal | null> {
  const db = getDb();
  if (ref.kind === "grant") {
    const [row] = await db
      .select({
        scope: agentGrants.scope,
        groupId: agentGrants.groupId,
        expiresAt: agentGrants.accessExpiresAt,
        email: users.email,
        name: users.name,
        disabledAt: users.disabledAt,
        clientName: agentClients.name,
      })
      .from(agentGrants)
      .innerJoin(users, eq(users.id, agentGrants.userId))
      .innerJoin(agentClients, eq(agentClients.id, agentGrants.clientId))
      .where(
        and(
          eq(agentGrants.id, ref.credentialId),
          eq(agentGrants.userId, ref.userId),
          isNull(agentGrants.revokedAt),
        ),
      )
      .limit(1);
    if (!row || row.disabledAt !== null) return null;
    return {
      kind: "grant",
      credentialId: ref.credentialId,
      userId: ref.userId,
      email: row.email,
      name: row.name,
      scope: row.scope,
      groupId: row.groupId,
      label: row.clientName,
      expiresAt: row.expiresAt,
    };
  }

  const [row] = await db
    .select({
      scope: apiTokens.scope,
      groupId: apiTokens.groupId,
      email: users.email,
      name: users.name,
      disabledAt: users.disabledAt,
    })
    .from(apiTokens)
    .innerJoin(users, eq(users.id, apiTokens.userId))
    .where(
      and(
        eq(apiTokens.id, ref.credentialId),
        eq(apiTokens.userId, ref.userId),
        isNull(apiTokens.revokedAt),
      ),
    )
    .limit(1);
  if (!row || row.disabledAt !== null) return null;
  return {
    kind: "key",
    credentialId: ref.credentialId,
    userId: ref.userId,
    email: row.email,
    name: row.name,
    scope: row.scope as TokenScope,
    groupId: row.groupId,
    label: "API key",
    expiresAt: null,
  };
}

/**
 * The principal as the SDK carries it from the HTTP gate to a tool.
 *
 * The raw token is deliberately not in it: nothing downstream has any use for
 * the secret, and a value that is never copied cannot be logged by accident.
 */
export function toAuthInfo(principal: Principal, origin: string): AuthInfo {
  return {
    token: "",
    clientId: principal.credentialId,
    scopes: scopeNames(principal.scope),
    ...(principal.expiresAt
      ? { expiresAt: Math.floor(principal.expiresAt.getTime() / 1000) }
      : {}),
    resource: new URL(mcpResourceUrl(origin)),
    extra: { principal },
  };
}

export function principalOf(authInfo: AuthInfo | undefined): Principal | null {
  const candidate = authInfo?.extra?.principal as Principal | undefined;
  return candidate && typeof candidate.userId === "string" ? candidate : null;
}

/**
 * The actor every service call is made as.
 *
 * A user, flagged `viaApiToken` and pinned the way a pinned key is — so
 * `authorizeGroup` holds a one-group credential to its group before it fetches
 * anything, and the few routes that answer a credential with less (the
 * settle-up payout details) answer an agent the same way. The flag's name says
 * "API token" and means "arrived on a bearer credential, not a session".
 */
export function actorOf(principal: Principal): UserActor {
  return {
    kind: "user",
    userId: principal.userId,
    email: principal.email,
    name: principal.name,
    viaApiToken: true,
    // Every credential `/mcp` accepts is an assistant at the other end, an
    // API key pasted into Claude Code or Cursor as much as a grant. The REST
    // API's `apiActor` does not set this: that is the owner's own script.
    viaAssistant: true,
    ...(principal.groupId === null ? {} : { tokenGroupId: principal.groupId }),
  };
}
