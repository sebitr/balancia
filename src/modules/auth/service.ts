import "server-only";
import { and, eq, gt, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { getDb, type Database } from "@/lib/db/client";
import { isUniqueViolation } from "@/lib/db/errors";
import {
  groupMembers,
  groups,
  guestInvitations,
  oauthIdentities,
  participants,
  passkeys,
  sessions,
  users,
  verificationTokens,
} from "@/lib/db/schema";
import { getEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { getStorage } from "@/lib/storage";
import {
  removeStoredReceipts,
  storageKeysOfGroup,
} from "@/modules/attachments/service";
import { DEFAULT_ACCENT } from "@/modules/profile/accent";
import { provisionalNameFor } from "@/modules/profile/provisional-name";
import {
  generateToken,
  hashToken,
  isWellFormedToken,
} from "@/lib/security/tokens";
import {
  assertPasswordPolicy,
  getDummyHash,
  hashPassword,
  verifyPassword,
  passwordCredential,
} from "./passwords";
import { sameIssuer } from "./oidc";
import {
  createSession,
  revokeOtherSessionsForUser,
  type CreatedSession,
  type SessionContext,
} from "./sessions";
import { sendMail } from "./mailer";
import type { Deliver } from "./deliver";
import { consumeRateLimit } from "@/lib/security/rate-limit";
import {
  renderEmailChangeEmail,
  renderEmailChangeNoticeEmail,
  renderPasswordResetEmail,
  renderVerifyEmail,
} from "./emails/templates";
import { sanitiseFavoriteCurrencies } from "@/modules/currencies/favorites";
import { disconnectAll } from "@/modules/agent-access/grants";
import { retireSeatLinks } from "@/modules/guests/seat-links";
import {
  endBorrowedAccess,
  endPendingEmailChanges,
  proveAddress,
} from "./address-proof";
import {
  sendSecurityNotice,
  type SecurityNoticeOptions,
} from "./security-notice";

/**
 * Authentication service.
 *
 * Balancia implements this itself rather than delegating to an auth framework.
 * The rules it follows are the boring, important ones:
 *
 *  - Passwords are scrypt-hashed (see passwords.ts); the plaintext is never
 *    stored, logged or returned.
 *  - Sign-in failures are indistinguishable from each other, and take the same
 *    time whether or not the account exists.
 *  - Email verification, password reset and email change use single-use hashed
 *    tokens with a short lifetime, and a reset ends every existing session.
 *  - Without SMTP the instance still works; the flows that need email are
 *    simply not offered.
 */

/**
 * Reasons authentication can refuse, as stable codes.
 *
 * The message stays English and developer-facing; `code` is what the action
 * funnel translates before the text reaches a browser.
 */
export type AuthErrorCode =
  | "registrationClosed"
  | "nameRequired"
  | "emailTaken"
  | "emailUnverified"
  | "mailNotConfigured"
  | "noPassword"
  | "passwordAlreadySet"
  | "wrongPassword"
  | "invalidCredentials"
  | "invalidCode"
  | "codeSendFailed"
  | "resetLinkInvalid"
  | "confirmLinkInvalid"
  | "emailChangeLinkInvalid"
  | "emailUnchanged"
  | "signInRequired"
  | "appleNoEmail"
  | "appleEmailTaken"
  | "appleLinkedElsewhere"
  | "appleAlreadyLinked"
  | "appleOnlyCredential"
  | "appleNotLinked"
  | "oidcNoEmail"
  | "oidcEmailTaken"
  | "oidcLinkedElsewhere"
  | "oidcAlreadyLinked"
  | "oidcOnlyCredential"
  | "oidcNotLinked"
  | "passkeyChallengeExpired"
  | "passkeySignInExpired"
  | "passkeyUnverified"
  | "passkeyUnverifiedRepeatedly"
  | "passkeyUserVerificationRequired"
  | "passkeyAlreadyRegistered"
  | "passkeyUnknown"
  | "passkeyNotYours"
  | "passkeySignInAgain"
  | "malformedRequest";

export class AuthError extends Error {
  constructor(
    message: string,
    readonly code?: AuthErrorCode,
  ) {
    super(message);
    this.name = "AuthError";
  }
}

/** One message for every credential failure, on purpose. */
const INVALID_CREDENTIALS = "Incorrect email or password.";

const EMAIL_VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;
const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000;
/**
 * Shorter than a verification, longer than a reset. The person is at their
 * keyboard and has just asked for this, but the confirmation may have to
 * travel to an inbox they only read on another device.
 */
const EMAIL_CHANGE_TTL_MS = 2 * 60 * 60 * 1000;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export interface RegisterInput {
  readonly name: string;
  readonly email: string;
  readonly password: string;
}

export interface AuthenticatedUser {
  readonly userId: string;
  readonly email: string;
  readonly name: string;
  readonly emailVerified: boolean;
}

export interface RegisterResult {
  readonly user: AuthenticatedUser;
  /** Absent when the instance requires email verification before sign-in. */
  readonly session: CreatedSession | null;
  readonly verificationRequired: boolean;
  /**
   * Which password this registration set (`passwordCredential`). It is what
   * the registering browser is remembered by; see `registration-browser.ts`.
   */
  readonly credential: string;
}

/**
 * Writes the account row, and nothing else.
 *
 * Separate from `registerUser` because a password is only one of three ways to
 * arrive at an account: a passkey signup writes a row with no password hash at
 * all, and a code signup writes one that is waiting for its address to be
 * confirmed. All three want the same INSERT and the same reading of a
 * duplicate email.
 */
export async function insertUser(
  input: {
    readonly email: string;
    /**
     * What a person typed, or null when none of them has been asked yet.
     *
     * Null is not an error and not an empty name: the address's local part
     * stands in, and the row is left unstamped so the dashboard knows to ask.
     * Saying it here rather than passing a placeholder up from the caller is
     * what stops a derived name being mistaken for a chosen one later.
     */
    readonly name: string | null;
    /** Null for an account whose only credential is a passkey or a code. */
    readonly passwordHash: string | null;
    /**
     * The WebAuthn handle this account's passkeys are filed under.
     *
     * Supplied only by a passkey signup, which had to promise one to the
     * authenticator before there was a row to put it on; every other path
     * leaves it out and gets a fresh one. It can never be changed afterwards
     * without splitting the reader's password manager entry in two.
     */
    readonly webauthnUserHandle?: string;
  },
  options: { db?: Database } = {},
): Promise<string> {
  const db = options.db ?? getDb();
  try {
    const [created] = await db
      .insert(users)
      .values({
        email: input.email,
        name: input.name ?? provisionalNameFor(input.email),
        nameChosenAt: input.name === null ? null : new Date(),
        passwordHash: input.passwordHash,
        // Written rather than left null: a null accent is an account from
        // before plum was the default, and means coral. See
        // `UNCHOSEN_ACCOUNT_ACCENT`.
        accentColor: DEFAULT_ACCENT,
        // Omitted rather than minted when absent: the column defaults itself,
        // and one place deciding what a handle looks like is enough.
        ...(input.webauthnUserHandle
          ? { webauthnUserHandle: input.webauthnUserHandle }
          : {}),
        // Nothing about `isAdmin`: whether this is the first account, and so
        // the administrator, is decided by a trigger on the table, for every
        // path that writes a user. See drizzle/0039_first_account_is_admin.sql.
      })
      .returning({ id: users.id });
    return created.id;
  } catch (error) {
    // The unique index on lower(email) is the authority on duplicates — never
    // a pre-flight SELECT, which two concurrent registrations could both pass.
    if (isUniqueViolation(error)) {
      throw new AuthError(
        "That email address is already registered. Try signing in instead.",
        "emailTaken",
      );
    }
    throw error;
  }
}

/**
 * The clauses that say an account was begun and never finished.
 *
 * Its address was never proved and nobody ever got into it. That second half
 * is `first_session_at`, a stamp that outlives the sessions: they are deleted
 * once they expire, so having none today says nothing about last spring. The
 * rows an account can hold — a session, a passkey, a linked outside identity, a
 * group membership, a claimed participant — are asked about as well, since any
 * one of them is proof enough by itself. An account somebody disabled is not
 * unfinished either, entered or not: treating it as such would undo a decision.
 */
function unfinished() {
  return [
    isNull(users.emailVerifiedAt),
    isNull(users.firstSessionAt),
    isNull(users.disabledAt),
    sql`NOT EXISTS (SELECT 1 FROM ${sessions} WHERE ${sessions.userId} = ${users.id})`,
    sql`NOT EXISTS (SELECT 1 FROM ${passkeys} WHERE ${passkeys.userId} = ${users.id})`,
    sql`NOT EXISTS (SELECT 1 FROM ${oauthIdentities} WHERE ${oauthIdentities.userId} = ${users.id})`,
    sql`NOT EXISTS (SELECT 1 FROM ${groupMembers} WHERE ${groupMembers.userId} = ${users.id})`,
    sql`NOT EXISTS (SELECT 1 FROM ${participants} WHERE ${participants.userId} = ${users.id})`,
  ];
}

/**
 * The clauses that say an unfinished account is anybody's to finish.
 *
 * All of them but the administrator's, which would hand over the instance.
 * That one waits for whoever reads its inbox: see
 * `findUnfinishedAdministrator`.
 *
 * Shared by the sweep that deletes such rows and by the signup that reclaims
 * them, so the two cannot disagree about what "unclaimed" means.
 */
export function unclaimed() {
  return [...unfinished(), eq(users.isAdmin, false)];
}

/**
 * Takes over an account begun at this address and never proved, if there is
 * one. Returns its id, or null when there is nothing to reclaim — in which
 * case the caller inserts, and the unique index decides.
 *
 * Both paths that mail an address write the user row before the mail goes
 * out, so "Send another code", "try again tomorrow" and a second attempt at
 * the password form all used to be answered with `emailTaken`: the wrong
 * sentence for the person who typed the address twice, and a door with no way
 * through for the one who closed the tab. The row is theirs to reclaim as long
 * as it is `unclaimed`, decided in the UPDATE's own predicate so that two
 * attempts cannot both win it, and neither can one that overlaps a first
 * sign-in: `createSession` writes the same row, so one waits for the other.
 *
 * The name and the credential are replaced. Whoever made the first attempt may
 * not be the person about to prove the inbox, and a password they chose must
 * not outlive the proof that they never owned the address. That goes for
 * whether the name was chosen at all: an attempt that types one takes over a
 * row left with a placeholder, and an attempt that does not hands the row
 * back its placeholder rather than inheriting the last person's name.
 */
export async function reclaimUnclaimedAccount(
  identity: { readonly email: string; readonly name: string | null },
  options: { db?: Database; passwordHash?: string | null } = {},
): Promise<string | null> {
  const db = options.db ?? getDb();
  const [reclaimed] = await db
    .update(users)
    .set({
      name: identity.name ?? provisionalNameFor(identity.email),
      nameChosenAt: identity.name === null ? null : new Date(),
      passwordHash: options.passwordHash ?? null,
      // Nobody ever got in to choose one, so the row starts as a new account
      // does — including one begun before plum was the default.
      accentColor: DEFAULT_ACCENT,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(sql`lower(${users.email})`, normalizeEmail(identity.email)),
        ...unclaimed(),
      ),
    )
    .returning({ id: users.id });
  return reclaimed?.id ?? null;
}

/**
 * The administrator's account at this address, if its signup was never
 * finished. Returns its id, or null.
 *
 * The first account on an instance is the administrator's before anybody has
 * proved its address, so the person setting one up who asks for the code again
 * is asking about a row that is never reclaimed. They may still be mailed
 * another: a code goes to the inbox on the row and to nobody else, so it can
 * be sent without letting the request touch the name, the password or
 * anything else there. Only for a signup by code — a password typed into a
 * form proves nothing about the inbox, and has no business on this row.
 *
 * Read under the row's lock rather than plainly, so that a first sign-in
 * still being written is waited for and then seen.
 */
export async function findUnfinishedAdministrator(
  email: string,
  options: { db?: Database } = {},
): Promise<string | null> {
  const db = options.db ?? getDb();
  const [found] = await db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(sql`lower(${users.email})`, normalizeEmail(email)),
        eq(users.isAdmin, true),
        ...unfinished(),
      ),
    )
    .for("no key update");
  return found?.id ?? null;
}

