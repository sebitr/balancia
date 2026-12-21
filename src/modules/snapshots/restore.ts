import "server-only";
import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { getDb, type Database } from "@/lib/db/client";
import {
  attachments,
  expensePayers,
  expenses,
  expenseShares,
  groupMembers,
  groups,
  participants,
  recurringExpenses,
  recurringOccurrences,
  settlements,
} from "@/lib/db/schema";
import { errorForLog } from "@/lib/error-for-log";
import { logger } from "@/lib/logger";
import {
  AuthorizationError,
  authorizeGroup,
  type UserActor,
} from "@/lib/security/authorization";
import { StorageError } from "@/lib/storage";
import { todayInZone } from "@/lib/timezones";
import { recordActivity } from "@/modules/activity/service";
import {
  copyStoredReceipt,
  GROUP_STORAGE_MAX_BYTES,
  GROUP_STORAGE_MAX_FILES,
  removeStoredReceipts,
} from "@/modules/attachments/service";
import { AllocationError } from "@/modules/expenses/allocation";
import { planCopy, type CopyPlan, type PlanRefusal } from "./plan";
import { parseSnapshot, type Snapshot, type SnapshotRefusal } from "./schema";

/**
 * Making a new group out of one group's export.
 *
 * This is the one restorer. The cloud backup's restore screen calls it with a
 * group the browser has just decrypted; the server's own earlier versions of a
 * group call it with one read from the database (`copy.ts`). It does not know
 * which, and takes nothing from the request: an actor, the export as untrusted
 * data, and the two answers the person gave — which place is theirs, and what
 * to call the copy. A caller with more to write in the same transaction hands
 * it over as `alsoWrite`; the earlier versions do, for the requests to the
 * members still in the original.
 *
 * ## Always a copy
 *
 * A restore never writes into a group that exists. It makes a new one beside
 * it, owned by whoever pressed the button, and the original is not touched.
 * Writing over a group would destroy what everybody did in it since, and
 * break everything that points at its ids — notifications, the activity, an
 * offline phone's queue — so it is not offered at all
 * (`docs/design/group-snapshots.md` §4.3).
 *
 * ## What the copy is
 *
 *  - Everything the file holds, under new ids (`plan.ts`), written in one
 *    transaction: there is never half a copy.
 *  - The restorer's own place linked to their account, and the restorer its
 *    owner. Every other place is a name with no account: nobody is put into a
 *    group without pressing a button themselves.
 *  - Recurring expenses **paused**, so that nothing is charged twice, once in
 *    each group. The owner resumes the ones that belong to the copy.
 *  - Converted amounts and rates exactly as stored. A copy restored a year
 *    later shows the francs it showed that day.
 *  - No guest link, guest session, group link, reminder, notification, import
 *    fingerprint or offline client key. A link restored would let in whoever
 *    held it when the file was written, revoked since or not.
 *  - One activity line, "made from <name> as on <day>", and nothing before it.
 *
 * ## Receipts, and why the file's word is not enough
 *
 * An export lists each receipt by its attachment id. The file comes from a
 * browser, and a browser can say anything: a crafted file could list the ids
 * of another group's receipts and ask for copies of them. So a receipt is
 * copied only when all of this is true on this server, now:
 *
 *  - its row still exists, and has not been removed;
 *  - it belongs to the group the file says it came from, and to the entry the
 *    file puts it on;
 *  - the person restoring is a member of that group today.
 *
 * Anything else is skipped and counted, with no difference in the answer
 * between "not there" and "not yours" — the same rule `authorizeGroup` keeps.
 * The file name, type and size come from the row, never from the file. A
 * copied receipt is a new object under a new key: two groups never share a
 * file, because deleting one group deletes its files.
 *
 * ## Refusals, not errors
 *
 * Every way this can fail comes back as a typed refusal; a caller is never
 * handed a raw error. A fault in the database is logged here, without the
 * data, and answered as `failed`.
 */

export type RestoreRefusal =
  | SnapshotRefusal
  | { readonly code: PlanRefusal }
  /** Something went wrong writing it. Logged; nothing was kept. */
  | { readonly code: "failed" };

