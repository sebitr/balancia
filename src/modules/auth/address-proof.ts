import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import {
  oauthIdentities,
  passkeys,
  payoutAddresses,
  payoutMethods,
  users,
  verificationTokens,
} from "@/lib/db/schema";
import { logger } from "@/lib/logger";
import { revokeAllApiTokensForUser } from "@/modules/api-tokens/service";
import { holdBackups, removeBackups } from "@/modules/backup/takeover";
import { deleteAllSubscriptions } from "@/modules/notifications/subscriptions";
import { revokeAllSessionsForUser } from "./sessions";

/**
 * The first time an address is proved, and what that takes away.
 *
 * An account can exist long before anybody has shown they read its inbox. A
 * passkey signup is the plain case: it takes the address on trust and signs the
 * new account in on the authenticator alone, which is right for the person
 * arriving — and means the address on the row may belong to somebody else
 * entirely. Nothing stops a stranger registering `you@example.com` with their
 * own passkey, and everything they add from then on hangs off a row that will
 * one day be yours.
 *
 * The owner of the inbox can always get in: a reset link or a sign-in code
 * turns the inbox into the account, which is what recovery is for. What they
 * must not inherit is a way in they did not make. So the first proof of an
 * address draws a line under the account. Every passkey, outside link, API key,
 * pending email change and session from before it goes, and the person who
 * proved it starts with only what the proof itself hands them — a password, or
 * one new session.
 *
 * And with the ways in go the ways out. A backup set up before the proof goes
 * on writing every group the account owns to whoever's cloud it names, under
 * whoever's key; a phone with push on is sent each expense; and an IBAN left
 * on the account is what everybody who owes the owner is told to pay. None of
 * them is a credential and all of them outlast one.
 *
 * All of them, not the ones a stranger would plausibly have left. A passkey
 * made by the owner's own signup and one made by somebody squatting the
 * address are the same ceremony and the same row; the one fact on the server
 * that tells them apart is who can read the inbox, and that is the fact being
 * established here. An owner who signed up with a passkey and proves the
 * address later loses that passkey too, and adds it again from the security
 * screen — a cost paid once, and the reason an operator switching SMTP on is
 * told to mark the addresses already there as verified first.
 *
 * Decided in the UPDATE's own predicate, so exactly one proof is ever the
 * first: two sign-in codes spent at once cannot both evict, and the second
 * cannot revoke the session the first has just been handed. The caller runs
 * this inside the transaction that does the rest of its work, so the address
 * is never verified with the old credentials still standing, even for a
 * moment.
 */
export async function proveAddress(
  userId: string,
  options: {
    db: Database;
    /**
     * What becomes of a password set before the proof, which each caller has
     * to say out loud rather than inherit.
     *
     * `drop` wherever the person proving the inbox need not be the person who
     * chose it — a code spent against an account somebody registered with a
     * password is the same squat as a passkey, and the rule
     * `reclaimUnclaimedAccount` already keeps applies. `keep` for the
     * confirmation link, which is only spent for somebody who has shown that
     * password to be theirs (`verifyEmail`), and for a reset, which replaces it in the same transaction.
     */
    password: "keep" | "drop";
    now?: Date;
  },
): Promise<boolean> {
  const { db } = options;
  const now = options.now ?? new Date();

  const [proved] = await db
    .update(users)
    .set({
      emailVerifiedAt: now,
      updatedAt: now,
      ...(options.password === "drop" ? { passwordHash: null } : {}),
    })
    .where(and(eq(users.id, userId), isNull(users.emailVerifiedAt)))
    .returning({ id: users.id });
  if (!proved) return false;

  const removedPasskeys = await db
    .delete(passkeys)
    .where(eq(passkeys.userId, userId))
    .returning({ id: passkeys.id });
  const removedLinks = await db
    .delete(oauthIdentities)
    .where(eq(oauthIdentities.userId, userId))
    .returning({ id: oauthIdentities.id });
  const revokedKeys = await revokeAllApiTokensForUser(userId, { db, now });
  await endPendingEmailChanges(userId, { db, now });
  const endedSessions = await revokeAllSessionsForUser(userId, { db });
  const removedBackups = await removeBackups(userId, { db });
  const forgottenDevices = await deleteAllSubscriptions(userId, { db });
  const removedPayouts = await db
    .delete(payoutMethods)
    .where(eq(payoutMethods.userId, userId))
    .returning({ id: payoutMethods.id });
  await db.delete(payoutAddresses).where(eq(payoutAddresses.userId, userId));

  logger.info(
    {
      userId,
      passkeys: removedPasskeys.length,
      outsideLinks: removedLinks.length,
      apiKeys: revokedKeys,
      sessions: endedSessions,
      backups: removedBackups,
      pushDevices: forgottenDevices,
      payoutMethods: removedPayouts.length,
    },
    "Address proved for the first time; earlier credentials removed",
  );
  return true;
}

