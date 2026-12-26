import "server-only";
import { and, eq, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { readerLocale } from "@/i18n/emails";
import type { AppLocale } from "@/i18n/locales";
import type { Database } from "@/lib/db/client";
import { getDb } from "@/lib/db/client";
import {
  expenseComments,
  expenses,
  groupMembers,
  notifications,
  reminders,
  users,
} from "@/lib/db/schema";
import { getEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import {
  AuthorizationError,
  authorizeGroup,
  type UserActor,
} from "@/lib/security/authorization";
import { renderWaitingEmail } from "@/modules/auth/emails/templates";
import { sendMail } from "@/modules/auth/mailer";
import { loadGroupBalances } from "@/modules/balances/service";
import { listWaitingMerges } from "@/modules/groups/merge";
import { listSeatRequests } from "@/modules/join/requests";
import {
  emailsWaitingNotifications,
  getPreferences,
  listQuietGroups,
} from "./service";
import type { NotificationEntry, NotificationPayload } from "./types";
import { waitingLine } from "./waiting-line";

/**
 * Emailing somebody about what waits for them and they have not read.
 *
 * `email_due_at` says when each notification is due, and a run takes one
 * person at a time: everything due for them is claimed and judged in one
 * transaction, and the email leaves after it has committed. The claim holds
 * the person's own row, so two processes never write to the same person at
 * once, and it is written down before anything is sent — a process that dies
 * in the middle of a send loses that email rather than sending it twice. The
 * notification is in the inbox either way.
 */

const MINUTE_MS = 60_000;

/** Between two emails to one person. */
const AT_MOST_EVERY_MS = 60 * MINUTE_MS;

/**
 * The wait after a failed send is the notification's own age, so it doubles
 * each time, within these. It grows because a server that takes the message
 * and is too slow to say so looks like one that failed, and each try is then
 * one more copy.
 */
const RETRY_MIN_MS = 10 * MINUTE_MS;
const RETRY_MAX_MS = 120 * MINUTE_MS;

/** Older than this is no longer worth an email. */
const GIVE_UP_AFTER_MS = 24 * 60 * MINUTE_MS;

export interface WaitingEmailsReport {
  readonly sent: number;
  readonly failed: number;
}

export async function sendWaitingEmails(
  options: { db?: Database; now?: Date; signal?: AbortSignal } = {},
): Promise<WaitingEmailsReport> {
  const report = { sent: 0, failed: 0 };
  if (!emailsWaitingNotifications()) return report;
  const db = options.db ?? getDb();
  const clock = () => options.now ?? new Date();

  // Read since, or given up on. Here rather than when the reader reads, so
  // that nothing which marks a notification read has to know about email.
  const start = clock();
  await db
    .update(notifications)
    .set({ emailDueAt: null })
    .where(
      and(
        isNotNull(notifications.emailDueAt),
        or(
          isNotNull(notifications.readAt),
          lte(
            notifications.createdAt,
            new Date(start.getTime() - GIVE_UP_AFTER_MS),
          ),
        ),
      ),
    );

  const people = await db
    .select({ userId: notifications.userId })
    .from(notifications)
    .innerJoin(users, eq(users.id, notifications.userId))
    .where(and(lte(notifications.emailDueAt, start), mayBeEmailed(start)))
    .groupBy(notifications.userId)
    .orderBy(sql`min(${notifications.emailDueAt})`);

  for (const { userId } of people) {
    if (options.signal?.aborted) break;
    try {
      const outcome = await emailOne(db, userId, clock());
      if (outcome) report[outcome] += 1;
    } catch (error) {
      // One person's trouble is not the next one's.
      logger.error(
        { err: error, userId },
        "Could not work out what waits for somebody",
      );
    }
  }
  return report;
}

/** Whether the last email to a person is long enough ago for another. */
function mayBeEmailed(now: Date) {
  return or(
    isNull(users.notificationEmailsAfter),
    lte(users.notificationEmailsAfter, now),
  );
}

async function emailOne(
  db: Database,
  userId: string,
  now: Date,
): Promise<"sent" | "failed" | null> {
  const claim = await db.transaction((tx) => claimFor(tx, userId, now));
  if (!claim) return null;
  const { reader, waiting } = claim;

  try {
    const origin = getEnv().appOrigin;
    await sendMail({
      to: reader.email,
      ...renderWaitingEmail({
        locale: reader.language,
        origin,
        url: `${origin}/notifications`,
        lines: waiting.map((entry) => entry.line),
      }),
      // A person did not write this, so an absence note need not answer it.
      headers: { "Auto-Submitted": "auto-generated" },
    });
    return "sent";
  } catch (error) {
    logger.warn(
      { err: error, userId },
      "Could not email somebody about what waits for them",
    );
  }

  const age = now.getTime() - waiting[0]!.createdAt.getTime();
  const retryAt = new Date(
    now.getTime() + Math.min(Math.max(age, RETRY_MIN_MS), RETRY_MAX_MS),
  );
  await db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({ notificationEmailsAfter: retryAt })
      .where(eq(users.id, userId));
    await tx
      .update(notifications)
      .set({ emailDueAt: retryAt })
      .where(
        inArray(
          notifications.id,
          waiting.map((entry) => entry.id),
        ),
      );
  });
  return "failed";
}

