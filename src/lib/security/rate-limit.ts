import "server-only";
import { sql } from "drizzle-orm";
import { getDb, rowsAffected } from "@/lib/db/client";
import { rateLimits } from "@/lib/db/schema";
import { getEnv } from "@/lib/env";
import { rateLimitRefusals } from "@/lib/metrics/metrics";
import { rateLimitAddress } from "./client-address";

/**
 * Fixed-window rate limiting backed by PostgreSQL.
 *
 * Balancia has no Redis by design, and a self-hosted instance rarely needs
 * more than this: one upsert per attempt, counted inside a window truncated to
 * a fixed boundary. Slightly more permissive than a sliding window at window
 * edges, which is an acceptable trade for having no extra moving part.
 */

export interface RateLimitPolicy {
  /** Maximum attempts allowed within the window. */
  readonly limit: number;
  /** Window length in seconds. */
  readonly windowSeconds: number;
}

export type RateLimitBucket =
  | "signIn"
  | "signInEmail"
  | "passwordChange"
  | "signUp"
  | "signUpEmail"
  | "signUpTotal"
  | "proofOfWork"
  | "verifyCode"
  | "signInCode"
  | "signInCodeEmail"
  | "guestRedeem"
  | "guestGroup"
  | "joinRedeem"
  | "passwordReset"
  | "passwordResetEmail"
  | "emailChange"
  | "upload"
  | "export"
  | "receiptScan"
  | "rateLookup"
  | "parseText"
  | "passkeyChallenge"
  | "apiToken"
  | "agentRegister"
  | "agentToken"
  | "agentClientMetadata"
  | "agentWrite"
  | "liveEntry"
  | "pushSubscribe"
  | "pushTest"
  | "backupTest"
  | "backupRun"
  | "backupDownload"
  | "groupRestore"
  | "telemetryCrash"
  | "telemetryCrashTotal"
  | "telemetryTest"
  | "telemetryIngest";

/**
 * Default policies.
 *
 * The credential buckets are deliberately tight: they are what makes password
 * guessing and account enumeration expensive. `AUTH_RATE_LIMIT_MAX` raises the
 * credential limits for the one legitimate case where many attempts share an
 * address — an automated test suite against a private instance.
 */