export interface RestoredCopy {
  readonly ok: true;
  readonly groupId: string;
  readonly receipts: {
    /** Files copied into the new group. */
    readonly copied: number;
    /** Receipts the file mentions that did not come back. */
    readonly skipped: number;
  };
  /** Recurring expenses in the copy, every one of them paused. */
  readonly recurringPaused: number;
  /** Recurring expenses an older file could not describe well enough to write. */
  readonly recurringSkipped: number;
}

export type RestoreResult =
  RestoredCopy | ({ readonly ok: false } & RestoreRefusal);

export interface RestorePreview {
  readonly ok: true;
  readonly receipts: {
    /** Every receipt the original held on these entries. */
    readonly total: number;
    /** How many of them this restore would copy. */
    readonly available: number;
  };
  readonly recurring: number;
  readonly recurringSkipped: number;
}

export interface RestoreOptions {
  /** The place in the file that is the restorer's own. */
  readonly restorerParticipantId: string;
  /** The copy's name. The original's when absent or blank. */
  readonly name?: string;
  /**
   * The day the copy stands for, `YYYY-MM-DD`, for its first activity line.
   * Absent, it is the day the file was written, in the group's zone. A
   * version this server keeps is written in the night and stands for the
   * day before (`coversDayFor`), so its caller says which day that is.
   */
  readonly asOf?: string;
  /**
   * What else belongs in the same transaction as the copy: for a version
   * kept on this server, the requests to the members still in the original
   * and the line in the original's activity (`modules/snapshots/copy.ts`).
   * Handed the copy's places by their id in the file, so it can say which
   * place in the copy was whose without the file ever naming an account.
   * Anything it throws undoes the copy with it.
   */
  readonly alsoWrite?: (tx: Database, copy: WrittenCopy) => Promise<void>;
  readonly db?: Database;
  readonly now?: Date;
}

/** The copy as `alsoWrite` sees it, just written and not yet committed. */
export interface WrittenCopy {
  readonly groupId: string;
  readonly name: string;
  /** The day it stands for, as its first activity line says it. */
  readonly asOf: string;
  /** The restorer's place in the copy. */
  readonly restorerId: string;
  /** Each place, by its id in the file, with its id and state in the copy. */
  readonly places: ReadonlyMap<
    string,
    {
      readonly id: string;
      readonly displayName: string;
      readonly removed: boolean;
    }
  >;
}

const BATCH = 500;

async function inBatches<T>(
  rows: readonly T[],
  write: (batch: T[]) => Promise<unknown>,
): Promise<void> {
  for (let start = 0; start < rows.length; start += BATCH) {
    await write(rows.slice(start, start + BATCH));
  }
}

interface ReceiptToCopy {
  readonly sourceId: string;
  readonly expenseId: string;
  readonly storageKey: string;
  readonly fileName: string;
  readonly contentType: string;
  readonly byteSize: bigint;
}

/**
 * The receipts this restore may copy. See "Receipts" above: every condition
 * is checked against the database, none is taken from the file.
 */