export async function registerUser(
  input: RegisterInput,
  context: SessionContext = { locale: null },
  options: { db?: Database } = {},
): Promise<RegisterResult> {
  const env = getEnv();
  if (!env.ALLOW_REGISTRATION) {
    throw new AuthError(
      "Registration is closed on this instance.",
      "registrationClosed",
    );
  }

  const db = options.db ?? getDb();
  const email = normalizeEmail(input.email);
  const name = input.name.trim();

  if (name.length === 0) {
    throw new AuthError("Enter your name.", "nameRequired");
  }
  assertPasswordPolicy(input.password, { email, name });

  const passwordHash = await hashPassword(input.password);
  const credential = passwordCredential(passwordHash);
  const claimAddress = async (on: Database) =>
    (await reclaimUnclaimedAccount(
      { email, name },
      { db: on, passwordHash },
    )) ?? (await insertUser({ email, name, passwordHash }, { db: on }));
  const userFor = (userId: string): AuthenticatedUser => ({
    userId,
    email,
    name,
    emailVerified: false,
  });

  if (env.smtpEnabled) {
    const userId = await claimAddress(db);
    await sendVerificationEmail(userId, email, { db, locale: context.locale });
    return {
      user: userFor(userId),
      session: null,
      verificationRequired: true,
      credential,
    };
  }

  // No mail server: the account is usable immediately, which is the only
  // sensible behaviour for a base installation. One transaction, so that the
  // row is never there to be reclaimed with its owner a moment from getting in.
  return db.transaction(async (tx) => {
    const userId = await claimAddress(tx);
    const session = await createSession(userId, context, { db: tx });
    return {
      user: userFor(userId),
      session,
      verificationRequired: false,
      credential,
    };
  });
}

/**
 * What an account chose to read in. Every field is null until it is chosen —
 * except the accent, which a new account is written with, and whose null means
 * an account from before plum was the default — and sign-in seeds the
 * matching cookies from these, which is how a returning user gets their
 * language and notation on a device that has no cookies yet.
 */
export interface StoredPreferences {
  readonly locale: string | null;
  readonly dateFormat: string | null;
  readonly numberFormat: string | null;
  readonly accentColor: string | null;
}

export interface SignInResult {
  readonly user: AuthenticatedUser;
  readonly session: CreatedSession;
  readonly preferences: StoredPreferences;
}

/** The columns behind `StoredPreferences`, for the selects that carry them. */
const PREFERENCE_COLUMNS = {
  locale: users.locale,
  dateFormat: users.dateFormat,
  numberFormat: users.numberFormat,
  accentColor: users.accentColor,
} as const;

function preferencesOf(row: StoredPreferences): StoredPreferences {
  return {
    locale: row.locale,
    dateFormat: row.dateFormat,
    numberFormat: row.numberFormat,
    accentColor: row.accentColor,
  };
}

export async function signInWithPassword(
  input: { email: string; password: string },
  context: SessionContext = { locale: null },
  options: { db?: Database } = {},
): Promise<SignInResult> {
  const db = options.db ?? getDb();
  const env = getEnv();
  const email = normalizeEmail(input.email);

  const [row] = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      passwordHash: users.passwordHash,
      emailVerifiedAt: users.emailVerifiedAt,
      disabledAt: users.disabledAt,
      ...PREFERENCE_COLUMNS,
    })
    .from(users)
    .where(eq(sql`lower(${users.email})`, email))
    .limit(1);

  // Always run a verification, even with no account, so the response time does
  // not reveal whether the address is registered.
  const hashToCheck = row?.passwordHash ?? (await getDummyHash());
  const passwordMatches = await verifyPassword(input.password, hashToCheck);

  if (!row || !row.passwordHash || !passwordMatches || row.disabledAt) {
    throw new AuthError(INVALID_CREDENTIALS, "invalidCredentials");
  }

  if (env.smtpEnabled && row.emailVerifiedAt === null) {
    throw new AuthError(
      "Confirm your email address before signing in. Check your inbox for the link.",
      "emailUnverified",
    );
  }

  /*
   * The password was checked against a row read a moment ago, and checking it
   * is slow on purpose. In between, a signup may have reclaimed an account
   * nobody had got into yet and put its own password there. So the hash is
   * looked at again under the row's lock, which is held until the session —
   * and the stamp that ends any reclaiming — is written.
   */
  const { id: userId, passwordHash } = row;
  const session = await db.transaction(async (tx) => {
    const [current] = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, userId), eq(users.passwordHash, passwordHash)))
      .for("no key update");
    if (!current) {
      throw new AuthError(INVALID_CREDENTIALS, "invalidCredentials");
    }
    return createSession(userId, context, { db: tx });
  });
  return {
    user: {
      userId: row.id,
      email: row.email,
      name: row.name,
      emailVerified: row.emailVerifiedAt !== null,
    },
    session,
    preferences: preferencesOf(row),
  };
}

/**
 * What an outside provider has vouched for, whichever provider it is.
 */
interface ProviderIdentity {
  readonly provider: "apple" | "oidc";
  /** Empty for Apple; see `oauth_identities.issuer`. */
  readonly issuer: string;
  readonly subject: string;
  readonly email: string | null;
  readonly emailVerified: boolean;
  readonly isPrivateEmail: boolean;
}

/** The one row an identity is found by. Never by its address. */
function sameIdentity(
  identity: Pick<ProviderIdentity, "provider" | "issuer" | "subject">,
) {
  return and(
    eq(oauthIdentities.provider, identity.provider),
    eq(oauthIdentities.issuer, identity.issuer),
    eq(oauthIdentities.subject, identity.subject),
  );
}