function policies(): Record<RateLimitBucket, RateLimitPolicy> {
  const authMax = getEnv().AUTH_RATE_LIMIT_MAX;
  return {
    signIn: { limit: Math.max(10, authMax), windowSeconds: 300 },
    /*
     * The same guessing, counted on the address being guessed at rather than
     * on whoever is guessing.
     *
     * `signIn` is per client, and an attacker is not short of clients: a
     * proxy pool, a botnet or one IPv6 subscriber's /48 buys a fresh ten every
     * five minutes, every one of them aimed at the same account and every one
     * a 128 MB scrypt this instance pays for. Keyed on the address typed, the
     * guessing cannot be spread out.
     *
     * Spent for any address, registered or not, before the account is looked
     * up: the refusal arrives on the same attempt either way, in the same
     * sentence `signIn` gives, and says nothing about whether anybody is there.
     *
     * Twenty an hour is two full `signIn` windows for somebody who has
     * forgotten which password this was, and 480 guesses a day against a
     * password the policy has already made long and uncommon. The price is
     * that a stranger can spend it and shut somebody's password door for the
     * rest of the hour. The code, passkey and Apple doors are counted apart,
     * which is what keeps that an inconvenience rather than a lockout.
     */
    signInEmail: { limit: Math.max(20, authMax), windowSeconds: 3600 },
    /*
     * The Security screen's "current password", per account. Whoever reaches
     * it already holds a session, and that is exactly the case this is for: a
     * session taken from somebody must not become a free oracle for the one
     * thing it does not already give the thief — the password itself, to lock
     * the owner out with or to try somewhere else. Every attempt counts, a
     * refused new password included; ten an hour is room for both.
     */
    passwordChange: { limit: Math.max(10, authMax), windowSeconds: 3600 },
    /*
     * The sign-in options handout, which writes a challenge row every time it
     * answers. Autofill arms one on every visit to the sign-in page and again
     * whenever the tab comes back to the front, so this is reached by ordinary
     * readers doing nothing wrong — which is why it is sixty rather than the
     * ten `signIn` allows, and why exceeding it costs an unarmed dropdown
     * rather than an error anybody is shown.
     */
    passkeyChallenge: { limit: Math.max(60, authMax), windowSeconds: 600 },
    /*
     * Per address, and an address is a household: the people a group's link
     * is sent to are at one table, on one wifi, and they all sign up in the
     * same ten minutes. Five an hour refused the sixth of them with "Too many
     * attempts". Thirty clears any dinner and is still a rounding error next
     * to walking anything; the per-inbox and instance-wide ceilings below are
     * what actually stand in front of abuse.
     */
    signUp: { limit: Math.max(30, authMax), windowSeconds: 3600 },
    /*
     * The same ceiling, keyed on the address being signed up rather than on
     * whoever is asking.
     *
     * Every door here mails the address the *caller* typed — a confirmation
     * link or a six-digit code — so an unauthenticated stranger decides who
     * this instance writes to. Keyed by IP alone that is a mail cannon: a
     * modest pool of addresses buys five sends an hour each, all of them at
     * one inbox, and the reputation it costs is the operator's SMTP domain.
     * Keyed by recipient it cannot be aimed, however many addresses the
     * sender has.
     *
     * Wider than a day would strand somebody who genuinely mistyped twice;
     * three is enough for a typo and a correction and no kind of campaign.
     */
    signUpEmail: { limit: Math.max(3, authMax), windowSeconds: 86_400 },
    /*
     * And a ceiling across the whole instance, keyed on nothing.
     *
     * The two buckets above both assume the attacker is scarce in something —
     * addresses, or targets. A botnet is scarce in neither, and without a
     * total there is no number of accounts an instance cannot be made to
     * create overnight. Fifty an hour is far above what any self-hosted
     * deployment sees and far below what makes the database somebody's
     * plaything; `AUTH_RATE_LIMIT_MAX` lifts it for the test suite that
     * legitimately needs more.
     */
    signUpTotal: { limit: Math.max(50, authMax), windowSeconds: 3600 },
    // Handing out proof-of-work challenges is cheap but not free — each one is
    // a row. Generous enough that a reloaded form never notices.
    proofOfWork: { limit: Math.max(60, authMax), windowSeconds: 3600 },
    /*
     * The tightest bucket in the set, and the one doing the most work.
     *
     * A six-digit code is a million possibilities, which is only out of reach
     * while the number of attempts is. Ten tries an hour against an address
     * covers a misread digit and a retype; walking the space at that rate
     * would take longer than the code's ten-minute life by five orders of
     * magnitude. Keyed by address rather than by IP, so one attacker cannot
     * spend everybody's allowance and lock a deployment out of its own codes.
     */
    verifyCode: { limit: Math.max(10, authMax), windowSeconds: 3600 },
    // Asking for a code mails a stranger's inbox on an unauthenticated say-so,
    // so it is held to the same ceiling as a password reset.
    signInCode: { limit: Math.max(5, authMax), windowSeconds: 3600 },
    passwordReset: { limit: Math.max(5, authMax), windowSeconds: 3600 },
    /*
     * Those two again, keyed on the inbox being written to rather than on
     * whoever asked — the `signUpEmail` argument, and one thing worse. Each
     * request supersedes the link or code before it, so a stream of them
     * aimed at one address did not only fill an inbox: it kept whatever its
     * owner had just been sent permanently dead.
     *
     * Three an hour is a mail that did not arrive, one that did, and a spare.
     * Past that the request is answered exactly as one that went out, and
     * nothing is issued (see `requestPasswordReset`): the newest link stays
     * the live one, and the caller — who may not own the address — learns
     * nothing about it, not even that somebody else has been asking.
     */
    passwordResetEmail: { limit: Math.max(3, authMax), windowSeconds: 3600 },
    signInCodeEmail: { limit: Math.max(3, authMax), windowSeconds: 3600 },
    // Keyed by account rather than by address: each attempt mails a stranger's
    // inbox on a signed-in person's say-so, so the ceiling belongs to whoever
    // is asking. Room for a typo and a correction, not for a mail campaign.
    emailChange: { limit: Math.max(5, authMax), windowSeconds: 3600 },
    guestRedeem: { limit: 20, windowSeconds: 600 },
    // Starting a group with no account writes a group, a participant, a
    // link and an invitation on nobody's say-so. Ten an hour from one place
    // is a household trying it out; a bot writing rows is what this refuses.
    guestGroup: { limit: 10, windowSeconds: 3600 },
    // One group link is opened by everyone it was sent to, so the ceiling has
    // to clear a whole household on one address. Still far under what walking
    // the token space would need.
    joinRedeem: { limit: 40, windowSeconds: 600 },
    upload: { limit: 60, windowSeconds: 600 },
    /*
     * A group's whole history, built in memory and zipped in one request, is
     * the most expensive thing a reader can ask this server for. Keyed by who
     * is asking and which group, rather than by address, so a household
     * behind one router does not share it. Ten an hour is every format of
     * that group three times over.
     */
    export: { limit: 10, windowSeconds: 3600 },
    // Tighter than `upload`, because each one is an outbound call the
    // operator is billed for. Enough to scan a dinner's worth of receipts and
    // retry the ones that came out wrong; not enough to run up a bill.
    receiptScan: { limit: 20, windowSeconds: 600 },
    // Generous: a form re-asks whenever the currency or date changes, and the
    // answers are cached, so this only has to stop outright abuse.
    rateLookup: { limit: 240, windowSeconds: 600 },
    // A parse is a regular expression over one sentence — no outbound call, no
    // row written, nothing to bill. The ceiling is here so the endpoint cannot
    // be used as free CPU, and it is set high because a shortcut run from a
    // share sheet is a burst: somebody pasting a bank's month of texts in one
    // sitting should not be told to come back later.
    parseText: { limit: 120, windowSeconds: 600 },
    /*
     * One API key's requests, keyed by the key's row id.
     *
     * Not a credential bucket: the key has already been resolved by the time
     * this is spent, so there is nothing here to guess. What it bounds is a
     * key that has escaped — pasted into a public repository, or left on a
     * device somebody sold — being used to walk a group's history as fast as
     * the instance will serve it.
     *
     * Keyed by token id rather than by IP because a key is a *thing*, and the
     * useful ceiling is on the thing rather than on wherever it happens to be
     * running: a wall tablet and a cron job on the same home connection should
     * not spend each other's allowance, and a key used from a rotating address
     * should not escape one. Six hundred in ten minutes is a request a second
     * sustained, which is far above a Shortcut, a nightly export or a tablet
     * refreshing every ten seconds, and far below anything worth doing with a
     * stolen key.
     */
    apiToken: { limit: 600, windowSeconds: 600 },
    /*
     * Registering an AI agent as an OAuth client, which anybody who can reach
     * the server may do and which writes a row. Every connector added from
     * Claude or ChatGPT registers afresh, so the allowance has to clear a
     * household connecting a few of them; thirty an hour per address is that,
     * and nowhere near a loop filling the table.
     *
     * Keyed by address only for lack of anything better — there is no account
     * yet, which is the point of the endpoint. There is deliberately no
     * ceiling across the whole instance: it would be a way for anybody with a
     * few addresses to stop every real person connecting anything. What bounds
     * the table is `capUnusedClients`, which drops the oldest registration
     * nobody has allowed, and refuses nobody.
     */
    agentRegister: { limit: 30, windowSeconds: 3600 },
    /*
     * The token endpoint, keyed by the client asking. Not by address: the
     * hosted clients exchange and refresh from a handful of shared addresses,
     * and a per-address ceiling would make one busy afternoon of Claude users
     * everybody's problem. A client is one connection of one person, which is
     * the unit worth bounding. A connection refreshes once an hour; this is
     * room for a retry storm and not for a thief hammering a guessed token.
     */
    agentToken: { limit: 120, windowSeconds: 600 },
    /*
     * Fetching an application's client metadata document, per address of
     * whoever opened the authorization link. Counted only when the document is
     * not already cached, so a person connecting Claude spends one. Every miss
     * is an outbound request to an address a stranger chose, which is what
     * this bounds: a link opened in a loop with a new `client_id` each time.
     */
    agentClientMetadata: { limit: 20, windowSeconds: 600 },
    /*
     * What an AI assistant may change, per connection or key, on top of
     * `apiToken`. Every write notifies the other members of a group, so a
     * connection that has been talked into writing — by text somebody put in an
     * expense description, say — costs other people attention for as long as it
     * is let. A hundred changes an hour is a statement's worth of receipts typed
     * in one sitting and nowhere near a loop.
     */
    agentWrite: { limit: 100, windowSeconds: 3600 },
    /*
     * What an open entry form says about itself, per person. It speaks every
     * twenty seconds and after each pause in the typing, so somebody who never
     * stops comes to about fifty a minute at the very most.
     */
    liveEntry: { limit: 600, windowSeconds: 600 },
    // Subscribing happens once per device, plus the odd re-subscribe when a
    // browser rotates an endpoint.
    pushSubscribe: { limit: 30, windowSeconds: 600 },
    // A test notification costs an outbound request to a push service, so it
    // is the one notification endpoint worth keeping on a short leash.
    pushTest: { limit: 5, windowSeconds: 600 },
    // "Test connection" makes this server connect, with credentials a person
    // just typed, to an address they just typed. A form field is the cheapest
    // way there is to aim an outbound connection, so it is kept on a short
    // leash — enough for a typo, a correction and a retry.
    backupTest: { limit: 10, windowSeconds: 600 },
    // "Back up now" queues real work: every group exported, encrypted and
    // uploaded. A few an hour is plenty for someone checking it works.
    backupRun: { limit: 6, windowSeconds: 3600 },
    // Reading a backup back from the cloud, for the restore screen. Each is a
    // download through this server of a file the size of the whole backup.
    backupDownload: { limit: 20, windowSeconds: 3600 },
    // Making a group out of one in a backup, and the look at what it would
    // bring back that comes before it. Each reads a whole group's JSON and
    // the second writes a group, so a handful an hour is a person restoring
    // what they lost and anything more is not.
    groupRestore: { limit: 30, windowSeconds: 3600 },
    // One report per error class per hour. The second occurrence of a failure
    // adds nothing the first did not say, and an instance in a crash loop must
    // not turn itself into a load generator.
    telemetryCrash: { limit: 1, windowSeconds: 3600 },
    // …and a ceiling across all classes, so a hundred *different* errors in an
    // hour is still a handful of requests.
    telemetryCrashTotal: { limit: 24, windowSeconds: 86_400 },
    // "Send test report" in the administration UI, per administrator.
    telemetryTest: { limit: 5, windowSeconds: 3600 },
    // The collector's own limit, keyed by a salted hash of the source address
    // rather than the address (see the telemetry ingest route). Generous: a
    // NAT or a university may legitimately be many installations.
    telemetryIngest: { limit: 60, windowSeconds: 3600 },
  };
}