/**
 * Ends everything a session held for a few minutes can have left behind.
 *
 * The one list, for the two moments an account whose address was already
 * proved is taken back: a password reset and a change of address. It is one
 * function because it was two lists, and what one of them forgot was still
 * running after the other had finished.
 *
 *  - every session;
 *  - every API key and connected assistant, which need only a session to make
 *    and carry on without it;
 *  - every link and code already mailed for the account. A pending change of
 *    address would carry the recovery channel off to another inbox, and a
 *    reset link sent to the old address would still open the account after it
 *    had moved to a new one;
 *  - every device push was turned on for, since a subscription does not record
 *    which session made it. The owner turns it back on, one tap a device;
 *  - every cloud backup, held until the owner says it is theirs.
 *
 * Passkeys and an outside link stay. They are the owner's own in the ordinary
 * case, and somebody who forgot a password should not have to enrol every
 * device again as well. They are listed on the security screen, one tap each,
 * for the owner who suspects more. Payout details stay for the same reason.
 *
 * Runs in the caller's transaction, beside the change it belongs to.
 */
export async function endBorrowedAccess(
  userId: string,
  options: { db: Database; now?: Date },
): Promise<void> {
  const { db } = options;
  const now = options.now ?? new Date();

  const sessions = await revokeAllSessionsForUser(userId, { db });
  const apiKeys = await revokeAllApiTokensForUser(userId, { db, now });
  await db
    .update(verificationTokens)
    .set({ consumedAt: now })
    .where(
      and(
        eq(verificationTokens.userId, userId),
        isNull(verificationTokens.consumedAt),
      ),
    );
  const pushDevices = await deleteAllSubscriptions(userId, { db });
  const backupsHeld = await holdBackups(userId, { db, now });

  logger.info(
    { userId, sessions, apiKeys, pushDevices, backupsHeld },
    "Account taken back; sessions, keys, mailed links and devices ended, backups held",
  );
}

/**
 * Spends every email change still waiting to be confirmed.
 *
 * A pending change is a credential in all but name: its link needs no session,
 * lands in whatever inbox the requester chose, and once opened moves the
 * account's recovery channel there. The notice mailed to the old address tells
 * the owner to reset their password if the change was not theirs — so the
 * reset has to be what stops it, or the advice is a trap. The session that
 * asked is gone by then; the link it left behind must go with it.
 *
 * Changing the password while signed in stops it for the same reason: that is
 * the other thing an owner does who has seen the notice, and it already ends
 * every session but their own.
 */
export async function endPendingEmailChanges(
  userId: string,
  options: { db: Database; now?: Date },
): Promise<void> {
  await options.db
    .update(verificationTokens)
    .set({ consumedAt: options.now ?? new Date() })
    .where(
      and(
        eq(verificationTokens.userId, userId),
        eq(verificationTokens.purpose, "email_change"),
        isNull(verificationTokens.consumedAt),
      ),
    );
}