async function copyableReceipts(
  db: Database,
  actor: UserActor,
  snapshot: Snapshot,
  plan: CopyPlan,
): Promise<ReceiptToCopy[]> {
  const listed = plan.expenses.flatMap((entry) =>
    entry.receiptSourceIds.map((sourceId) => ({
      sourceId,
      sourceExpenseId: entry.sourceId,
      expenseId: entry.id,
    })),
  );
  if (listed.length === 0) return [];

  try {
    // Membership today, in the group the file names. Throws for a group that
    // does not exist and for one the person is not in, alike.
    await authorizeGroup(actor, snapshot.group.id, { db });
  } catch (error) {
    if (error instanceof AuthorizationError) return [];
    throw error;
  }

  const rows = await db
    .select({
      id: attachments.id,
      expenseId: attachments.expenseId,
      storageKey: attachments.storageKey,
      fileName: attachments.fileName,
      contentType: attachments.contentType,
      byteSize: attachments.byteSize,
    })
    .from(attachments)
    .where(
      and(
        inArray(
          attachments.id,
          listed.map((item) => item.sourceId),
        ),
        eq(attachments.groupId, snapshot.group.id),
        isNotNull(attachments.expenseId),
        isNull(attachments.deletedAt),
      ),
    );
  const byId = new Map(rows.map((row) => [row.id, row]));

  const copyable: ReceiptToCopy[] = [];
  let files = 0;
  let bytes = 0n;
  for (const item of listed) {
    const row = byId.get(item.sourceId);
    // On the entry the file puts it on, or not at all.
    if (!row || row.expenseId !== item.sourceExpenseId) continue;
    // The original kept within the group's limits, and a copy can hold no
    // more than the original did; this only stops a file that says otherwise.
    if (
      files + 1 > GROUP_STORAGE_MAX_FILES ||
      bytes + row.byteSize > BigInt(GROUP_STORAGE_MAX_BYTES)
    ) {
      continue;
    }
    files += 1;
    bytes += row.byteSize;
    copyable.push({
      sourceId: row.id,
      expenseId: item.expenseId,
      storageKey: row.storageKey,
      fileName: row.fileName,
      contentType: row.contentType,
      byteSize: row.byteSize,
    });
  }
  return copyable;
}

function receiptsListed(plan: CopyPlan): number {
  return (
    plan.expenses.reduce(
      (total, entry) => total + entry.receiptSourceIds.length,
      0,
    ) + plan.receiptsUnlisted
  );
}

type Prepared =
  | { readonly ok: true; readonly snapshot: Snapshot; readonly plan: CopyPlan }
  | ({ readonly ok: false } & RestoreRefusal);

function prepare(input: unknown, options: RestoreOptions, now: Date): Prepared {
  const parsed = parseSnapshot(input);
  if (!parsed.ok) return parsed;
  try {
    const planned = planCopy(parsed.snapshot, {
      restorerParticipantId: options.restorerParticipantId,
      name: options.name,
      now,
    });
    if (!planned.ok) return planned;
    return { ok: true, snapshot: parsed.snapshot, plan: planned.plan };
  } catch (error) {
    // Deriving an older file's converted parts can find totals that cannot
    // be split; that is the file being wrong, not this server.
    if (error instanceof AllocationError) {
      return { ok: false, code: "invalid", issues: [error.message] };
    }
    throw error;
  }
}

/**
 * What a restore of `input` would bring back, without writing anything: the
 * confirmation sheet's numbers, and its first chance to say a file is wrong.
 */
export async function previewGroupCopy(
  actor: UserActor,
  input: unknown,
  options: RestoreOptions,
): Promise<RestorePreview | ({ readonly ok: false } & RestoreRefusal)> {
  const db = options.db ?? getDb();
  try {
    const prepared = prepare(input, options, options.now ?? new Date());
    if (!prepared.ok) return prepared;
    const { snapshot, plan } = prepared;
    const copyable = await copyableReceipts(db, actor, snapshot, plan);
    return {
      ok: true,
      receipts: { total: receiptsListed(plan), available: copyable.length },
      recurring: plan.recurring.length,
      recurringSkipped: plan.recurringSkipped,
    };
  } catch (error) {
    logger.error(
      { err: errorForLog(error) },
      "A restore could not be previewed",
    );
    return { ok: false, code: "failed" };
  }
}