export interface RateLimitResult {
  readonly allowed: boolean;
  readonly remaining: number;
  readonly retryAfterSeconds: number;
}

function windowStart(policy: RateLimitPolicy, now: Date): Date {
  const windowMs = policy.windowSeconds * 1000;
  return new Date(Math.floor(now.getTime() / windowMs) * windowMs);
}

/**
 * Records an attempt and reports whether it is allowed.
 *
 * `key` should identify the actor as narrowly as is safe — usually the client
 * IP, or the IP plus a token prefix. Never pass a raw token: this value is
 * stored.
 *
 * A key that is a client address is counted by `rateLimitAddress` — an IPv6
 * client by its /64 — here rather than at each call site, so a limit added
 * tomorrow cannot forget to. `getClientIp` keeps returning the address itself,
 * for the session rows and logs that want to know where somebody really was.
 * Every other key, being no kind of address, is stored as given.
 */
export async function consumeRateLimit(
  bucketName: RateLimitBucket,
  key: string,
  options: { now?: Date } = {},
): Promise<RateLimitResult> {
  const policy = policies()[bucketName];
  const now = options.now ?? new Date();
  const start = windowStart(policy, now);
  const bucket = `${bucketName}:${rateLimitAddress(key)}`;

  const db = getDb();
  const [row] = await db
    .insert(rateLimits)
    .values({ bucket, windowStart: start, count: 1, updatedAt: now })
    .onConflictDoUpdate({
      target: [rateLimits.bucket, rateLimits.windowStart],
      set: {
        count: sql`${rateLimits.count} + 1`,
        updatedAt: now,
      },
    })
    .returning({ count: rateLimits.count });

  const count = row?.count ?? 1;
  const allowed = count <= policy.limit;
  // The bucket name is a literal from the union above, so this label is
  // bounded like every other one. Counted here rather than at the call sites
  // because a refusal nobody records is an attack nobody sees: this is the
  // only place that knows a limit was hit.
  if (!allowed) rateLimitRefusals().increment({ bucket: bucketName });
  const windowEnd = start.getTime() + policy.windowSeconds * 1000;
  const retryAfterSeconds = Math.max(
    1,
    Math.ceil((windowEnd - now.getTime()) / 1000),
  );

  return {
    allowed,
    remaining: Math.max(0, policy.limit - count),
    retryAfterSeconds: allowed ? 0 : retryAfterSeconds,
  };
}