/** The words for each refusal, which differ only by who is being refused. */
const PROVIDER_REFUSALS = {
  apple: {
    noEmail: [
      "Apple did not share an email address with this instance, so there is nothing to create an account from.",
      "appleNoEmail",
    ],
    emailTaken: [
      "An account already uses that email address. Sign in with your password or passkey, " +
        "then link Apple from the security page.",
      "appleEmailTaken",
    ],
    alreadyLinked: [
      "That Apple account is already linked to this account.",
      "appleAlreadyLinked",
    ],
    linkedElsewhere: [
      "That Apple account is already linked to a different Balancia account.",
      "appleLinkedElsewhere",
    ],
    oneEach: [
      "This account already has an Apple account linked. Unlink it first.",
      "appleAlreadyLinked",
    ],
  },
  oidc: {
    noEmail: [
      "Your sign-in provider did not share an email address, so there is nothing to create an account from.",
      "oidcNoEmail",
    ],
    emailTaken: [
      "An account already uses that email address. Sign in the way you usually do, " +
        "then link single sign-on from the security page.",
      "oidcEmailTaken",
    ],
    alreadyLinked: [
      "That single sign-on account is already linked to this account.",
      "oidcAlreadyLinked",
    ],
    linkedElsewhere: [
      "That single sign-on account is already linked to a different Balancia account.",
      "oidcLinkedElsewhere",
    ],
    oneEach: [
      "This account already has a single sign-on account linked. Unlink it first.",
      "oidcAlreadyLinked",
    ],
  },
} as const satisfies Record<
  ProviderIdentity["provider"],
  Record<string, readonly [string, AuthErrorCode]>
>;

function refusal([message, code]: readonly [string, AuthErrorCode]) {
  return new AuthError(message, code);
}

/**
 * Signs in with an outside identity, creating or linking as needed.
 *
 * The caller has already proved the claims came from the provider (apple.ts,
 * oidc.ts); what is decided here is which local account they belong to, and
 * the rule is one for every provider. Three cases, in order:
 *
 *  1. This identity has been seen before — sign that user in. Provider,
 *     issuer and `sub` are the only things matched on, because the subject is
 *     the only claim a provider guarantees is stable. An address can change; a
 *     relay can be switched off.
 *
 *  2. It has not been seen, and the address matches an existing account.
 *     Linking the two would hand whoever holds the outside account everything
 *     in the local one, so it happens only when both sides are verified — the
 *     provider says it verified the address, and this instance verified it
 *     too. Failing that, the person is asked to sign in the way they already
 *     can and link from the security page, which is the same outcome without
 *     trusting an unverified match. Note that an instance with no SMTP never
 *     verifies an address, so on one of those this branch always asks.
 *
 *  3. Neither — a new account, subject to ALLOW_REGISTRATION like any other.
 */
async function signInWithIdentity(
  identity: ProviderIdentity,
  context: SessionContext & { fullName?: string | null },
  options: { db?: Database },
): Promise<SignInResult> {
  const db = options.db ?? getDb();
  const env = getEnv();
  const now = new Date();
  const { provider, issuer, subject, isPrivateEmail } = identity;
  const email = identity.email ? normalizeEmail(identity.email) : null;

  const [existing] = await db
    .select({
      userId: oauthIdentities.userId,
      email: users.email,
      name: users.name,
      emailVerifiedAt: users.emailVerifiedAt,
      disabledAt: users.disabledAt,
      ...PREFERENCE_COLUMNS,
    })
    .from(oauthIdentities)
    .innerJoin(users, eq(users.id, oauthIdentities.userId))
    .where(sameIdentity(identity))
    .limit(1);

  if (existing) {
    if (existing.disabledAt) {
      throw new AuthError(INVALID_CREDENTIALS, "invalidCredentials");
    }

    // Keep the stored address current, so the security page names the account
    // that is actually linked rather than the one that was linked in 2024.
    await db
      .update(oauthIdentities)
      .set({
        lastUsedAt: now,
        // A generic provider's userinfo can fail to answer; keep what we had.
        ...(email || provider === "apple" ? { email } : {}),
        isPrivateEmail,
      })
      .where(sameIdentity(identity));

    const session = await createSession(existing.userId, context, { db });
    return {
      user: {
        userId: existing.userId,
        email: existing.email,
        name: existing.name,
        emailVerified: existing.emailVerifiedAt !== null,
      },
      session,
      preferences: preferencesOf(existing),
    };
  }

  // Everything below creates or claims an account, and every route to that
  // needs an address.
  if (!email) {
    throw refusal(PROVIDER_REFUSALS[provider].noEmail);
  }

  const [claimed] = await db
    .select({
      id: users.id,
      emailVerifiedAt: users.emailVerifiedAt,
      disabledAt: users.disabledAt,
    })
    .from(users)
    .where(eq(sql`lower(${users.email})`, email))
    .limit(1);

  if (claimed) {
    if (!identity.emailVerified || claimed.emailVerifiedAt === null) {
      throw refusal(PROVIDER_REFUSALS[provider].emailTaken);
    }
    if (claimed.disabledAt) {
      throw new AuthError(INVALID_CREDENTIALS, "invalidCredentials");
    }
    // A provider of the operator's own can hand a departed person's address
    // to somebody new. Another subject at the same issuer is another person,
    // whatever the address says.
    if (provider === "oidc") {
      const [other] = await db
        .select({ id: oauthIdentities.id })
        .from(oauthIdentities)
        .where(
          and(
            eq(oauthIdentities.userId, claimed.id),
            eq(oauthIdentities.provider, provider),
            eq(oauthIdentities.issuer, issuer),
          ),
        )
        .limit(1);
      if (other) throw refusal(PROVIDER_REFUSALS[provider].emailTaken);
    }

    await db.insert(oauthIdentities).values({
      userId: claimed.id,
      provider,
      issuer,
      subject,
      email,
      isPrivateEmail,
      lastUsedAt: now,
    });
    logger.info(
      { userId: claimed.id, provider },
      "Linked an outside identity to an existing account on both sides verified",
    );

    const [row] = await db
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        emailVerifiedAt: users.emailVerifiedAt,
        ...PREFERENCE_COLUMNS,
      })
      .from(users)
      .where(eq(users.id, claimed.id))
      .limit(1);

    const session = await createSession(claimed.id, context, { db });
    return {
      user: {
        userId: row.id,
        email: row.email,
        name: row.name,
        emailVerified: row.emailVerifiedAt !== null,
      },
      session,
      preferences: preferencesOf(row),
    };
  }

  if (!env.ALLOW_REGISTRATION) {
    throw new AuthError(
      "Registration is closed on this instance.",
      "registrationClosed",
    );
  }

  // A name may not be there (Apple offers one once, and never again). Null
  // when it was not: the address's local part stands in, and the row is left
  // unstamped, which is what puts the question on the dashboard instead of
  // leaving a placeholder nobody was ever asked about.
  const name = context.fullName?.trim() || null;

  const created = await db.transaction(async (tx) => {
    const [user] = await tx
      .insert(users)
      .values({
        email,
        name: name ?? provisionalNameFor(email),
        nameChosenAt: name === null ? null : now,
        // As `insertUser` does, and for its reason.
        accentColor: DEFAULT_ACCENT,
        // The provider verified the address; requiring this instance to verify
        // it again by mail would be asking a question that is already
        // answered. An unverified one stays unverified.
        emailVerifiedAt: identity.emailVerified ? now : null,
      })
      .returning({
        id: users.id,
        email: users.email,
        name: users.name,
        emailVerifiedAt: users.emailVerifiedAt,
        ...PREFERENCE_COLUMNS,
      });

    await tx.insert(oauthIdentities).values({
      userId: user.id,
      provider,
      issuer,
      subject,
      email,
      isPrivateEmail,
      lastUsedAt: now,
    });

    return user;
  });

  logger.info(
    { userId: created.id, provider },
    "Created an account from an outside sign-in",
  );

  const session = await createSession(created.id, context, { db });
  return {
    user: {
      userId: created.id,
      email: created.email,
      name: created.name,
      emailVerified: created.emailVerifiedAt !== null,
    },
    session,
    preferences: preferencesOf(created),
  };
}

/** Signs in with a verified Apple identity. See `signInWithIdentity`. */
export async function signInWithApple(
  identity: {
    subject: string;
    email: string | null;
    emailVerified: boolean;
    isPrivateEmail: boolean;
  },
  context: SessionContext & {
    /** Apple sends this only on the very first authorization. */
    fullName?: string | null;
  } = { locale: null },
  options: { db?: Database } = {},
): Promise<SignInResult> {
  return signInWithIdentity(
    { ...identity, provider: "apple", issuer: "" },
    context,
    options,
  );
}

/**
 * Signs in with a verified identity from the operator's OpenID Connect
 * provider. See `signInWithIdentity`.
 */
