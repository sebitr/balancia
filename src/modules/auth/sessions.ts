import "server-only";
import { and, eq, gt, isNull, lt, ne, or, sql } from "drizzle-orm";
import { isAppLocale } from "@/i18n/locales";
import { getDb, rowsAffected, type Database } from "@/lib/db/client";
import { sessions, users } from "@/lib/db/schema";
import {
  generateToken,
  hashToken,
  isWellFormedToken,
} from "@/lib/security/tokens";

/**
 * User sessions.
 *
 * The same design as guest sessions: a 256-bit opaque token in an HttpOnly
 * cookie, of which only the SHA-256 hash is stored. A database leak therefore
 * yields no usable sessions, and there is no signed-payload cookie whose
 * secret could be compromised to mint arbitrary sessions.
 */

export const SESSION_COOKIE_NAME = "balancia_session";

/** Sessions last 30 days from creation. */
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * How stale `lastSeenAt` may get before it is written again. Updating on every
 * request would mean a write per page view for no benefit.
 */
const LAST_SEEN_REFRESH_MS = 60 * 60 * 1000;

export interface SessionUser {
  readonly userId: string;
  readonly email: string;
  readonly name: string;
  readonly emailVerifiedAt: Date | null;
  readonly sessionId: string;
}

export interface CreatedSession {
  /** Raw token for the cookie. Never stored. */
  readonly token: string;
  readonly expiresAt: Date;
  readonly sessionId: string;
}

/** What a sign-in knows about the browser or app it came from. */
export interface SessionContext {
  readonly userAgent?: string | null;
  readonly ipAddress?: string | null;
  /**
   * The language that client is being shown (`resolveRequestLocale`), kept
   * for what is written to this account later with no client to ask. Required,
   * so that a new way in cannot leave it out by forgetting it.
   */
  readonly locale: string | null;
}

/**
 * Signs an account in. Every way in ends here, and nothing else writes to
 * `sessions` — which is what lets it also be the one place that records that
 * somebody got in at all, and in which language.
 *
 * The stamp and the session are one transaction, and the stamp goes first: it
 * takes the lock on the account's row, so a signup trying to reclaim the same
 * row (`reclaimUnclaimedAccount`) either finishes before this starts or waits
 * and then sees an account that has been entered. An account already stamped,
 * signing in where it reads the same language, is not written to again.
 */
export async function createSession(
  userId: string,
  context: SessionContext = { locale: null },
  options: { db?: Database; now?: Date } = {},
): Promise<CreatedSession> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const token = generateToken();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);

  const locale = isAppLocale(context.locale) ? context.locale : null;

  const sessionId = await db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({
        firstSessionAt: sql`coalesce(${users.firstSessionAt}, ${now})`,
        ...(locale ? { lastShownLocale: locale } : {}),
      })
      .where(
        and(
          eq(users.id, userId),
          or(
            isNull(users.firstSessionAt),
            locale
              ? sql`${users.lastShownLocale} IS DISTINCT FROM ${locale}`
              : undefined,
          ),
        ),
      );

    const [created] = await tx
      .insert(sessions)
      .values({
        userId,
        tokenHash: token.hash,
        createdAt: now,
        expiresAt,
        lastSeenAt: now,
        userAgent: context.userAgent?.slice(0, 300) ?? null,
        ipAddress: context.ipAddress ?? null,
      })
      .returning({ id: sessions.id });
    return created.id;
  });

  return { token: token.raw, expiresAt, sessionId };
}