/** Deletes windows that can no longer be hit. Called by a scheduled job. */
export async function pruneRateLimits(olderThan: Date): Promise<number> {
  const db = getDb();
  const result = await db
    .delete(rateLimits)
    .where(sql`${rateLimits.windowStart} < ${olderThan}`);
  return rowsAffected(result);
}

export class RateLimitedError extends Error {
  /**
   * Translated by the Server Action funnel; see `lib/actions.ts` and
   * `lib/server-errors.ts`, which reads `params` for the sentence's number.
   */
  readonly code = "rateLimitedFor";
  /** How long to wait, rounded up to whole minutes: "try again later" is
   * not an instruction anybody can follow, and the bucket knows the answer. */
  readonly params: { readonly minutes: number };

  constructor(readonly retryAfterSeconds: number) {
    const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
    super(
      `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`,
    );
    this.name = "RateLimitedError";
    this.params = { minutes };
  }
}

/**
 * The three ceilings account creation stands behind, spent in one call.
 *
 * Reached through `security/signup-guard.ts` rather than directly, which is
 * what keeps the four front doors — the web form, the mobile API, the passkey
 * ceremony and the emailed code — behind the same policy. One of them growing
 * a limit the others did not is the failure this shape exists to prevent.
 *
 * The instance ceiling goes first, so a flood cannot also burn through the two
 * narrower allowances on its way to being refused.
 */