export async function signInWithOidc(
  identity: {
    issuer: string;
    subject: string;
    email: string | null;
    emailVerified: boolean;
    name: string | null;
  },
  context: SessionContext = { locale: null },
  options: { db?: Database } = {},
): Promise<SignInResult> {
  return signInWithIdentity(
    { ...identity, provider: "oidc", isPrivateEmail: false },
    { ...context, fullName: identity.name },
    options,
  );
}

export interface LinkedAppleIdentity {
  readonly email: string | null;
  readonly isPrivateEmail: boolean;
  readonly linkedAt: Date;
  readonly lastUsedAt: Date | null;
}

/** The Apple account linked to this user, if any. */
export async function getLinkedAppleIdentity(
  userId: string,
  options: { db?: Database } = {},
): Promise<LinkedAppleIdentity | null> {
  const db = options.db ?? getDb();
  const [row] = await db
    .select({
      email: oauthIdentities.email,
      isPrivateEmail: oauthIdentities.isPrivateEmail,
      linkedAt: oauthIdentities.createdAt,
      lastUsedAt: oauthIdentities.lastUsedAt,
    })
    .from(oauthIdentities)
    .where(
      and(
        eq(oauthIdentities.userId, userId),
        eq(oauthIdentities.provider, "apple"),
      ),
    )
    .limit(1);
  return row ?? null;
}

export interface LinkedOidcIdentity {
  readonly email: string | null;
  readonly linkedAt: Date;
  readonly lastUsedAt: Date | null;
}

/**
 * The account at the configured provider linked to this user, if any.
 *
 * A link to a provider this instance no longer uses opens nothing, so it is
 * not reported: neither as linked, nor as a way in.
 */
export async function getLinkedOidcIdentity(
  userId: string,
  options: { db?: Database } = {},
): Promise<LinkedOidcIdentity | null> {
  const env = getEnv();
  if (!env.oidcProviderName) return null;
  const db = options.db ?? getDb();
  const rows = await db
    .select({
      issuer: oauthIdentities.issuer,
      email: oauthIdentities.email,
      linkedAt: oauthIdentities.createdAt,
      lastUsedAt: oauthIdentities.lastUsedAt,
    })
    .from(oauthIdentities)
    .where(
      and(
        eq(oauthIdentities.userId, userId),
        eq(oauthIdentities.provider, "oidc"),
      ),
    );
  const row = rows.find((candidate) =>
    sameIssuer(candidate.issuer, env.OIDC_ISSUER!),
  );
  if (!row) return null;
  return {
    email: row.email,
    linkedAt: row.linkedAt,
    lastUsedAt: row.lastUsedAt,
  };
}

/**
 * Links an outside identity to the signed-in user.
 *
 * This is the deliberate path that `signInWithIdentity` refuses to take on its
 * own: the person is already authenticated here, so no email match has to be
 * trusted. One account per provider per user and one user per identity — the
 * unique index enforces the second, and the check below reports it as
 * something a human can act on rather than a constraint violation.
 */
async function linkIdentity(
  userId: string,
  identity: Omit<ProviderIdentity, "emailVerified">,
  options: { db?: Database },
): Promise<void> {
  const db = options.db ?? getDb();
  const refusals = PROVIDER_REFUSALS[identity.provider];

  const [taken] = await db
    .select({ userId: oauthIdentities.userId })
    .from(oauthIdentities)
    .where(sameIdentity(identity))
    .limit(1);

  if (taken) {
    throw refusal(
      taken.userId === userId
        ? refusals.alreadyLinked
        : refusals.linkedElsewhere,
    );
  }

  const [existing] = await db
    .select({ id: oauthIdentities.id })
    .from(oauthIdentities)
    .where(
      and(
        eq(oauthIdentities.userId, userId),
        eq(oauthIdentities.provider, identity.provider),
        eq(oauthIdentities.issuer, identity.issuer),
      ),
    )
    .limit(1);
  if (existing) {
    throw refusal(refusals.oneEach);
  }

  try {
    await db.insert(oauthIdentities).values({
      userId,
      provider: identity.provider,
      issuer: identity.issuer,
      subject: identity.subject,
      email: identity.email ? normalizeEmail(identity.email) : null,
      isPrivateEmail: identity.isPrivateEmail,
    });
  } catch (error) {
    // Two link attempts at once: the index is the authority, not the SELECT.
    if (isUniqueViolation(error)) {
      throw refusal(refusals.linkedElsewhere);
    }
    throw error;
  }
  logger.info(
    { userId, provider: identity.provider },
    "Linked an outside identity from the security page",
  );
}

export async function linkAppleIdentity(
  userId: string,
  identity: {
    subject: string;
    email: string | null;
    isPrivateEmail: boolean;
  },
  options: { db?: Database } = {},
): Promise<void> {
  await linkIdentity(
    userId,
    { ...identity, provider: "apple", issuer: "" },
    options,
  );
}

export async function linkOidcIdentity(
  userId: string,
  identity: { issuer: string; subject: string; email: string | null },
  options: { db?: Database } = {},
): Promise<void> {
  await linkIdentity(
    userId,
    { ...identity, provider: "oidc", isPrivateEmail: false },
    options,
  );
}

/**
 * Whether anything but this provider's link would still open the account.
 *
 * A password, a passkey, or a link to the other provider — each only if it
 * works here today: a password is refused while a mail-sending instance waits
 * for the address to be confirmed, and a link to a provider that is switched
 * off, or that this instance has moved away from, opens nothing. A mailed code
 * is not counted: it depends on an inbox this server knows nothing about.
 */
async function hasOtherWayIn(
  userId: string,
  without: ProviderIdentity["provider"],
  user: { passwordHash: string | null; emailVerifiedAt: Date | null },
  db: Database,
): Promise<boolean> {
  const env = getEnv();
  if (user.passwordHash && (!env.smtpEnabled || user.emailVerifiedAt)) {
    return true;
  }

  const [passkey] = await db
    .select({ id: passkeys.id })
    .from(passkeys)
    .where(eq(passkeys.userId, userId))
    .limit(1);
  if (passkey) return true;

  if (without === "oidc") {
    return (
      env.appleSignInEnabled &&
      (await getLinkedAppleIdentity(userId, { db })) !== null
    );
  }
  return (await getLinkedOidcIdentity(userId, { db })) !== null;
}

/**
 * Removes a provider's link, unless doing so would lock the person out.
 *
 * An account created through a provider has no password and may have no
 * passkey, in which case the link is the only way back in. Removing it would
 * leave an account nobody can reach — and on an instance without SMTP there is
 * not even a password reset to recover with.
 */
async function unlinkIdentity(
  userId: string,
  provider: ProviderIdentity["provider"],
  refusals: {
    onlyCredential: readonly [string, AuthErrorCode];
    notLinked: readonly [string, AuthErrorCode];
  },
  options: { db?: Database },
): Promise<void> {
  const db = options.db ?? getDb();

  await db.transaction(async (tx) => {
    // The row is held, so that unlinking two providers at once cannot have
    // each count the other as the way that is left.
    const [user] = await tx
      .select({
        passwordHash: users.passwordHash,
        emailVerifiedAt: users.emailVerifiedAt,
      })
      .from(users)
      .where(eq(users.id, userId))
      .for("no key update");
    if (!user) {
      throw new AuthError("Sign in to change your account.", "signInRequired");
    }

    if (!(await hasOtherWayIn(userId, provider, user, tx))) {
      throw refusal(refusals.onlyCredential);
    }

    const removed = await tx
      .delete(oauthIdentities)
      .where(
        and(
          eq(oauthIdentities.userId, userId),
          eq(oauthIdentities.provider, provider),
        ),
      )
      .returning({ id: oauthIdentities.id });

    if (removed.length === 0) {
      throw refusal(refusals.notLinked);
    }
  });
  logger.info({ userId, provider }, "Unlinked an outside identity");
}

export async function unlinkAppleIdentity(
  userId: string,
  options: { db?: Database } = {},
): Promise<void> {
  await unlinkIdentity(
    userId,
    "apple",
    {
      onlyCredential: [
        "Apple is the only way you can sign in to this account. Set a password or add a passkey first.",
        "appleOnlyCredential",
      ],
      notLinked: [
        "There is no Apple account linked to this account.",
        "appleNotLinked",
      ],
    },
    options,
  );
}

export async function unlinkOidcIdentity(
  userId: string,
  options: { db?: Database } = {},
): Promise<void> {
  await unlinkIdentity(
    userId,
    "oidc",
    {
      onlyCredential: [
        "Single sign-on is the only way you can sign in to this account. Set a password or add a passkey first.",
        "oidcOnlyCredential",
      ],
      notLinked: [
        "There is no single sign-on account linked to this account.",
        "oidcNotLinked",
      ],
    },
    options,
  );
}

/**
 * Stores the account's preferred interface language.
 *
 * Written alongside the cookie whenever someone uses the language switcher, so
 * signing in elsewhere lands in the same language. The value is validated by
 * the caller against the supported locales.
 */
export async function saveUserLocale(
  userId: string,
  locale: string,
  options: { db?: Database } = {},
): Promise<void> {
  const db = options.db ?? getDb();
  await db
    .update(users)
    .set({ locale, updatedAt: new Date() })
    .where(eq(users.id, userId));
}