export async function restoreGroupAsCopy(
  actor: UserActor,
  input: unknown,
  options: RestoreOptions,
): Promise<RestoreResult> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();

  let prepared: Prepared;
  try {
    prepared = prepare(input, options, now);
  } catch (error) {
    logger.error({ err: errorForLog(error) }, "A restore could not be read");
    return { ok: false, code: "failed" };
  }
  if (!prepared.ok) return prepared;
  const { snapshot, plan } = prepared;

  // Files first, outside the transaction, so that it is not held open across
  // storage round trips; on any failure below they are removed again.
  const copied: {
    receipt: ReceiptToCopy;
    key: string;
    checksum: string;
    byteSize: number;
  }[] = [];
  try {
    for (const receipt of await copyableReceipts(db, actor, snapshot, plan)) {
      try {
        const stored = await copyStoredReceipt(
          receipt.storageKey,
          plan.group.id,
          receipt.contentType,
        );
        copied.push({
          receipt,
          key: stored.key,
          checksum: stored.checksum,
          byteSize: stored.byteSize,
        });
      } catch (error) {
        // A row whose object has gone — a bucket emptied by hand — is a
        // receipt that cannot come back, not a restore that failed.
        if (!(error instanceof StorageError)) throw error;
      }
    }

    const asOf =
      options.asOf ??
      todayInZone(plan.group.timezone, new Date(snapshot.balancia.exportedAt));
    await db.transaction(async (tx) => {
      await write(tx, actor, plan, now, copied, asOf);
      await options.alsoWrite?.(tx, {
        groupId: plan.group.id,
        name: plan.group.name,
        asOf,
        restorerId: plan.restorer.id,
        places: new Map(
          plan.participants.map((person) => [
            person.sourceId,
            {
              id: person.id,
              displayName: person.displayName,
              removed: person.removedAt !== null,
            },
          ]),
        ),
      });
    });
  } catch (error) {
    await removeStoredReceipts(copied.map((item) => item.key));
    logger.error({ err: errorForLog(error) }, "A restore could not be written");
    return { ok: false, code: "failed" };
  }

  return {
    ok: true,
    groupId: plan.group.id,
    receipts: {
      copied: copied.length,
      skipped: receiptsListed(plan) - copied.length,
    },
    recurringPaused: plan.recurring.length,
    recurringSkipped: plan.recurringSkipped,
  };
}