export async function enforceSignUpLimits(
  ipAddress: string,
  email: string,
): Promise<void> {
  const attempts: readonly [RateLimitBucket, string][] = [
    ["signUpTotal", "instance"],
    ["signUp", ipAddress],
    // Lowercased, never normalised further: this is a rate-limit key, not an
    // identity, and it must not need the auth module to compute.
    ["signUpEmail", email.trim().toLowerCase()],
  ];

  for (const [bucket, key] of attempts) {
    const limit = await consumeRateLimit(bucket, key);
    if (!limit.allowed) throw new RateLimitedError(limit.retryAfterSeconds);
  }
}

/**
 * The two ceilings a password is guessed against, spent before scrypt runs.
 *
 * Shared by the web's sign-in action and the mobile session route, for the
 * reason `enforceSignUpLimits` is shared: a door that grew a limit the other
 * did not would be the door everybody used.
 *
 * The caller first, so an attacker already refused for hammering from one
 * place does not go on spending the allowance of the account they are aiming
 * at — that allowance is its owner's too.
 */
export async function enforcePasswordSignInLimits(
  ipAddress: string,
  email: string,
): Promise<void> {
  const attempts: readonly [RateLimitBucket, string][] = [
    ["signIn", ipAddress],
    // Lowercased like `signUpEmail`, so a change of case is not a new
    // allowance for the same account.
    ["signInEmail", email.trim().toLowerCase()],
  ];

  for (const [bucket, key] of attempts) {
    const limit = await consumeRateLimit(bucket, key);
    if (!limit.allowed) throw new RateLimitedError(limit.retryAfterSeconds);
  }
}