/** Resolves a session cookie into the signed-in user, or null. */
export async function resolveSession(
  rawToken: string | undefined,
  options: { db?: Database; now?: Date } = {},
): Promise<SessionUser | null> {
  if (!rawToken || !isWellFormedToken(rawToken)) {
    return null;
  }
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();

  const [row] = await db
    .select({
      sessionId: sessions.id,
      lastSeenAt: sessions.lastSeenAt,
      userId: users.id,
      email: users.email,
      name: users.name,
      emailVerifiedAt: users.emailVerifiedAt,
      disabledAt: users.disabledAt,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(
      and(
        eq(sessions.tokenHash, hashToken(rawToken)),
        isNull(sessions.revokedAt),
        gt(sessions.expiresAt, now),
      ),
    )
    .limit(1);

  if (!row || row.disabledAt !== null) {
    return null;
  }

  // Refresh activity occasionally, never blocking the request on it.
  if (now.getTime() - row.lastSeenAt.getTime() > LAST_SEEN_REFRESH_MS) {
    void db
      .update(sessions)
      .set({ lastSeenAt: now })
      .where(eq(sessions.id, row.sessionId))
      .catch(() => undefined);
  }

  return {
    userId: row.userId,
    email: row.email,
    name: row.name,
    emailVerifiedAt: row.emailVerifiedAt,
    sessionId: row.sessionId,
  };
}

/**
 * Whether a session named by its id is still live, for this account.
 *
 * For the Apple callback, which cannot be sent the cookie: the ceremony
 * carries the id of the session that began it, and is good for no longer than
 * that session is.
 */
export async function isSessionLive(
  sessionId: string,
  userId: string,
  options: { db?: Database; now?: Date } = {},
): Promise<boolean> {
  const db = options.db ?? getDb();
  const [row] = await db
    .select({ id: sessions.id })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(
      and(
        eq(sessions.id, sessionId),
        eq(sessions.userId, userId),
        isNull(sessions.revokedAt),
        gt(sessions.expiresAt, options.now ?? new Date()),
        isNull(users.disabledAt),
      ),
    )
    .limit(1);
  return row !== undefined;
}

export async function revokeSession(
  rawToken: string,
  options: { db?: Database } = {},
): Promise<void> {
  if (!isWellFormedToken(rawToken)) return;
  const db = options.db ?? getDb();
  await db
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(eq(sessions.tokenHash, hashToken(rawToken)));
}

/**
 * Ends every session for a user, this one included.
 *
 * For the paths where there is no session to keep: a password reset, which is
 * reached by someone who could not sign in, and an email change, which is
 * confirmed from a link that may well be open on a device the account has
 * never used. Both are answers to "I have lost control of this account", so
 * both take the whole set.
 *
 * Sessions are not the whole answer to that, and neither caller stops here:
 * `endBorrowedAccess` is the list of what else goes, and of what stays.
 */
export async function revokeAllSessionsForUser(
  userId: string,
  options: { db?: Database } = {},
): Promise<number> {
  const db = options.db ?? getDb();
  const revoked = await db
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)))
    .returning({ id: sessions.id });
  return revoked.length;
}

/**
 * Ends every session for a user *except* the one asking.
 *
 * What a password change needs. Changing a password is the thing somebody does
 * when they think a session of theirs has been taken, and for a long time it
 * did not end that session — the row kept working for the rest of its thirty
 * days, and with no device list anywhere in the app there was nothing else to
 * press. The only remedy was to sign out and use the forgotten-password flow
 * instead, which is the opposite of what anybody would guess.
 *
 * Keyed on the token's hash rather than a session id, because that is what the
 * caller already holds — the cookie — and hashing it is local. Asking for an id
 * would mean a lookup to answer a question the cookie has already answered.
 *
 * A caller with no usable cookie revokes everything, which is the safe way for
 * this to fail: better to sign the asker out too than to leave a session
 * standing because a token could not be read.
 */
export async function revokeOtherSessionsForUser(
  userId: string,
  currentRawToken: string | undefined,
  options: { db?: Database } = {},
): Promise<number> {
  const db = options.db ?? getDb();
  const keep =
    currentRawToken && isWellFormedToken(currentRawToken)
      ? hashToken(currentRawToken)
      : null;

  const revoked = await db
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(sessions.userId, userId),
        isNull(sessions.revokedAt),
        ...(keep ? [ne(sessions.tokenHash, keep)] : []),
      ),
    )
    .returning({ id: sessions.id });
  return revoked.length;
}

/** Deletes expired sessions. Called by the maintenance job. */
export async function pruneSessions(
  now: Date = new Date(),
  options: { db?: Database } = {},
): Promise<number> {
  const db = options.db ?? getDb();
  const deleted = await db.delete(sessions).where(lt(sessions.expiresAt, now));
  return rowsAffected(deleted);
}
