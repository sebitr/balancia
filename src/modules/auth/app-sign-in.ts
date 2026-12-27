import "server-only";
import { eq, lt } from "drizzle-orm";
import { z } from "zod";
import { getDb, rowsAffected, type Database } from "@/lib/db/client";
import { appSignInCodes } from "@/lib/db/schema";
import {
  generateToken,
  hashToken,
  isWellFormedToken,
} from "@/lib/security/tokens";
import {
  isValidCodeChallenge,
  verifyCodeChallenge,
} from "@/modules/agent-access/pkce";
import { APP_SIGN_IN_PATH, APP_SIGN_IN_RETURN } from "./app-paths";
import { AuthError } from "./service";
import {
  createSession,
  isSessionLive,
  type CreatedSession,
  type SessionContext,
} from "./sessions";

/**
 * Signing the iPhone app in through the browser.
 *
 * A password manager files an entry under a web address, and a passkey belongs
 * to one. An app may use either only for the domains written into it when it
 * was signed, so the app on the App Store can do it for balancia.app and for no
 * self-hosted instance: it cannot name an address it has never heard of. What
 * every instance does have is a sign-in page at its own address, where all of
 * that already works. So the app opens this one, in the system's browser
 * sheet, and is handed the result.
 *
 *  1. The app makes a secret, keeps it, and opens `/sign-in/app` with the
 *     SHA-256 of it (`challenge`) and a random `state`.
 *  2. The person signs in, however they like, and is asked whether to sign the
 *     app in (`(auth)/sign-in/app`).
 *  3. Saying yes sends the browser to `balancia://signed-in` with a code.
 *  4. The app posts the code and the secret to `/api/auth/session` and gets a
 *     session of its own.
 *
 * ## What the code is worth
 *
 * A custom scheme belongs to nobody: another app may claim `balancia://` and be
 * handed the address. The code is therefore no use without the secret, which
 * never left the app that asked. It is spent by the first attempt, right or
 * wrong, lapses in two minutes, is stored only as a hash, and dies with the
 * browser session that approved it, so taking an account back also takes back
 * a code that is still in the air.
 *
 * What none of that covers is another app beginning a trip of its own, with
 * its own secret. That is why the screen in the middle asks every time, and
 * says who is about to be signed in.
 *
 * The app's session is a new one, not a copy of the browser's: signing out of
 * either leaves the other alone.
 */

const CODE_TTL_MS = 2 * 60 * 1000;

const requestSchema = z.object({
  challenge: z.string().refine(isValidCodeChallenge),
  state: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/),
});

/** What the app sent the browser here with. */
export type AppSignInRequest = z.infer<typeof requestSchema>;

/** The request, or null for anything the app would not have written. */
export function parseAppSignInRequest(value: unknown): AppSignInRequest | null {
  const parsed = requestSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** This screen's own address, for signing in to come back to. */
export function appSignInAddress(request: AppSignInRequest): string {
  return `${APP_SIGN_IN_PATH}?${new URLSearchParams({ challenge: request.challenge, state: request.state })}`;
}

/** Back to the app, with a code or with the news that there is none. */
export function appReturnAddress(
  state: string,
  answer: { code: string } | { error: "denied" },
): string {
  return `${APP_SIGN_IN_RETURN}?${new URLSearchParams({ ...answer, state })}`;
}

/**
 * Makes the code the browser carries back.
 *
 * One per browser session: a second replaces the first, so pressing the button
 * again and again leaves one row and one code that works.
 */
export async function issueAppSignInCode(
  approver: { userId: string; sessionId: string },
  challenge: string,
  options: { db?: Database; now?: Date } = {},
): Promise<string> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const code = generateToken();
  const row = {
    userId: approver.userId,
    codeHash: code.hash,
    codeChallenge: challenge,
    createdAt: now,
    expiresAt: new Date(now.getTime() + CODE_TTL_MS),
  };
  await db
    .insert(appSignInCodes)
    .values({ sessionId: approver.sessionId, ...row })
    .onConflictDoUpdate({ target: appSignInCodes.sessionId, set: row });
  return code.raw;
}

/**
 * Spends a code for a session.
 *
 * Deleted before anything about it is checked, so that two requests racing
 * with one code cannot both have it and a wrong secret gets one guess. Every
 * refusal is the same sentence: which of the checks failed is of no use to
 * whoever is at the app, and of some use to whoever is not.
 */
export async function signInWithAppCode(
  proof: { appCode: string; verifier: string },
  context: SessionContext,
  options: { db?: Database; now?: Date } = {},
): Promise<{ user: { userId: string }; session: CreatedSession }> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();

  const [spent] = isWellFormedToken(proof.appCode)
    ? await db
        .delete(appSignInCodes)
        .where(eq(appSignInCodes.codeHash, hashToken(proof.appCode)))
        .returning()
    : [];

  if (
    !spent ||
    spent.expiresAt.getTime() <= now.getTime() ||
    !verifyCodeChallenge(proof.verifier, spent.codeChallenge) ||
    !(await isSessionLive(spent.sessionId, spent.userId, { db, now }))
  ) {
    throw new AuthError("That sign-in has expired. Start again from the app.");
  }

  const session = await createSession(spent.userId, context, { db, now });
  return { user: { userId: spent.userId }, session };
}

/** Deletes lapsed codes. Called by the maintenance job. */
export async function pruneAppSignInCodes(
  now: Date = new Date(),
  options: { db?: Database } = {},
): Promise<number> {
  const db = options.db ?? getDb();
  const deleted = await db
    .delete(appSignInCodes)
    .where(lt(appSignInCodes.expiresAt, now));
  return rowsAffected(deleted);
}