async function write(
  tx: Database,
  actor: UserActor,
  plan: CopyPlan,
  now: Date,
  copied: readonly {
    receipt: ReceiptToCopy;
    key: string;
    checksum: string;
    byteSize: number;
  }[],
  asOf: string,
): Promise<void> {
  const groupId = plan.group.id;

  await tx.insert(groups).values({
    id: groupId,
    name: plan.group.name,
    description: plan.group.description,
    icon: plan.group.icon,
    iconColor: plan.group.iconColor,
    currencyMode: plan.group.currencyMode,
    baseCurrency: plan.group.baseCurrency,
    timezone: plan.group.timezone,
    defaultSplit: plan.group.defaultSplit,
    createdByUserId: actor.userId,
    createdAt: now,
    updatedAt: now,
  });

  await inBatches(plan.participants, (batch) =>
    tx.insert(participants).values(
      batch.map((person) => ({
        id: person.id,
        groupId,
        displayName: person.displayName,
        // The restorer's place is theirs, at their own address. Every other
        // place keeps the address the file gave it, as Export keeps it, so
        // the owner can invite them again from People.
        email: person.isRestorer ? actor.email : person.email,
        userId: person.isRestorer ? actor.userId : null,
        createdAt: person.createdAt,
        updatedAt: now,
        removedAt: person.removedAt,
      })),
    ),
  );

  await tx.insert(groupMembers).values({
    groupId,
    userId: actor.userId,
    participantId: plan.restorer.id,
    role: "owner",
    joinedAt: now,
  });

  await inBatches(plan.recurring, (batch) =>
    tx.insert(recurringExpenses).values(
      batch.map((entry) => ({
        id: entry.id,
        groupId,
        direction: entry.direction,
        description: entry.description,
        notes: entry.notes,
        category: entry.category,
        subcategory: entry.subcategory,
        amount: entry.amount,
        currency: entry.currency,
        exchangeRate: entry.exchangeRate,
        exchangeRateSource: entry.exchangeRateSource,
        payers: entry.payers,
        splitMethod: entry.splitMethod,
        splitInput: entry.splitInput,
        frequency: entry.frequency,
        interval: entry.interval,
        weekday: entry.weekday,
        weekOfMonth: entry.weekOfMonth,
        dayOfMonth: entry.dayOfMonth,
        monthOfYear: entry.monthOfYear,
        timezone: entry.timezone,
        startDate: entry.startDate,
        endDate: entry.endDate,
        occurrenceCount: entry.occurrenceCount,
        nextRunAt: entry.nextRunAt,
        lastRunAt: entry.lastRunAt,
        // Paused, every one: the original is still running it.
        pausedAt: now,
        createdByActorType: entry.createdByActorType,
        createdByParticipantId: entry.createdByParticipantId,
        createdAt: entry.createdAt,
        updatedAt: now,
      })),
    ),
  );

  await inBatches(plan.expenses, (batch) =>
    tx.insert(expenses).values(
      batch.map((entry) => ({
        id: entry.id,
        groupId,
        direction: entry.direction,
        description: entry.description,
        notes: entry.notes,
        category: entry.category,
        subcategory: entry.subcategory,
        amount: entry.amount,
        currency: entry.currency,
        convertedAmount: entry.convertedAmount,
        convertedCurrency: entry.convertedCurrency,
        exchangeRate: entry.exchangeRate,
        exchangeRateSource: entry.exchangeRateSource,
        exchangeRateAt: entry.exchangeRateAt,
        splitMethod: entry.splitMethod,
        splitInput: entry.splitInput,
        expenseDate: entry.expenseDate,
        createdByActorType: entry.createdByActorType,
        createdByParticipantId: entry.createdByParticipantId,
        recurringExpenseId: entry.recurringExpenseId,
        createdAt: entry.createdAt,
        updatedAt: now,
      })),
    ),
  );

  const payers = plan.expenses.flatMap((entry) =>
    entry.payers.map((payer) => ({ expenseId: entry.id, ...payer })),
  );
  await inBatches(payers, (batch) => tx.insert(expensePayers).values(batch));
  const shares = plan.expenses.flatMap((entry) =>
    entry.shares.map((share) => ({ expenseId: entry.id, ...share })),
  );
  await inBatches(shares, (batch) => tx.insert(expenseShares).values(batch));

  const occurrences = plan.recurring.flatMap((entry) =>
    entry.occurrences.map((item) => ({
      recurringExpenseId: entry.id,
      occurrenceDate: item.occurrenceDate,
      expenseId: item.expenseId,
    })),
  );
  await inBatches(occurrences, (batch) =>
    tx.insert(recurringOccurrences).values(batch),
  );

  await inBatches(plan.settlements, (batch) =>
    tx.insert(settlements).values(
      batch.map((entry) => ({
        id: entry.id,
        groupId,
        fromParticipantId: entry.fromParticipantId,
        toParticipantId: entry.toParticipantId,
        amount: entry.amount,
        currency: entry.currency,
        convertedAmount: entry.convertedAmount,
        convertedCurrency: entry.convertedCurrency,
        exchangeRate: entry.exchangeRate,
        exchangeRateSource: entry.exchangeRateSource,
        exchangeRateAt: entry.exchangeRateAt,
        notes: entry.notes,
        paymentMethod: entry.paymentMethod,
        betweenOwnPlaces: entry.betweenOwnPlaces,
        settledOn: entry.settledOn,
        createdByActorType: entry.createdByActorType,
        createdByParticipantId: entry.createdByParticipantId,
        createdAt: entry.createdAt,
        updatedAt: now,
      })),
    ),
  );

  await inBatches(copied, (batch) =>
    tx.insert(attachments).values(
      batch.map(({ receipt, key, checksum, byteSize }) => ({
        groupId,
        expenseId: receipt.expenseId,
        storageKey: key,
        fileName: receipt.fileName,
        contentType: receipt.contentType,
        byteSize: BigInt(byteSize),
        checksum,
        uploadedByParticipantId: plan.restorer.id,
        createdAt: now,
      })),
    ),
  );

  await recordActivity(tx, {
    groupId,
    action: "group.created",
    entityType: "group",
    entityId: groupId,
    actorType: "user",
    actorUserId: actor.userId,
    actorParticipantId: plan.restorer.id,
    actorLabel: plan.restorer.displayName,
    metadata: {
      name: plan.group.name,
      currencyMode: plan.group.currencyMode,
      baseCurrency: plan.group.baseCurrency,
      // What the copy was made from, for its first line. A day in the group's
      // own zone, as every other day in the group is.
      restoredFrom: { name: plan.source.name, asOf },
    },
  });
}