interface Claim {
  readonly reader: { readonly email: string; readonly language: AppLocale };
  /** Oldest first, and never empty. */
  readonly waiting: readonly Waiting[];
}

interface Waiting {
  readonly id: string;
  readonly createdAt: Date;
  /** What the email says about it. */
  readonly line: string;
}

/**
 * Takes what is due for one person, and says what of it is worth an email.
 *
 * What is not — read, answered, no longer wanted by email — is taken all the
 * same and never looked at again, so switching the emails back on does not
 * bring yesterday's. Null when nothing is left, or when another run has this
 * person in hand.
 */
async function claimFor(
  tx: Database,
  userId: string,
  now: Date,
): Promise<Claim | null> {
  const [reader] = await tx
    .select({
      email: users.email,
      name: users.name,
      locale: users.locale,
      lastShownLocale: users.lastShownLocale,
      emailVerifiedAt: users.emailVerifiedAt,
      disabledAt: users.disabledAt,
    })
    .from(users)
    .where(and(eq(users.id, userId), mayBeEmailed(now)))
    .for("no key update", { skipLocked: true });
  if (!reader) return null;

  const rows = await tx
    .update(notifications)
    .set({ emailDueAt: null })
    .where(
      and(eq(notifications.userId, userId), lte(notifications.emailDueAt, now)),
    )
    .returning({
      id: notifications.id,
      groupId: notifications.groupId,
      type: notifications.type,
      category: notifications.category,
      entityType: notifications.entityType,
      entityId: notifications.entityId,
      actorLabel: notifications.actorLabel,
      payload: notifications.payload,
      createdAt: notifications.createdAt,
      readAt: notifications.readAt,
    });

  // Only to an address somebody has proved they read: a signup takes one on
  // trust, and it may be a stranger's.
  if (!reader.emailVerifiedAt || reader.disabledAt) return null;

  const entries = await stillWaiting(
    tx,
    { kind: "user", userId, email: reader.email, name: reader.name },
    rows
      .filter((row) => row.readAt === null)
      .map((row) => ({ ...row, payload: row.payload as NotificationPayload })),
    now,
  );
  const language = readerLocale(reader);
  const waiting = entries.flatMap((entry) => inWords(entry, language));
  if (waiting.length === 0) return null;

  await tx
    .update(users)
    .set({
      notificationEmailsAfter: new Date(now.getTime() + AT_MOST_EVERY_MS),
    })
    .where(eq(users.id, userId));
  return {
    reader: { email: reader.email, language },
    waiting: waiting.sort(
      (a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
    ),
  };
}

/**
 * One notification as its line, or nothing if it cannot be read: one bad row
 * must not cost its reader the others.
 */
function inWords(entry: NotificationEntry, language: AppLocale): Waiting[] {
  try {
    const line = waitingLine(entry, language);
    return [{ id: entry.id, createdAt: entry.createdAt, line }];
  } catch (error) {
    logger.error(
      { err: error, notificationId: entry.id, type: entry.type },
      "Could not put a waiting notification into words",
    );
    return [];
  }
}

/**
 * What the reader would still be asked if they opened the app now.
 *
 * The requests are asked of the inbox's own two lists, so an email and the
 * card it leads to cannot disagree about whether one is over.
 */
async function stillWaiting(
  tx: Database,
  reader: UserActor,
  entries: readonly NotificationEntry[],
  now: Date,
): Promise<NotificationEntry[]> {
  if (entries.length === 0) return [];
  const preferences = await getPreferences(reader.userId, { db: tx });
  if (!preferences.email) return [];

  // One after another: a transaction is one connection.
  const quiet = await listQuietGroups(reader.userId, { db: tx, now });
  const quietIds = new Set(quiet.map((group) => group.groupId));
  const requests = await listSeatRequests(reader.userId, { db: tx, now });
  const merges = await listWaitingMerges(reader.userId, { db: tx });
  const answerable = new Set([
    ...requests.map((request) => request.id),
    ...merges.map((merge) => merge.mergeId),
  ]);

  const waiting: NotificationEntry[] = [];
  for (const entry of entries) {
    if (quietIds.has(entry.groupId)) continue;
    const wanted =
      entry.type === "reminder.received"
        ? preferences.reminders && (await stillOwes(tx, reader, entry))
        : entry.payload.kind === "comment"
          ? preferences.comments && (await stillSaid(tx, reader, entry))
          : entry.entityId !== null && answerable.has(entry.entityId);
    if (wanted) waiting.push(entry);
  }
  return waiting;
}

/** Whether a comment is still there to read, for somebody still in the group. */
async function stillSaid(
  tx: Database,
  reader: UserActor,
  entry: NotificationEntry,
): Promise<boolean> {
  if (!entry.entityId) return false;
  const [comment] = await tx
    .select({ id: expenseComments.id })
    .from(expenseComments)
    .innerJoin(expenses, eq(expenses.id, expenseComments.expenseId))
    .innerJoin(groupMembers, eq(groupMembers.groupId, expenseComments.groupId))
    .where(
      and(
        eq(expenseComments.id, entry.entityId),
        eq(groupMembers.userId, reader.userId),
        isNull(expenseComments.deletedAt),
        isNull(expenses.deletedAt),
      ),
    );
  return comment !== undefined;
}

/**
 * Whether a reminder still has anything to ask: its reader is in the group,
 * and owes the person who sent it. Owing somebody else is no answer to it.
 */
async function stillOwes(
  tx: Database,
  reader: UserActor,
  entry: NotificationEntry,
): Promise<boolean> {
  const reminderId =
    entry.payload.kind === "reminder" ? entry.payload.reminderId : undefined;
  if (!reminderId) return false;
  const [reminder] = await tx
    .select({ creditorId: reminders.fromParticipantId })
    .from(reminders)
    .where(eq(reminders.id, reminderId));
  if (!reminder) return false;

  try {
    const access = await authorizeGroup(reader, entry.groupId, {
      db: tx,
      requireActive: true,
    });
    const balances = await loadGroupBalances(access, { db: tx });
    return [...balances.suggestionsByCurrency.values()]
      .flat()
      .some(
        (debt) =>
          debt.fromParticipantId === access.participantId &&
          debt.toParticipantId === reminder.creditorId,
      );
  } catch (error) {
    // Left or removed since, or the group is archived.
    if (error instanceof AuthorizationError) return false;
    throw error;
  }
}