/**
 * Whether the account has a password at all.
 *
 * An account enrolled entirely through passkeys, or created with Apple, has
 * none — `password_hash` is null — and `changePassword` refuses to invent one,
 * because it has nothing to check the request against. The security screen
 * needs to know which of the two states it is drawing: a password to change,
 * or a password to set for the first time, which goes the long way round
 * through a link sent to the address on the account.
 */
export async function hasPassword(
  userId: string,
  options: { db?: Database } = {},
): Promise<boolean> {
  const db = options.db ?? getDb();
  const [row] = await db
    .select({ passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return Boolean(row?.passwordHash);
}

/**
 * Whether nobody has ever said what this account should be called.
 *
 * True only for a row created by a signup that had no name to write — the
 * code and passkey routes whose name screen comes after the address, and an
 * Apple sign-in that arrived without one — and never claimed again once
 * `saveUserName` has run. Read on the dashboard, which asks.
 */
export async function hasProvisionalName(
  userId: string,
  options: { db?: Database } = {},
): Promise<boolean> {
  const db = options.db ?? getDb();
  const [row] = await db
    .select({ nameChosenAt: users.nameChosenAt })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row !== undefined && row.nameChosenAt === null;
}

/**
 * The name on the account.
 *
 * Not the name anybody sees inside a group: that is `participants.display_name`,
 * chosen per group so the same person can be "Seb" to their flatmates and
 * "Sébastien Trosset" to a work trip. This one is what the account itself is
 * called — what the settings hub greets, and what a new group starts a
 * participant off with.
 *
 * Trimmed and bounded by the caller; empty is refused there rather than
 * written as a blank name nothing can render.
 *
 * Every call is somebody typing, from the onboarding name screen or from
 * settings, so this is where the account stops being unnamed — including for
 * an account created before the column existed, whose stamp the migration
 * could only guess at.
 */
export async function saveUserName(
  userId: string,
  name: string,
  options: { db?: Database } = {},
): Promise<void> {
  const db = options.db ?? getDb();
  await db
    .update(users)
    .set({ name, nameChosenAt: new Date(), updatedAt: new Date() })
    .where(eq(users.id, userId));
}

/**
 * The currency the home screen totals every group into.
 *
 * Null means the account has never chosen one, which is not an error: the home
 * screen then totals in whichever currency that user's own groups balance in
 * most often.
 */
export async function getUserPreferredCurrency(
  userId: string,
  options: { db?: Database } = {},
): Promise<string | null> {
  const db = options.db ?? getDb();
  const [row] = await db
    .select({ preferredCurrency: users.preferredCurrency })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row?.preferredCurrency ?? null;
}

/**
 * The currencies this account has starred, in its own order.
 *
 * Sanitised on the way out as well as on the way in: a code can be withdrawn
 * from the supported list long after somebody starred it, and a picker that
 * pins a currency it can no longer offer is worse than one that quietly
 * forgets it.
 */
export async function getUserFavoriteCurrencies(
  userId: string,
  options: { db?: Database } = {},
): Promise<string[]> {
  const db = options.db ?? getDb();
  const [row] = await db
    .select({ favoriteCurrencies: users.favoriteCurrencies })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return sanitiseFavoriteCurrencies(row?.favoriteCurrencies ?? []);
}

/**
 * The four preferences an account carries between devices.
 *
 * Sign-in already reads these to seed the cookies; this is the same read for
 * callers who have a session rather than a sign-in — the mobile API, which
 * has no cookies to seed and asks for them outright.
 */
export async function getUserPreferences(
  userId: string,
  options: { db?: Database } = {},
): Promise<StoredPreferences> {
  const db = options.db ?? getDb();
  const [row] = await db
    .select(PREFERENCE_COLUMNS)
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row
    ? preferencesOf(row)
    : { locale: null, dateFormat: null, numberFormat: null, accentColor: null };
}

/** Replaces the whole list — the client owns the order, so it sends all of it. */
export async function saveUserFavoriteCurrencies(
  userId: string,
  favoriteCurrencies: readonly string[],
  options: { db?: Database } = {},
): Promise<void> {
  const db = options.db ?? getDb();
  await db
    .update(users)
    .set({
      favoriteCurrencies: sanitiseFavoriteCurrencies(favoriteCurrencies),
      updatedAt: new Date(),
    })
    .where(eq(users.id, userId));
}

/** Stores it. `null` clears the choice and restores the derived default. */
export async function saveUserPreferredCurrency(
  userId: string,
  preferredCurrency: string | null,
  options: { db?: Database } = {},
): Promise<void> {
  const db = options.db ?? getDb();
  await db
    .update(users)
    .set({ preferredCurrency, updatedAt: new Date() })
    .where(eq(users.id, userId));
}

/**
 * How the account writes dates and numbers.
 *
 * `null` on either is the same "not chosen yet" the language column uses, and
 * means the reader's own locale decides. Validation of the values themselves
 * belongs to the caller, and to the check constraints on the columns.
 */
export async function saveUserFormatPreferences(
  userId: string,
  preferences: { dateFormat: string | null; numberFormat: string | null },
  options: { db?: Database } = {},
): Promise<void> {
  const db = options.db ?? getDb();
  await db
    .update(users)
    .set({ ...preferences, updatedAt: new Date() })
    .where(eq(users.id, userId));
}

/**
 * Which colour this account paints its accent.
 *
 * Always a name now. A `null` in the column is an account from before plum was
 * the default, and is read as coral (`resolveStoredAccent`). Which names are
 * allowed is the check constraint's business and `modules/profile/accent.ts`'s;
 * this only writes.
 */
export async function saveUserAccentColor(
  userId: string,
  accentColor: string,
  options: { db?: Database } = {},
): Promise<void> {
  const db = options.db ?? getDb();
  await db
    .update(users)
    .set({ accentColor, updatedAt: new Date() })
    .where(eq(users.id, userId));
}

type VerificationPurpose =
  "email_verification" | "password_reset" | "email_change";

async function issueVerificationToken(
  userId: string,
  purpose: VerificationPurpose,
  ttlMs: number,
  options: { db?: Database; newEmail?: string } = {},
): Promise<string> {
  const db = options.db ?? getDb();
  const token = generateToken();

  // Only one live token per purpose: issuing a new one invalidates the old.
  await db
    .update(verificationTokens)
    .set({ consumedAt: new Date() })
    .where(
      and(
        eq(verificationTokens.userId, userId),
        eq(verificationTokens.purpose, purpose),
        isNull(verificationTokens.consumedAt),
      ),
    );

  await db.insert(verificationTokens).values({
    userId,
    purpose,
    tokenHash: token.hash,
    newEmail: options.newEmail ?? null,
    expiresAt: new Date(Date.now() + ttlMs),
  });

  return token.raw;
}

interface ConsumedToken {
  readonly userId: string;
  /** Only ever set on an `email_change`. */
  readonly newEmail: string | null;
}

async function consumeVerificationToken(
  rawToken: string,
  purpose: VerificationPurpose,
  options: { db?: Database } = {},
): Promise<ConsumedToken | null> {
  if (!isWellFormedToken(rawToken)) return null;
  const db = options.db ?? getDb();

  // Consume and read in one statement so a token cannot be used twice by two
  // concurrent requests.
  const [row] = await db
    .update(verificationTokens)
    .set({ consumedAt: new Date() })
    .where(
      and(
        eq(verificationTokens.tokenHash, hashToken(rawToken)),
        eq(verificationTokens.purpose, purpose),
        isNull(verificationTokens.consumedAt),
        gt(verificationTokens.expiresAt, new Date()),
      ),
    )
    .returning({
      userId: verificationTokens.userId,
      newEmail: verificationTokens.newEmail,
    });

  return row ?? null;
}

/** The two mailed links that prove an address. */
export type AddressLinkPurpose = "email_verification" | "email_change";

export interface AddressLink {
  readonly userId: string;
  readonly address: string;
  /** Whether the account's present address has been proved already. */
  readonly proved: boolean;
  /** Which password the account has now, or null where it has none. */
  readonly credential: string | null;
}

/**
 * What a mailed link would do, without doing it.
 *
 * For the page that asks first. Whoever opens the link may never have heard
 * of the account, so they are told which address it is about, and nothing the
 * account's creator typed besides: their name, and anything else they chose,
 * would be a stranger's words to a stranger under Balancia's own heading.
 *
 * Reading decides nothing. The link is spent by `verifyEmail` or
 * `confirmEmailChange`, which check it again in the statement that spends it.
 */
export async function readAddressLink(
  rawToken: string,
  purpose: AddressLinkPurpose,
  options: { db?: Database } = {},
): Promise<AddressLink | null> {
  if (!isWellFormedToken(rawToken)) return null;
  const db = options.db ?? getDb();

  const [row] = await db
    .select({
      userId: verificationTokens.userId,
      newEmail: verificationTokens.newEmail,
      email: users.email,
      emailVerifiedAt: users.emailVerifiedAt,
      passwordHash: users.passwordHash,
    })
    .from(verificationTokens)
    .innerJoin(users, eq(users.id, verificationTokens.userId))
    .where(
      and(
        eq(verificationTokens.tokenHash, hashToken(rawToken)),
        eq(verificationTokens.purpose, purpose),
        isNull(verificationTokens.consumedAt),
        gt(verificationTokens.expiresAt, new Date()),
      ),
    )
    .limit(1);
  if (!row) return null;

  const address = purpose === "email_change" ? row.newEmail : row.email;
  if (!address) return null;
  return {
    userId: row.userId,
    address,
    proved: row.emailVerifiedAt !== null,
    credential: row.passwordHash ? passwordCredential(row.passwordHash) : null,
  };
}

/**
 * Whether a spent link has already had the effect it was sent for.
 *
 * What a second press of the same button is answered with: the first spent
 * the link, and "no longer valid" would tell somebody whose address has just
 * been confirmed that it had not been. Asked of the account as it is now, so a
 * link that was spent by being replaced or called off is still a dead one.
 */
export async function addressLinkIsDone(
  rawToken: string,
  purpose: AddressLinkPurpose,
  options: { db?: Database } = {},
): Promise<boolean> {
  if (!isWellFormedToken(rawToken)) return false;
  const db = options.db ?? getDb();

  const [row] = await db
    .select({ id: verificationTokens.id })
    .from(verificationTokens)
    .innerJoin(users, eq(users.id, verificationTokens.userId))
    .where(
      and(
        eq(verificationTokens.tokenHash, hashToken(rawToken)),
        eq(verificationTokens.purpose, purpose),
        isNotNull(verificationTokens.consumedAt),
        gt(verificationTokens.expiresAt, new Date()),
        isNotNull(users.emailVerifiedAt),
        purpose === "email_change"
          ? eq(sql`lower(${users.email})`, verificationTokens.newEmail)
          : undefined,
      ),
    )
    .limit(1);
  return row !== undefined;
}

export async function sendVerificationEmail(
  userId: string,
  email: string,
  options: { db?: Database; locale?: string | null } = {},
): Promise<void> {
  const env = getEnv();
  if (!env.smtpEnabled) return;

  const token = await issueVerificationToken(
    userId,
    "email_verification",
    EMAIL_VERIFICATION_TTL_MS,
    options,
  );

  await sendMail({
    to: email,
    ...renderVerifyEmail({
      locale: options.locale,
      origin: env.appOrigin,
      url: `${env.appOrigin}/verify-email?token=${token}`,
    }),
  });
}

/**
 * Confirms a new account's address, for somebody who knows its password.
 *
 * The link says who reads the inbox. It does not say whose the account is: an
 * address nobody has proved can be registered again by anybody who types it,
 * and the row is then theirs, password and all (`reclaimUnclaimedAccount`).
 * So `credential` is the password the caller has reason to think is this
 * person's own — typed just now, or set by this very browser — and unless it
 * is still the one on the account, nothing is confirmed and the link is not
 * spent. Proving an address never leaves standing a password that the person
 * proving it did not choose.
 */
export async function verifyEmail(
  rawToken: string,
  credential: string,
  options: { db?: Database } = {},
): Promise<{ userId: string } | null> {
  if (!isWellFormedToken(rawToken)) return null;
  const db = options.db ?? getDb();
  // Spent and acted on together, so a second request for the same link waits
  // for the first and then finds its work done; see `addressLinkIsDone`.
  const consumed = await db.transaction(async (tx) => {
    // The row is held from here on, so the password cannot be replaced
    // between being compared and being kept.
    const [account] = await tx
      .select({ passwordHash: users.passwordHash })
      .from(users)
      .innerJoin(verificationTokens, eq(verificationTokens.userId, users.id))
      .where(
        and(
          eq(verificationTokens.tokenHash, hashToken(rawToken)),
          eq(verificationTokens.purpose, "email_verification"),
        ),
      )
      .for("update", { of: users });
    if (
      !account?.passwordHash ||
      passwordCredential(account.passwordHash) !== credential
    ) {
      return null;
    }

    const spent = await consumeVerificationToken(
      rawToken,
      "email_verification",
      { db: tx },
    );
    // Anything that got into the account before its address was proved goes
    // now; see `proveAddress`. The password is the one thing that stays.
    if (spent) {
      await proveAddress(spent.userId, { db: tx, password: "keep" });
    }
    return spent;
  });
  if (!consumed) return null;
  // Whose address was just proved, so the link can sign them in.
  return { userId: consumed.userId };
}

/**
 * The same, for a browser that did not register: the password chosen at
 * sign-up is asked for, and checked as the sign-in form checks one.
 *
 * `refused` spends nothing, so a mistyped password costs a second try and not
 * a second mail. An account with no password, or a disabled one, is refused in
 * the same words after the same work. Rate limits are the caller's, as they
 * are for `signInWithPassword`.
 */
export async function verifyEmailWithPassword(
  rawToken: string,
  password: string,
  options: { db?: Database } = {},
): Promise<"confirmed" | "refused" | "invalid"> {
  if (!isWellFormedToken(rawToken)) return "invalid";
  const db = options.db ?? getDb();

  const [row] = await db
    .select({
      passwordHash: users.passwordHash,
      disabledAt: users.disabledAt,
    })
    .from(verificationTokens)
    .innerJoin(users, eq(users.id, verificationTokens.userId))
    .where(
      and(
        eq(verificationTokens.tokenHash, hashToken(rawToken)),
        eq(verificationTokens.purpose, "email_verification"),
        isNull(verificationTokens.consumedAt),
        gt(verificationTokens.expiresAt, new Date()),
      ),
    )
    .limit(1);

  const matches = await verifyPassword(
    password,
    row?.passwordHash ?? (await getDummyHash()),
  );
  if (!row) return "invalid";
  if (!row.passwordHash || !matches || row.disabledAt) return "refused";

  const confirmed = await verifyEmail(
    rawToken,
    passwordCredential(row.passwordHash),
    { db },
  );
  return confirmed ? "confirmed" : "invalid";
}

/**
 * Starts a password reset.
 *
 * Always resolves successfully, whether or not the address is registered —
 * otherwise this endpoint becomes a way to enumerate accounts. That goes for
 * the time it takes as well as for what it says: the token and the mail are
 * only ever made for an account, so they go through `deliver`, which the
 * request paths set to run after the answer has gone (see `deliver.ts`).
 */
export async function requestPasswordReset(
  email: string,
  options: {
    db?: Database;
    /** Language the person was reading when they asked. */
    locale?: string | null;
    deliver?: Deliver;
  } = {},
): Promise<void> {
  const env = getEnv();
  if (!env.smtpEnabled) {
    throw new AuthError(
      "Password recovery needs email, which is not configured on this instance. Ask the administrator for help.",
      "mailNotConfigured",
    );
  }

  const db = options.db ?? getDb();
  const normalized = normalizeEmail(email);

  /*
   * One inbox's share, spent here rather than at the boundary because what
   * it decides is not a refusal but whether anything is issued at all. Past
   * it the answer is the ordinary one and no token is minted — minting one
   * would supersede the link the owner may be about to open, which is the
   * attack this stops. Spent for every address, before the lookup, so it
   * behaves the same whether anybody is there or not.
   */
  const recipient = await consumeRateLimit("passwordResetEmail", normalized);
  if (!recipient.allowed) {
    logger.info(
      { reason: "recipient-limit" },
      "Password reset not mailed; this address has had its share for now",
    );
    return;
  }

  const [row] = await db
    .select({ id: users.id, email: users.email, locale: users.locale })
    .from(users)
    .where(eq(sql`lower(${users.email})`, normalized))
    .limit(1);

  if (!row) {
    logger.info(
      { reason: "unknown-address" },
      "Password reset requested for an address with no account",
    );
    return;
  }

  const deliver: Deliver = options.deliver ?? ((work) => work());
  await deliver(async () => {
    const token = await issueVerificationToken(
      row.id,
      "password_reset",
      PASSWORD_RESET_TTL_MS,
      { db },
    );

    await sendMail({
      to: row.email,
      ...renderPasswordResetEmail({
        // The account's own language, so a reset mail reads the same as the
        // app — falling back to the language the request was made in, which
        // for an account that has never touched the switcher is the only
        // signal there is.
        locale: row.locale ?? options.locale,
        origin: env.appOrigin,
        url: `${env.appOrigin}/reset-password?token=${token}`,
      }),
    });
  });
}

export async function resetPassword(
  rawToken: string,
  newPassword: string,
  options: { db?: Database } & SecurityNoticeOptions = {},
): Promise<boolean> {
  /*
   * Without the identity, deliberately.
   *
   * Who this token belongs to is not known until it has been spent, and
   * spending it to find out would mean a password refused for containing
   * somebody's own name also costs them their link. The length and
   * common-password rules are the ones an attacker cares about and they both
   * run here; the name check is a nudge at the point of choosing, and it is
   * not worth a dead token.
   */
  assertPasswordPolicy(newPassword);
  const db = options.db ?? getDb();

  const consumed = await consumeVerificationToken(rawToken, "password_reset", {
    db,
  });
  if (!consumed) return false;
  const { userId } = consumed;

  const passwordHash = await hashPassword(newPassword);
  await db.transaction(async (tx) => {
    /*
     * The link was opened from the inbox, so this proves the address like any
     * other — and for an account that never had it proved, it is the first
     * time. Everything that got in before that goes, passkeys included; see
     * `proveAddress`. It is also what makes the password just chosen usable:
     * `signInWithPassword` refuses an unproved address wherever mail is on.
     */
    await proveAddress(userId, { db: tx, password: "keep" });
    await tx
      .update(users)
      .set({ passwordHash, updatedAt: new Date() })
      .where(eq(users.id, userId));

    /*
     * And on every account, proved or not, what a session held for a few
     * minutes by somebody else can leave behind. A reset is what the owner is
     * told to do when they suspect exactly that, so it has to be the thing
     * that ends it.
     */
    await endBorrowedAccess(userId, { db: tx });
  });
  logger.info({ userId }, "Password reset completed");
  await sendSecurityNotice(userId, "passwordSet", { ...options, db });
  return true;
}

/**
 * Changing a password from the Security screen.
 *
 * `currentSessionToken` is the cookie of whoever is asking, and every other
 * session for the account ends when the password does. Somebody changing their
 * password is usually answering a suspicion, and a new password that leaves the
 * old sessions signed in answers nothing — there is no device list in this app,
 * so this is the only gesture that evicts anyone.
 *
 * Every connected AI assistant ends with them, for the same reason. Allowing
 * one needs nothing but a live session, and its refresh token lasts ninety
 * days, so a session borrowed for five minutes could leave behind a connection
 * that outlived the very change meant to evict the borrower. The owner
 * reconnects the assistants they meant to keep, one Allow each. An email change
 * still waiting for its link goes too, or the borrower's inbox would become the
 * account's an hour later. API keys, backups and push are left alone: recovery
 * is what takes those back.
 *
 * Optional, and omitting it signs the caller out as well. A caller that cannot
 * name its own session should lose it rather than be guessed at.
 */
export async function changePassword(
  userId: string,
  currentPassword: string,
  newPassword: string,
  options: {
    db?: Database;
    currentSessionToken?: string;
  } & SecurityNoticeOptions = {},
): Promise<void> {
  const db = options.db ?? getDb();

  const [row] = await db
    .select({
      passwordHash: users.passwordHash,
      email: users.email,
      name: users.name,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  // After the read rather than before it: this is the one password path that
  // already knows whose account it is, so the full policy — the name check
  // included — costs nothing extra here.
  assertPasswordPolicy(newPassword, { email: row?.email, name: row?.name });

  if (!row?.passwordHash) {
    throw new AuthError(
      "This account does not have a password set.",
      "noPassword",
    );
  }
  if (!(await verifyPassword(currentPassword, row.passwordHash))) {
    throw new AuthError(
      "Your current password is not correct.",
      "wrongPassword",
    );
  }

  await db
    .update(users)
    .set({
      passwordHash: await hashPassword(newPassword),
      updatedAt: new Date(),
    })
    .where(eq(users.id, userId));

  // Everyone signed in with the old password, except the browser that just
  // typed the new one.
  const ended = await revokeOtherSessionsForUser(
    userId,
    options.currentSessionToken,
    { db },
  );
  // And every assistant, with any code waiting to be exchanged for one.
  const disconnected = await disconnectAll(userId, { db });
  await endPendingEmailChanges(userId, { db });
  logger.info(
    { userId, ended, disconnected },
    "Password changed; other sessions and assistant connections revoked",
  );
  await sendSecurityNotice(userId, "passwordSet", { ...options, db });
}

/**
 * Giving a passkey-only account its first password, from the Security screen.
 *
 * The other half of `changePassword`: that one needs a password to check a
 * request against and refuses an account that has none, which left such an
 * account with no way to add one. The "Set one" pill used to send it down the
 * reset path, and that path turns a signed-in reader away to the dashboard —
 * and, on an instance with no mail server, has nothing to mail.
 *
 * A live session is the proof, the same one that already lets the account
 * register another passkey. What it must not be is a quiet way for a borrowed
 * session to leave a credential behind, so it ends what a password change
 * ends: every other session, every connected assistant and any email change
 * still waiting for its link.
 *
 * Refuses an account that already has a password. That is `changePassword`'s
 * job and it needs the current one; letting this overwrite would be a way to
 * change a password without knowing it. The write is conditional on the hash
 * still being empty, so two requests racing cannot both win.
 */
export async function setFirstPassword(
  userId: string,
  newPassword: string,
  options: {
    db?: Database;
    currentSessionToken?: string;
  } & SecurityNoticeOptions = {},
): Promise<void> {
  const db = options.db ?? getDb();

  const [row] = await db
    .select({
      passwordHash: users.passwordHash,
      email: users.email,
      name: users.name,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  assertPasswordPolicy(newPassword, { email: row?.email, name: row?.name });

  if (row?.passwordHash) {
    throw new AuthError(
      "This account already has a password.",
      "passwordAlreadySet",
    );
  }

  const written = await db
    .update(users)
    .set({
      passwordHash: await hashPassword(newPassword),
      updatedAt: new Date(),
    })
    .where(and(eq(users.id, userId), isNull(users.passwordHash)))
    .returning({ id: users.id });
  if (written.length === 0) {
    throw new AuthError(
      "This account already has a password.",
      "passwordAlreadySet",
    );
  }

  const ended = await revokeOtherSessionsForUser(
    userId,
    options.currentSessionToken,
    { db },
  );
  const disconnected = await disconnectAll(userId, { db });
  await endPendingEmailChanges(userId, { db });
  logger.info(
    { userId, ended, disconnected },
    "First password set; other sessions and assistant connections revoked",
  );
  await sendSecurityNotice(userId, "passwordSet", { ...options, db });
}

/**
 * Starts a change of the account's email address.
 *
 * Two messages go out, and both matter:
 *
 *  - to the *new* address, a link that is the only thing which can complete
 *    the change. Nothing moves until someone proves they read that inbox, so a
 *    typo costs a bounced mail rather than an account nobody can sign in to.
 *  - to the *old* address, a notice that the change was asked for. Sent at
 *    request time rather than on completion, because its whole purpose is to
 *    reach the account holder while there is still something to be done about
 *    it — the address it lands in is the one that still works.
 *
 * The notice is sent first for the same reason: if delivery fails, the request
 * fails, and the token that was issued a moment earlier is simply never mailed
 * to anyone. A change is never made quietly.
 *
 * An instance without SMTP cannot do either, so it does not offer the flow at
 * all — the same answer password recovery gives.
 */
export async function requestEmailChange(
  userId: string,
  newEmail: string,
  options: {
    db?: Database;
    /** Language the person was reading when they asked. */
    locale?: string | null;
  } = {},
): Promise<void> {
  const env = getEnv();
  if (!env.smtpEnabled) {
    throw new AuthError(
      "Changing your email address needs email, which is not configured on this instance. Ask the administrator for help.",
      "mailNotConfigured",
    );
  }

  const db = options.db ?? getDb();
  const email = normalizeEmail(newEmail);

  const [current] = await db
    .select({ email: users.email, name: users.name, locale: users.locale })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!current) {
    throw new AuthError("Sign in to change your account.", "signInRequired");
  }

  if (normalizeEmail(current.email) === email) {
    throw new AuthError(
      "That is already the address on this account.",
      "emailUnchanged",
    );
  }

  /*
   * Reported now rather than after a round trip through an inbox, where the
   * only honest thing left to say would be "that link did not work". It tells
   * a signed-in reader nothing that registration does not already tell an
   * anonymous one — see the `emailTaken` refusal in `registerUser`.
   */
  const [taken] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(sql`lower(${users.email})`, email))
    .limit(1);
  if (taken) {
    throw new AuthError(
      "That email address is already registered. Try signing in instead.",
      "emailTaken",
    );
  }

  const token = await issueVerificationToken(
    userId,
    "email_change",
    EMAIL_CHANGE_TTL_MS,
    { db, newEmail: email },
  );

  // Both messages are for the same person, so both are written in the account's
  // language — or, failing a stored one, in the language they are reading now.
  const locale = current.locale ?? options.locale;
  await sendMail({
    to: current.email,
    ...renderEmailChangeNoticeEmail({
      locale,
      origin: env.appOrigin,
      newEmail: email,
      /*
       * Recovery, not a change-password screen: there is no such screen, and
       * this is the better answer anyway. The link mails *this* address — the
       * one the account still has, and the one whoever asked for the change
       * cannot read — and completing the reset ends every session, which puts
       * them out. A password form behind a session they may already hold would
       * not.
       */
      recoverUrl: `${env.appOrigin}/forgot-password`,
    }),
  });
  await sendMail({
    to: email,
    ...renderEmailChangeEmail({
      locale,
      origin: env.appOrigin,
      url: `${env.appOrigin}/confirm-email?token=${token}`,
    }),
  });

  logger.info({ userId }, "Email change requested");
}

export type EmailChangeOutcome = "changed" | "taken" | "invalid";

/**
 * Completes it.
 *
 * Reached from a link, so it cannot assume a session: the person may well be
 * reading their new inbox on a device this instance has never seen. The token
 * is the whole of the authorization, which is why it is single-use, expires in
 * hours, and carries the target address itself — the address is not something
 * the request gets to choose.
 *
 * Opening it is not enough, for the same reason: that person may not be who
 * asked. `/confirm-email` shows them a page first, unless the browser is
 * signed in to this very account, and calls this when they press the button.
 *
 * The address arrives verified, because having the link is the proof that
 * `sendVerificationEmail` would otherwise ask for separately.
 */
export async function confirmEmailChange(
  rawToken: string,
  options: { db?: Database } = {},
): Promise<EmailChangeOutcome> {
  const db = options.db ?? getDb();

  // Spent and acted on together, so a second request for the same link waits
  // for the first and then finds its work done; see `addressLinkIsDone`.
  const { outcome, userId } = await db.transaction(
    async (
      tx,
    ): Promise<{ outcome: EmailChangeOutcome; userId: string | null }> => {
      const consumed = await consumeVerificationToken(
        rawToken,
        "email_change",
        {
          db: tx,
        },
      );
      if (!consumed?.newEmail) return { outcome: "invalid", userId: null };
      const { userId, newEmail } = consumed;

      /*
       * Every session ends, this browser's included.
       *
       * The address on an account is its recovery channel: whoever holds it can
       * ask for a password reset and get one. Moving it is therefore the same
       * class of event as resetting the password, and it is a step in an account
       * takeover as often as it is housekeeping — so it should not leave a
       * previously-signed-in device holding a live session.
       *
       * Nothing is kept here, unlike a password change, because there is nothing
       * to keep: this link is opened wherever the new inbox is read, which is
       * frequently a device that has never signed in. The route already sends a
       * caller with no session to /sign-in, so the person who confirms on their
       * phone lands where they were going anyway — now with the new address.
       *
       * Everything else a borrowed session leaves goes with them, as on a reset
       * (`endBorrowedAccess`) — and here the links and codes already mailed matter
       * most, because they went to the address the account has just left.
       */
      try {
        // A savepoint of its own, so an address somebody else took leaves the
        // account untouched and the link spent all the same.
        await tx.transaction(async (change) => {
          await change
            .update(users)
            .set({
              email: newEmail,
              emailVerifiedAt: new Date(),
              updatedAt: new Date(),
            })
            .where(eq(users.id, userId));
          await endBorrowedAccess(userId, { db: change });
        });
      } catch (error) {
        // Somebody else registered the address while this link sat in an inbox.
        // The unique index is the authority; the check at request time was only
        // ever a courtesy.
        if (isUniqueViolation(error)) return { outcome: "taken", userId };
        throw error;
      }
      return { outcome: "changed", userId };
    },
  );

  if (outcome === "changed") logger.info({ userId }, "Email change confirmed");
  return outcome;
}

/**
 * Whether somebody is still in a group through a guest link.
 *
 * Live the way `redeemInvitation` reads it: not revoked, not lapsed, on a seat
 * that is still in the group and has no account on it. The closing account's
 * own seat has one until the DELETE, so it never counts as its own survivor.
 */
async function hasLiveGuest(db: Database, groupId: string): Promise<boolean> {
  const [live] = await db
    .select({ id: guestInvitations.id })
    .from(guestInvitations)
    .innerJoin(
      participants,
      eq(participants.id, guestInvitations.participantId),
    )
    .where(
      and(
        eq(guestInvitations.groupId, groupId),
        isNull(guestInvitations.revokedAt),
        or(
          isNull(guestInvitations.expiresAt),
          gt(guestInvitations.expiresAt, new Date()),
        ),
        isNull(participants.removedAt),
        isNull(participants.userId),
      ),
    )
    .limit(1);
  return live !== undefined;
}

/**
 * Closing an account for good.
 *
 * A real `DELETE`, not a flag. The schema was already built for it: everything
 * that *is* the account cascades away — sessions, passkeys, outside sign-in links,
 * pending tokens, push subscriptions, notifications and their preferences,
 * group membership — while everything that is *history* references a
 * `participant` rather than a user and is left standing. `participants.userId`
 * is `ON DELETE SET NULL`, and a participant carries its own `display_name`,
 * so every expense, split, settlement and receipt stays exactly where it was,
 * under the name it was recorded against. That is the promise the screen makes
 * and this is what keeps it.
 *
 * Deleting rather than disabling also releases the address. Somebody who
 * closes an account and thinks better of it a week later can sign up again;
 * a tombstone row holding `email` would have made that impossible, and the
 * account they lost is not one anybody can get back for them.
 *
 * Two things the cascades cannot decide on their own:
 *
 *  - **A group this account owned** would be left with no owner, which is not
 *    a crash but is a group nobody can rename, archive or manage. The
 *    longest-standing remaining member is promoted.
 *  - **A group with no other member at all** has just lost the only person who
 *    could open it — unless a guest still can. A participant holding a live
 *    invitation link is somebody using the group, with every financial power
 *    a member has, and the screen promised their expenses stay put; that
 *    group is kept, with no owner. Otherwise its remaining participants are
 *    names on a list, not accounts, so there is no one to promote and no way
 *    back in, and it goes with the account rather than becoming unreachable
 *    rows.
 *
 * What the account kept of groups that no longer exist goes too. A group that
 * goes with the account is deleted outright, not through `deleteGroup`, so it
 * is never held as a deleted group: its earlier versions cascade with it, at
 * once, because nobody is left to restore it and the person asked to leave.
 * And the groups this account deleted itself and still holds for their thirty
 * days (`deleted_groups`) cascade with the account, versions and all: an
 * account that has gone holds nothing here (`docs/design/group-snapshots.md`
 * §4.9).
 *
 * The avatar object is swept afterwards, outside the transaction: a bucket
 * that keeps one orphan is a smaller problem than a deletion that fails
 * because a bucket was briefly unreachable.
 */
export async function deleteAccount(
  userId: string,
  options: { db?: Database } = {},
): Promise<void> {
  const db = options.db ?? getDb();

  const [account] = await db
    .select({ avatarKey: users.avatarStorageKey })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (!account) return;

  // Filled in by the groups deleted below; see `storageKeysOfGroup`.
  const receipts: string[] = [];

  await db.transaction(async (tx) => {
    // Every group this account belongs to, with the role it holds there.
    const memberships = await tx
      .select({ groupId: groupMembers.groupId, role: groupMembers.role })
      .from(groupMembers)
      .where(eq(groupMembers.userId, userId));

    for (const membership of memberships) {
      const survivors = await tx
        .select({ id: groupMembers.id, userId: groupMembers.userId })
        .from(groupMembers)
        .where(
          and(
            eq(groupMembers.groupId, membership.groupId),
            ne(groupMembers.userId, userId),
          ),
        )
        .orderBy(groupMembers.joinedAt);

      if (survivors.length === 0) {
        if (await hasLiveGuest(tx, membership.groupId)) {
          // Nobody left with an account, but somebody still using the group
          // through their link. It stays, with nobody owning it — the state a
          // group started by a guest is in until its creator makes an account
          // — and the closing account's membership goes with the account.
          continue;
        }
        // Nobody left who could ever open it. Deleted here rather than by
        // `deleteGroup`, so its earlier versions go with it and are not held.
        receipts.push(...(await storageKeysOfGroup(tx, membership.groupId)));
        await tx.delete(groups).where(eq(groups.id, membership.groupId));
        continue;
      }

      if (membership.role === "owner") {
        await tx
          .update(groupMembers)
          .set({ role: "owner" })
          .where(eq(groupMembers.id, survivors[0].id));
      }
    }

    /*
     * The places it holds are about to be nobody's again. A link or session
     * still standing on one would open it from that moment, so they go first.
     */
    const held = await tx
      .select({ id: participants.id })
      .from(participants)
      .where(eq(participants.userId, userId))
      .for("no key update");
    const now = new Date();
    for (const place of held) {
      await retireSeatLinks(tx, place.id, now);
    }

    // The cascades do the rest; `participants.userId` goes null and keeps its
    // display name, which is what every expense in every group is written
    // against.
    await tx.delete(users).where(eq(users.id, userId));
  });

  // The receipts of a group that went with the account, swept the same way as
  // the avatar and for the same reason.
  await removeStoredReceipts(receipts);

  if (account.avatarKey) {
    try {
      await getStorage().delete(account.avatarKey);
    } catch (error) {
      logger.warn(
        {
          err: error,
          userId,
        },
        "Avatar object outlived the account that owned it",
      );
    }
  }

  logger.info({ userId }, "Account deleted");
}
