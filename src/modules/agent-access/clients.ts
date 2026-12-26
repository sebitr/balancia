import "server-only";
import { and, asc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { getEnv } from "@/lib/env";
import { getDb, onlyRow, type Database } from "@/lib/db/client";
import { agentClients, agentGrants } from "@/lib/db/schema";
import { logger } from "@/lib/logger";
import { consumeRateLimit } from "@/lib/security/rate-limit";
import {
  checkClientIdUrl,
  ClientMetadataCache,
  isClientMetadataUrl,
  readDocumentResponse,
  type ClientMetadata,
} from "./client-metadata";
import {
  fetchClientMetadataDocument,
  MetadataFetchError,
  type ClientMetadataFetcher,
} from "./client-metadata-fetch";
import { sanitizeClientName } from "./client-name";
import {
  MAX_UNUSED_CLIENTS,
  REDIRECT_URIS_MAX,
  UNUSED_CLIENT_TTL_SECONDS,
} from "./constants";
import { OAuthError } from "./errors";
import { checkRedirectUri } from "./redirect-uri";

/**
 * Applications that registered themselves (RFC 7591).
 *
 * Registration is open to anybody who can reach the server, by design: a
 * connector added by its address has never met this instance, so there is no
 * one to have given it an identity beforehand. That makes the row it leaves
 * worth almost nothing on its own — it grants no access, and the consent screen
 * says plainly what was claimed and where the answer would go — and makes
 * everything stored here untrusted text that a person will later read.
 *
 * The other way in, at the bottom of this file, is a `client_id` that is an
 * HTTPS address (a Client ID Metadata Document): nothing is registered, the
 * document at that address says what a registration would have, and the host
 * serving it is the one thing about the application that has been checked.
 */

export interface RegisteredClient {
  /** The row's id: the `client_id` of a registered client. */
  readonly id: string;
  readonly name: string;
  readonly redirectUris: readonly string[];
  readonly createdAt: Date;
  /** The metadata document's address, for a client identified by one. */
  readonly metadataUrl: string | null;
}

const registrationSchema = z.object({
  client_name: z.unknown().optional(),
  redirect_uris: z.array(z.unknown()).min(1).max(REDIRECT_URIS_MAX),
});

/**
 * Validates a registration request and stores it.
 *
 * Fields this server has no use for — `grant_types`, `scope`, `logo_uri`,
 * `token_endpoint_auth_method` and the rest — are ignored rather than refused,
 * and the response says what the client actually got. RFC 7591 §3.2.1 allows
 * exactly that, and it is what lets a client that asks for more than a public
 * PKCE client can have register at all.
 */
export async function registerClient(
  body: unknown,
  options: { db?: Database; now?: Date } = {},
): Promise<RegisteredClient> {
  const parsed = registrationSchema.safeParse(body);
  if (!parsed.success) {
    throw new OAuthError(
      "invalid_client_metadata",
      "redirect_uris must list between 1 and 5 addresses.",
    );
  }

  const redirectUris: string[] = [];
  for (const candidate of parsed.data.redirect_uris) {
    const check = checkRedirectUri(candidate);
    if (!check.ok) {
      throw new OAuthError("invalid_redirect_uri", check.reason);
    }
    redirectUris.push(candidate as string);
  }

  const db = options.db ?? getDb();
  const rows = await db
    .insert(agentClients)
    .values({
      name: sanitizeClientName(parsed.data.client_name),
      redirectUris: [...new Set(redirectUris)],
      createdAt: options.now ?? new Date(),
    })
    .returning();
  const client = toClient(onlyRow(rows, "the client insert"));
  await capUnusedClients({ db });
  return client;
}

/**
 * Keeps the registrations nobody has allowed to the newest `MAX_UNUSED_CLIENTS`.
 *
 * Registration is open to anybody, so something has to stop the table being
 * filled, and the first answer — a ceiling on registrations per hour across the
 * instance — is a way to switch the whole feature off from outside: whoever
 * spends the allowance, from a handful of addresses, stops every real person
 * connecting anything until the hour turns. This bounds the same thing without
 * refusing anybody. The oldest unused registration is dropped to make room, which
 * costs a person nothing unless they were slower than a flood, and then costs
 * them one more attempt.
 *
 * A client that has ever been allowed, or holds a grant, is never dropped here.
 */
export async function capUnusedClients(
  options: { db?: Database } = {},
): Promise<number> {
  const db = options.db ?? getDb();
  const unused = and(
    isNull(agentClients.lastUsedAt),
    sql`NOT EXISTS (SELECT 1 FROM ${agentGrants} WHERE ${agentGrants.clientId} = ${agentClients.id})`,
  );
  const [counted] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(agentClients)
    .where(unused);
  const excess = (counted?.n ?? 0) - MAX_UNUSED_CLIENTS;
  if (excess <= 0) return 0;

  const oldest = await db
    .select({ id: agentClients.id })
    .from(agentClients)
    .where(unused)
    .orderBy(asc(agentClients.createdAt))
    .limit(excess);
  const removed = await db
    .delete(agentClients)
    .where(
      inArray(
        agentClients.id,
        oldest.map((row) => row.id),
      ),
    )
    .returning({ id: agentClients.id });
  return removed.length;
}

const uuidSchema = z.uuid();

/** A registered client, or null — including for an id that is not a UUID. */
export async function getClient(
  id: string,
  options: { db?: Database } = {},
): Promise<RegisteredClient | null> {
  // PostgreSQL throws on a malformed UUID before it consults any row.
  if (!uuidSchema.safeParse(id).success) return null;
  const db = options.db ?? getDb();
  const [row] = await db
    .select()
    .from(agentClients)
    .where(eq(agentClients.id, id))
    .limit(1);
  return row ? toClient(row) : null;
}

/** Records that a person allowed this client. */
export async function touchClient(
  id: string,
  options: { db?: Database; now?: Date } = {},
): Promise<void> {
  const db = options.db ?? getDb();
  await db
    .update(agentClients)
    .set({ lastUsedAt: options.now ?? new Date() })
    .where(eq(agentClients.id, id));
}

/**
 * Removes registrations nobody came of.
 *
 * Unauthenticated, so they accumulate: every connector add registers afresh,
 * and so does anything that merely probes the endpoint. A client no person ever
 * allowed, and that holds no grant, has done nothing and will do nothing — its
 * owner would register again.
 */
export async function pruneUnusedClients(
  options: { db?: Database; now?: Date } = {},
): Promise<number> {
  const db = options.db ?? getDb();
  const cutoff = new Date(
    (options.now ?? new Date()).getTime() - UNUSED_CLIENT_TTL_SECONDS * 1000,
  );
  const removed = await db
    .delete(agentClients)
    .where(
      and(
        isNull(agentClients.lastUsedAt),
        lt(agentClients.createdAt, cutoff),
        sql`NOT EXISTS (SELECT 1 FROM ${agentGrants} WHERE ${agentGrants.clientId} = ${agentClients.id})`,
      ),
    )
    .returning({ id: agentClients.id });
  return removed.length;
}

function toClient(row: typeof agentClients.$inferSelect): RegisteredClient {
  return {
    id: row.id,
    name: row.name,
    redirectUris: row.redirectUris,
    createdAt: row.createdAt,
    metadataUrl: row.metadataUrl,
  };
}

/* -------------------- Client ID Metadata Documents -------------------- */

/**
 * Why a metadata document could not be used. The authorization screen turns
 * every one of these into the same sentence for the person; the kind is for
 * the log.
 */
export class ClientMetadataError extends Error {
  readonly kind: "invalid" | "blocked" | "unreachable" | "rateLimited";
  constructor(
    kind: "invalid" | "blocked" | "unreachable" | "rateLimited",
    message: string,
  ) {
    super(message);
    this.name = "ClientMetadataError";
    this.kind = kind;
  }
}

const metadataCache = new ClientMetadataCache();

/** Forgets every cached document. For tests, which share one process. */
export function clearClientMetadataCache(): void {
  metadataCache.clear();
}

export interface MetadataOptions {
  readonly now?: Date;
  /** Replaces the network. Tests pass one; nothing else should. */
  readonly fetcher?: ClientMetadataFetcher;
  /**
   * Whose budget a fetch is charged to — the requesting address. Absent, a
   * fetch is not rate limited, which is only right for a caller that is not
   * reachable by a stranger.
   */
  readonly limitKey?: string;
  /**
   * Whether an address may stand for a `client_id`. Absent, the instance's
   * `AGENT_CLIENT_METADATA_DOCUMENTS`. Tests pass one.
   */
  readonly metadataDocuments?: boolean;
}

/**
 * The metadata document at `clientId`, from the cache or freshly fetched.
 *
 * A fresh cached copy is used as it is. Otherwise the document is fetched,
 * and a valid one replaces the cached copy — which is how a document its owner
 * changed takes effect: on the first fetch after the old copy's lifetime. A
 * fetch that fails for a transient reason falls back to the stale copy, if
 * there is one; a fetch that finds the document gone or invalid drops it.
 *
 * Throws `ClientMetadataError`.
 */
export async function loadClientMetadata(
  clientId: string,
  origin: string,
  options: MetadataOptions = {},
): Promise<ClientMetadata> {
  // Every path to a fetch passes here, so the switch is also held here: a
  // caller that skipped `resolveClient` still cannot make a request.
  if (!(options.metadataDocuments ?? getEnv().agentClientMetadataEnabled)) {
    throw new ClientMetadataError(
      "invalid",
      "Client metadata documents are switched off on this server.",
    );
  }
  const address = checkClientIdUrl(clientId, origin);
  if (!address.ok) throw new ClientMetadataError("invalid", address.reason);

  const now = options.now ?? new Date();
  const cached = metadataCache.get(clientId, now);
  if (cached?.fresh) return cached.metadata;

  if (options.limitKey !== undefined) {
    const limit = await consumeRateLimit(
      "agentClientMetadata",
      options.limitKey,
    );
    if (!limit.allowed) {
      if (cached) return cached.metadata;
      throw new ClientMetadataError(
        "rateLimited",
        "Too many client documents fetched from this address.",
      );
    }
  }

  const fetcher = options.fetcher ?? fetchClientMetadataDocument;
  const fallBack = (error: ClientMetadataError): ClientMetadata => {
    if (cached && error.kind === "unreachable") {
      logger.warn(
        { err: error, clientId },
        "client metadata refetch failed; using the cached copy",
      );
      return cached.metadata;
    }
    metadataCache.delete(clientId);
    throw error;
  };

  let read: ReturnType<typeof readDocumentResponse>;
  try {
    read = readDocumentResponse(await fetcher(clientId), clientId);
  } catch (error) {
    if (error instanceof MetadataFetchError) {
      return fallBack(
        new ClientMetadataError(
          error.kind === "transient"
            ? "unreachable"
            : error.kind === "blocked"
              ? "blocked"
              : "invalid",
          error.message,
        ),
      );
    }
    throw error;
  }
  if (!read.ok) {
    return fallBack(
      new ClientMetadataError(
        read.kind === "transient" ? "unreachable" : "invalid",
        read.reason,
      ),
    );
  }
  metadataCache.set(read.metadata, read.lifetimeSeconds, now);
  return read.metadata;
}

/** An application as the authorization screen sees it, however it identified itself. */
export interface ResolvedClient {
  /** As the application names itself: a registration's UUID, or a document's address. */
  readonly clientId: string;
  readonly name: string;
  readonly redirectUris: readonly string[];
  /**
   * The host that serves the application's metadata document — the one thing
   * about it Balancia has checked. Null for a registered client, of which
   * nothing has been.
   */
  readonly verifiedHost: string | null;
}

/**
 * The application a `client_id` names, for the authorization screen and its
 * answer: a registration from the table, or a metadata document from its
 * address. Null for a registration that does not exist; a document that
 * cannot be used throws `ClientMetadataError`.
 *
 * Writes nothing. A document's client gets its row when a person allows it
 * (`storeMetadataClient`), so a link opened and abandoned leaves no trace in
 * the table.
 */
export async function resolveClient(
  clientId: string,
  origin: string,
  options: MetadataOptions & { db?: Database } = {},
): Promise<ResolvedClient | null> {
  if (isClientMetadataUrl(clientId)) {
    // Switched off: an address is an unknown client, as it was before the
    // feature existed, and nothing is fetched on its say-so.
    const allowed =
      options.metadataDocuments ?? getEnv().agentClientMetadataEnabled;
    if (!allowed) return null;
    const metadata = await loadClientMetadata(clientId, origin, options);
    return {
      clientId,
      name: metadata.name,
      redirectUris: metadata.redirectUris,
      verifiedHost: metadata.host,
    };
  }
  const client = await getClient(clientId, options);
  return client
    ? {
        clientId: client.id,
        name: client.name,
        redirectUris: client.redirectUris,
        verifiedHost: null,
      }
    : null;
}

/**
 * The row a metadata document's client is kept as, made or refreshed now that
 * a person has allowed it; returns its id.
 *
 * One row per address, whoever allowed it, so Settings, grants and revocation
 * all find the application under one id. Its name and addresses are rewritten
 * from the document every time, and `last_used_at` stamped, which also keeps
 * it out of the sweeps of registrations nobody allowed.
 */
export async function storeMetadataClient(
  metadata: Pick<ClientMetadata, "clientId" | "name" | "redirectUris">,
  options: { db?: Database; now?: Date } = {},
): Promise<string> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const rows = await db
    .insert(agentClients)
    .values({
      name: metadata.name,
      redirectUris: [...metadata.redirectUris],
      metadataUrl: metadata.clientId,
      createdAt: now,
      lastUsedAt: now,
    })
    .onConflictDoUpdate({
      target: agentClients.metadataUrl,
      set: {
        name: metadata.name,
        redirectUris: [...metadata.redirectUris],
        lastUsedAt: now,
      },
    })
    .returning({ id: agentClients.id });
  return onlyRow(rows, "the client upsert").id;
}

/**
 * The stored client a `client_id` names at the token and revocation
 * endpoints: a registration by its UUID, a metadata document's client by its
 * address. Nothing is fetched here — a document's client that has no row was
 * never allowed by anybody, and has no code or token to present.
 */
export async function findStoredClient(
  clientId: string,
  options: { db?: Database } = {},
): Promise<RegisteredClient | null> {
  if (!isClientMetadataUrl(clientId)) return getClient(clientId, options);
  // No stored address holds a NUL, and PostgreSQL throws on being asked.
  if (clientId.includes("\0")) return null;
  const db = options.db ?? getDb();
  const [row] = await db
    .select()
    .from(agentClients)
    .where(eq(agentClients.metadataUrl, clientId))
    .limit(1);
  return row ? toClient(row) : null;
}
