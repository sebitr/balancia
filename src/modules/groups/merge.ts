import "server-only";
import { z } from "zod";
import { and, asc, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { getDb, type Database } from "@/lib/db/client";
import {
  activityEvents,
  attachments,
  expensePayers,
  expenseShares,
  expenses,
  groupMembers,
  groups,
  guestInvitations,
  importRuns,
  participants,
  placeMerges,
  recurringExpenses,
  reminders,
  settlements,
  users,
} from "@/lib/db/schema";
import {
  AuthorizationError,
  authorizeGroup,
  requirePermission,
  type AuthorizationCode,
  type GroupAccess,
  type UserActor,
} from "@/lib/security/authorization";
import {
  resolveGuestSessions,
  revokeSessionsForInvitation,
} from "@/lib/security/guest-session";
import { recordActivity } from "@/modules/activity/service";
import {
  loadGroupBalances,
  type GroupBalances,
} from "@/modules/balances/service";
import { entryVersion, nextVersion } from "@/modules/expenses/edit-conflict";
import type { SplitInput, SplitMethod } from "@/modules/expenses/split";
import { SPLIT_METHODS } from "@/modules/expenses/split";
import {
  recordMergeRequestNotification,
  retireMergeRequestNotifications,
  retireSeatRequestNotifications,
} from "@/modules/notifications/events";
import { dropSeatPayouts } from "@/modules/payouts/seat";
import { dispatchNotifications } from "@/modules/notifications/service";
import { combinedAllocations, combineSplitInput } from "./merge-split";

/**
 * Merging two places in one group that turn out to be one person — §10 of
 * `docs/design/people-across-groups.md`, board F.
 *
 * One place is kept, the account's, and the other is folded into it: every
 * row that named the folded place names the kept one afterwards, and the
 * folded place leaves the list. It is the one action in the people-across-
 * groups plan that changes money rather than only who a place belongs to, so
 * it keeps four promises, each enforced here and not by a screen.
 *
 *  1. **Nobody else's balance moves, in any currency, by a cent.** Every
 *     place's balance is read before and after the rows move, inside the
 *     transaction and by the same `loadGroupBalances` every screen uses, and
 *     a single difference for anybody but the two merged places rolls the
 *     whole merge back (`assertNobodyElseMoved`).
 *  2. **Shares are added together, never split again.** Where both places are
 *     on one expense the kept one gets the sum, and the split as it was asked
 *     for is rewritten so that reopening the expense gives the same amounts
 *     (`merge-split.ts`).
 *  3. **A repayment between the two is kept, and marked** `betweenOwnPlaces`.
 *     It nets to nothing for the person and moves nobody else; the balances
 *     leave it out.
 *  4. **The account holder agrees, and an owner too when there is a
 *     conflict** — both places in one expense or recurring expense, or a
 *     repayment between them. The account holder starts only from a guest
 *     place the device holds the link to (§3 rule 3: the cookie is the
 *     proof); an owner starts from the People page, and the account holder is
 *     then asked. Two places that both belong to accounts are two people, and
 *     are never merged (rule 7).
 *
 * The folded place is soft-removed and marked `mergedIntoId`, never deleted:
 * nothing cascades, the activity that names it keeps a name, and Undo puts it
 * back under the id every moved row pointed at. Its guest link and sessions
 * are revoked — a bearer link must not open an account's place — and are not
 * revived by Undo, for the reason `restoreParticipant` gives for a removal.
 *
 * Undo is open for thirty days to the two who agreed, while they are in the
 * group and it is not archived, and is refused, naming the entry, when
 * anything the merge rewrote has been edited since. The
 * maintenance sweep deletes a merge's record after those thirty days
 * (`prunePlaceMerges`), and the merge then simply stands.
 */

/** How long a merge can be undone, and how long its record is kept. */
export const MERGE_UNDO_DAYS = 30;
const MERGE_UNDO_MS = MERGE_UNDO_DAYS * 24 * 60 * 60 * 1000;

type MergeCode = Extract<
  AuthorizationCode,
  | "mergeSamePlace"
  | "mergeTwoAccounts"
  | "mergeNeedsAccount"
  | "mergeNotOnDevice"
  | "mergeGone"
  | "mergeMovesOthers"
  | "mergeUndoExpired"
  | "mergeUndoEdited"
  | "mergeUndoRepaymentEdited"
  | "mergeUndoNotYours"
>;

/**
 * A merge refused. The code is a key under `serverErrors`; a refusal that
 * names an entry carries it, and the day it changed, as `params`.
 */
export class MergeError extends Error {
  readonly code: MergeCode;
  readonly params?: Readonly<Record<string, string | number>>;

  constructor(
    code: MergeCode,
    message: string,
    params?: Readonly<Record<string, string | number>>,
  ) {
    super(message);
    this.name = "MergeError";
    this.code = code;
    this.params = params;
  }
}

function gone(): MergeError {
  return new MergeError(
    "mergeGone",
    "That merge is no longer waiting for an answer.",
  );
}

/**
 * The reader's own access to the group a merge belongs to, read now.
 *
 * A merge's row names the people it asks, and that is not enough to act on it:
 * the row outlives their time in the group. So everything that answers a merge
 * by its id asks this too, with the group id from the row and never one the
 * browser sent. Somebody with no access is told what they would be told of a
 * merge that does not exist; an archived group says so, to those who are in it.
 */
async function accessForMerge(
  tx: Database,
  user: UserActor,
  groupId: string,
  options: { requireActive?: boolean } = {},
): Promise<GroupAccess> {
  try {
    return await authorizeGroup(user, groupId, { db: tx, ...options });
  } catch (error) {
    if (error instanceof AuthorizationError && error.code === "noGroupAccess") {
      throw gone();
    }
    throw error;
  }
}

interface PlaceRow {
  readonly id: string;
  readonly groupId: string;
  readonly displayName: string;
  readonly userId: string | null;
  readonly removedAt: Date | null;
}

/**
 * Both places, locked for the rest of the transaction, in id order so two
 * merges naming the same pair cannot deadlock.
 *
 * FOR NO KEY UPDATE is the lock `removeParticipant` takes, and for the same
 * reason: every write that names a person takes FOR SHARE on that person's
 * row first, so an entry naming either place either committed before this —
 * and is moved below — or waits, then finds the folded place removed and is
 * refused. Nothing can name the folded place after the merge.
 */
async function lockPlaces(
  tx: Database,
  groupId: string,
  ids: readonly [string, string],
): Promise<PlaceRow[]> {
  return tx
    .select({
      id: participants.id,
      groupId: participants.groupId,
      displayName: participants.displayName,
      userId: participants.userId,
      removedAt: participants.removedAt,
    })
    .from(participants)
    .where(
      and(eq(participants.groupId, groupId), inArray(participants.id, ids)),
    )
    .orderBy(asc(participants.id))
    .for("no key update");
}

/**
 * Which of two places is kept: the one with an account. Refuses a pair that
 * is not two live places of one group, two accounts (rule 7), or no account.
 */
function keptAndMerged(
  rows: readonly PlaceRow[],
  ids: readonly [string, string],
): { kept: PlaceRow & { userId: string }; merged: PlaceRow } {
  if (ids[0] === ids[1]) {
    throw new MergeError("mergeSamePlace", "Pick two different places.");
  }
  const live = rows.filter((row) => row.removedAt === null);
  if (live.length !== 2) {
    throw new MergeError(
      "mergeGone",
      "One of those places is no longer in this group.",
    );
  }
  const withAccount = live.filter((row) => row.userId !== null);
  if (withAccount.length === 2) {
    throw new MergeError(
      "mergeTwoAccounts",
      "Both places have an account of their own, so they are two people.",
    );
  }
  const kept = withAccount[0];
  if (!kept?.userId) {
    throw new MergeError(
      "mergeNeedsAccount",
      "A merge keeps the place that has an account, and neither has one.",
    );
  }
  const merged = live.find((row) => row.id !== kept.id)!;
  return { kept: { ...kept, userId: kept.userId }, merged };
}

/* ------------------------------------------------------------------------ */
/* Conflicts                                                                 */
/* ------------------------------------------------------------------------ */

/** What makes a merge more than a change of name on rows. */
export interface MergeConflicts {
  /** Expenses with both places on them, deleted ones included. */
  readonly expenses: readonly { id: string; description: string }[];
  readonly recurring: readonly { id: string; description: string }[];
  /** Repayments between the two places, deleted ones included. */
  readonly repayments: readonly {
    id: string;
    amount: bigint;
    currency: string;
    settledOn: string;
    fromMerged: boolean;
  }[];
}

function hasConflict(conflicts: MergeConflicts): boolean {
  return (
    conflicts.expenses.length > 0 ||
    conflicts.recurring.length > 0 ||
    conflicts.repayments.length > 0
  );
}

/** A template's people, read from JSON that crossed a boundary. */
function templatePeople(template: {
  payers: unknown;
  splitInput: unknown;
}): Set<string> {
  const ids = new Set<string>();
  for (const list of [template.payers, template.splitInput]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const id = (item as { participantId?: unknown } | null)?.participantId;
      if (typeof id === "string") ids.add(id);
    }
  }
  return ids;
}

/** Deleted entries count too: one restored later would come back rewritten. */
async function findConflicts(
  db: Database,
  groupId: string,
  keptId: string,
  mergedId: string,
): Promise<MergeConflicts> {
  const names = (id: string) => sql`(
    EXISTS (SELECT 1 FROM ${expensePayers} WHERE ${expensePayers.expenseId} = ${expenses.id} AND ${expensePayers.participantId} = ${id})
    OR EXISTS (SELECT 1 FROM ${expenseShares} WHERE ${expenseShares.expenseId} = ${expenses.id} AND ${expenseShares.participantId} = ${id})
  )`;
  const sharedExpenses = await db
    .select({ id: expenses.id, description: expenses.description })
    .from(expenses)
    .where(and(eq(expenses.groupId, groupId), names(keptId), names(mergedId)))
    .orderBy(asc(expenses.expenseDate), asc(expenses.createdAt));

  const templates = await db
    .select({
      id: recurringExpenses.id,
      description: recurringExpenses.description,
      payers: recurringExpenses.payers,
      splitInput: recurringExpenses.splitInput,
    })
    .from(recurringExpenses)
    .where(eq(recurringExpenses.groupId, groupId))
    .orderBy(asc(recurringExpenses.createdAt));
  const sharedTemplates = templates
    .filter((template) => {
      const people = templatePeople(template);
      return people.has(keptId) && people.has(mergedId);
    })
    .map(({ id, description }) => ({ id, description }));

  const between = await db
    .select({
      id: settlements.id,
      amount: settlements.amount,
      currency: settlements.currency,
      settledOn: settlements.settledOn,
      from: settlements.fromParticipantId,
    })
    .from(settlements)
    .where(
      and(
        eq(settlements.groupId, groupId),
        or(
          and(
            eq(settlements.fromParticipantId, keptId),
            eq(settlements.toParticipantId, mergedId),
          ),
          and(
            eq(settlements.fromParticipantId, mergedId),
            eq(settlements.toParticipantId, keptId),
          ),
        ),
      ),
    )
    .orderBy(asc(settlements.settledOn));

  return {
    expenses: sharedExpenses,
    recurring: sharedTemplates,
    repayments: between.map((row) => ({
      id: row.id,
      amount: row.amount,
      currency: row.currency,
      settledOn: row.settledOn,
      fromMerged: row.from === mergedId,
    })),
  };
}

/* ------------------------------------------------------------------------ */
/* The balance guard                                                         */
/* ------------------------------------------------------------------------ */

type Ledger = Map<string, Map<string, bigint>>;

function ledgerOf(balances: GroupBalances): Ledger {
  const ledger: Ledger = new Map();
  for (const entry of balances.currencies) {
    ledger.set(
      entry.currency,
      new Map(entry.balances.map((row) => [row.participantId, row.amount])),
    );
  }
  return ledger;
}

/**
 * Rule 1: every place but the two being merged stands where it stood, in
 * every currency; and the kept place ends where the two stood together.
 * Throws — rolling the transaction back — on the first difference.
 *
 * Exported for the test that breaks the share-combining on purpose.
 */
export function assertNobodyElseMoved(
  before: GroupBalances,
  after: GroupBalances,
  pair: { readonly keptId: string; readonly mergedId: string },
  direction: "merge" | "undo" = "merge",
): void {
  const was = ledgerOf(before);
  const now = ledgerOf(after);
  const currencies = new Set([...was.keys(), ...now.keys()]);
  const people = new Set<string>();
  for (const ledger of [was, now]) {
    for (const byPerson of ledger.values()) {
      for (const id of byPerson.keys()) people.add(id);
    }
  }
  const at = (ledger: Ledger, currency: string, id: string) =>
    ledger.get(currency)?.get(id) ?? 0n;

  for (const currency of currencies) {
    for (const id of people) {
      if (id === pair.keptId || id === pair.mergedId) continue;
      if (at(was, currency, id) !== at(now, currency, id)) {
        throw new MergeError(
          "mergeMovesOthers",
          "This merge would change somebody else's balance, so nothing was merged.",
        );
      }
    }
    // The two together are unchanged either way: a merge only moves money
    // from one of them to the other, and so does putting it back.
    const together = (ledger: Ledger) =>
      at(ledger, currency, pair.keptId) + at(ledger, currency, pair.mergedId);
    const foldedAway =
      direction === "merge" ? at(now, currency, pair.mergedId) === 0n : true;
    if (together(was) !== together(now) || !foldedAway) {
      throw new MergeError(
        "mergeMovesOthers",
        "This merge would change somebody else's balance, so nothing was merged.",
      );
    }
  }
}

/* ------------------------------------------------------------------------ */
/* The record Undo reads                                                     */
/* ------------------------------------------------------------------------ */

interface AllocationRow {
  readonly id: string;
  readonly participantId: string;
  readonly amount: string;
  readonly convertedAmount: string | null;
}

interface ExpenseRecord {
  readonly id: string;
  readonly description: string;
  /** The version the merge left the expense at; anything else is an edit. */
  readonly version: string;
  readonly splitMethod: SplitMethod;
  readonly splitInput: unknown;
  readonly payers: readonly AllocationRow[];
  readonly shares: readonly AllocationRow[];
}

interface SettlementRecord {
  readonly id: string;
  readonly version: string;
  readonly from: string;
  readonly to: string;
  readonly marked: boolean;
}

interface RecurringRecord {
  readonly id: string;
  readonly description: string;
  readonly version: string;
  readonly splitMethod: SplitMethod;
  readonly payers: unknown;
  readonly splitInput: unknown;
}

/** Everything a merge rewrote, as it was before. Stored as `record`. */
export interface MergeRecord {
  readonly expenses: readonly ExpenseRecord[];
  readonly settlements: readonly SettlementRecord[];
  readonly recurring: readonly RecurringRecord[];
  /** Rows whose author or actor column named the folded place. */
  readonly expenseAuthors: readonly string[];
  readonly settlementAuthors: readonly string[];
  readonly recurringAuthors: readonly string[];
  readonly attachments: readonly string[];
  readonly activity: readonly string[];
  readonly reminders: readonly { id: string; from: string; to: string }[];
  readonly groupCreator: boolean;
  readonly defaultSplit: { before: unknown; after: unknown } | null;
  readonly importRuns: readonly { id: string; mapping: unknown }[];
  /** Links and requests the merge revoked. Not revived by Undo. */
  readonly revokedInvitations: readonly string[];
}

const asString = (value: bigint | null): string | null =>
  value === null ? null : value.toString();
const asBigint = (value: string | null): bigint | null =>
  value === null ? null : BigInt(value);

/** A stored `split_input`, when it has the shape the edit form writes. */
function splitInputOf(stored: unknown): SplitInput | null {
  if (typeof stored !== "object" || stored === null) return null;
  const raw = stored as { method?: unknown; entries?: unknown };
  if (
    typeof raw.method !== "string" ||
    !(SPLIT_METHODS as readonly string[]).includes(raw.method) ||
    !Array.isArray(raw.entries)
  ) {
    return null;
  }
  const entries = raw.entries.filter(
    (entry): entry is { participantId: string; value?: string } =>
      typeof entry === "object" &&
      entry !== null &&
      typeof (entry as { participantId?: unknown }).participantId === "string",
  );
  return { method: raw.method as SplitMethod, entries };
}

/** Folds `mergedId` into `keptId` in one expense's allocation rows. */
async function foldAllocations(
  tx: Database,
  table: typeof expensePayers | typeof expenseShares,
  rows: readonly AllocationRow[],
  keptId: string,
  mergedId: string,
): Promise<void> {
  const folded = rows.find((row) => row.participantId === mergedId);
  if (!folded) return;
  const kept = rows.find((row) => row.participantId === keptId);
  if (!kept) {
    await tx
      .update(table)
      .set({ participantId: keptId })
      .where(eq(table.id, folded.id));
    return;
  }
  // One row per expense and place (a unique index), so the two become one.
  const converted =
    kept.convertedAmount === null && folded.convertedAmount === null
      ? null
      : (asBigint(kept.convertedAmount) ?? 0n) +
        (asBigint(folded.convertedAmount) ?? 0n);
  await tx.delete(table).where(eq(table.id, folded.id));
  await tx
    .update(table)
    .set({
      amount: BigInt(kept.amount) + BigInt(folded.amount),
      convertedAmount: converted,
    })
    .where(eq(table.id, kept.id));
}

async function allocationRows(
  tx: Database,
  table: typeof expensePayers | typeof expenseShares,
  expenseId: string,
): Promise<AllocationRow[]> {
  const rows = await tx
    .select({
      id: table.id,
      participantId: table.participantId,
      amount: table.amount,
      convertedAmount: table.convertedAmount,
    })
    .from(table)
    .where(eq(table.expenseId, expenseId));
  return rows.map((row) => ({
    id: row.id,
    participantId: row.participantId,
    amount: row.amount.toString(),
    convertedAmount: asString(row.convertedAmount),
  }));
}

/** A group's saved split with the folded place's numbers added to the kept one's. */
function foldDefaultSplit(
  stored: unknown,
  keptId: string,
  mergedId: string,
): unknown {
  if (typeof stored !== "object" || stored === null) return stored;
  const raw = stored as {
    method?: unknown;
    includedIds?: unknown;
    values?: unknown;
  };
  const included = Array.isArray(raw.includedIds)
    ? [
        ...new Set(
          raw.includedIds.map((id: unknown) => (id === mergedId ? keptId : id)),
        ),
      ]
    : raw.includedIds;
  let values = raw.values;
  if (typeof values === "object" && values !== null) {
    const record = { ...(values as Record<string, unknown>) };
    if (mergedId in record) {
      const folded = record[mergedId];
      delete record[mergedId];
      const kept = record[keptId];
      if (kept === undefined) {
        record[keptId] = folded;
      } else if (typeof kept === "string" && typeof folded === "string") {
        // Shares, percentages and exact parts all add; a suggestion, so a
        // value that does not parse is simply left as the kept one's.
        const sum = Number(kept) + Number(folded);
        if (Number.isFinite(sum)) record[keptId] = String(sum);
      }
    }
    values = record;
  }
  return { ...raw, includedIds: included, values };
}

const mentions = (stored: unknown, id: string): boolean =>
  JSON.stringify(stored ?? null).includes(id);

/**
 * Moves every row that names `mergedId` onto `keptId`, and returns what it
 * moved. The caller holds the transaction and both locks.
 */
async function moveRows(
  tx: Database,
  groupId: string,
  keptId: string,
  mergedId: string,
  now: Date,
): Promise<MergeRecord> {
  /* Expenses: payers and shares, added together where both are on one. */
  const touched = await tx
    .selectDistinct({ id: expenses.id })
    .from(expenses)
    .leftJoin(expensePayers, eq(expensePayers.expenseId, expenses.id))
    .leftJoin(expenseShares, eq(expenseShares.expenseId, expenses.id))
    .where(
      and(
        eq(expenses.groupId, groupId),
        or(
          eq(expensePayers.participantId, mergedId),
          eq(expenseShares.participantId, mergedId),
        ),
      ),
    );

  const expenseRecords: ExpenseRecord[] = [];
  for (const { id } of touched) {
    const [expense] = await tx
      .select({
        description: expenses.description,
        amount: expenses.amount,
        splitMethod: expenses.splitMethod,
        splitInput: expenses.splitInput,
      })
      .from(expenses)
      .where(eq(expenses.id, id))
      .for("update");
    if (!expense) continue;
    const payers = await allocationRows(tx, expensePayers, id);
    const shares = await allocationRows(tx, expenseShares, id);

    await foldAllocations(tx, expensePayers, payers, keptId, mergedId);
    await foldAllocations(tx, expenseShares, shares, keptId, mergedId);

    const amounts = new Map<string, bigint>();
    for (const share of shares) {
      const owner =
        share.participantId === mergedId ? keptId : share.participantId;
      amounts.set(owner, (amounts.get(owner) ?? 0n) + BigInt(share.amount));
    }
    const split = splitInputOf(expense.splitInput);
    const rewritten = split
      ? combineSplitInput(split, expense.amount, keptId, mergedId, amounts)
      : null;

    const [written] = await tx
      .update(expenses)
      .set({
        ...(rewritten
          ? { splitMethod: rewritten.method, splitInput: rewritten }
          : {}),
        updatedAt: nextVersion(expenses.updatedAt),
      })
      .where(eq(expenses.id, id))
      .returning({ version: entryVersion(expenses.updatedAt) });

    expenseRecords.push({
      id,
      description: expense.description,
      version: written!.version,
      splitMethod: expense.splitMethod,
      splitInput: expense.splitInput,
      payers,
      shares,
    });
  }

  const expenseAuthors = await tx
    .update(expenses)
    .set({ createdByParticipantId: keptId })
    .where(
      and(
        eq(expenses.groupId, groupId),
        eq(expenses.createdByParticipantId, mergedId),
      ),
    )
    .returning({ id: expenses.id });

  /* Repayments: moved, and marked where they were between the two. */
  const repayments = await tx
    .select({
      id: settlements.id,
      from: settlements.fromParticipantId,
      to: settlements.toParticipantId,
      marked: settlements.betweenOwnPlaces,
    })
    .from(settlements)
    .where(
      and(
        eq(settlements.groupId, groupId),
        or(
          eq(settlements.fromParticipantId, mergedId),
          eq(settlements.toParticipantId, mergedId),
        ),
      ),
    )
    .for("update");
  const settlementRecords: SettlementRecord[] = [];
  for (const row of repayments) {
    const from = row.from === mergedId ? keptId : row.from;
    const to = row.to === mergedId ? keptId : row.to;
    const [written] = await tx
      .update(settlements)
      .set({
        fromParticipantId: from,
        toParticipantId: to,
        betweenOwnPlaces: row.marked || from === to,
        updatedAt: nextVersion(settlements.updatedAt),
      })
      .where(eq(settlements.id, row.id))
      .returning({ version: entryVersion(settlements.updatedAt) });
    settlementRecords.push({ ...row, version: written!.version });
  }
  const settlementAuthors = await tx
    .update(settlements)
    .set({ createdByParticipantId: keptId })
    .where(
      and(
        eq(settlements.groupId, groupId),
        eq(settlements.createdByParticipantId, mergedId),
      ),
    )
    .returning({ id: settlements.id });

  /* Recurring templates: their people live in JSON, as the form wrote them. */
  const templates = await tx
    .select({
      id: recurringExpenses.id,
      description: recurringExpenses.description,
      amount: recurringExpenses.amount,
      payers: recurringExpenses.payers,
      splitMethod: recurringExpenses.splitMethod,
      splitInput: recurringExpenses.splitInput,
    })
    .from(recurringExpenses)
    .where(eq(recurringExpenses.groupId, groupId))
    .for("update");
  const recurringRecords: RecurringRecord[] = [];
  for (const template of templates) {
    if (!templatePeople(template).has(mergedId)) continue;
    const payers = Array.isArray(template.payers)
      ? (template.payers as { participantId: string; amount: string }[])
      : [];
    const byPayer = new Map<string, bigint>();
    for (const payer of payers) {
      const id =
        payer.participantId === mergedId ? keptId : payer.participantId;
      byPayer.set(id, (byPayer.get(id) ?? 0n) + BigInt(payer.amount));
    }
    const entries = Array.isArray(template.splitInput)
      ? (template.splitInput as { participantId: string; value?: string }[])
      : [];
    const input: SplitInput = { method: template.splitMethod, entries };
    let rewritten: SplitInput = input;
    try {
      rewritten = combineSplitInput(
        input,
        template.amount,
        keptId,
        mergedId,
        combinedAllocations(input, template.amount, keptId, mergedId),
      );
    } catch {
      // A template whose split no longer resolves is left to fail where it
      // always would have, at its next occurrence; the ids still move.
      rewritten = {
        method: input.method,
        entries: entries.map((entry) =>
          entry.participantId === mergedId
            ? { ...entry, participantId: keptId }
            : entry,
        ),
      };
    }
    const [written] = await tx
      .update(recurringExpenses)
      .set({
        payers: [...byPayer].map(([participantId, amount]) => ({
          participantId,
          amount: amount.toString(),
        })),
        splitMethod: rewritten.method,
        splitInput: rewritten.entries,
        updatedAt: nextVersion(recurringExpenses.updatedAt),
      })
      .where(eq(recurringExpenses.id, template.id))
      .returning({ version: entryVersion(recurringExpenses.updatedAt) });
    recurringRecords.push({
      id: template.id,
      description: template.description,
      version: written!.version,
      splitMethod: template.splitMethod,
      payers: template.payers,
      splitInput: template.splitInput,
    });
  }
  const recurringAuthors = await tx
    .update(recurringExpenses)
    .set({ createdByParticipantId: keptId })
    .where(
      and(
        eq(recurringExpenses.groupId, groupId),
        eq(recurringExpenses.createdByParticipantId, mergedId),
      ),
    )
    .returning({ id: recurringExpenses.id });

  /* Everything else that names a place by column. */
  const movedAttachments = await tx
    .update(attachments)
    .set({ uploadedByParticipantId: keptId })
    .where(
      and(
        eq(attachments.groupId, groupId),
        eq(attachments.uploadedByParticipantId, mergedId),
      ),
    )
    .returning({ id: attachments.id });
  const movedActivity = await tx
    .update(activityEvents)
    .set({ actorParticipantId: keptId })
    .where(
      and(
        eq(activityEvents.groupId, groupId),
        eq(activityEvents.actorParticipantId, mergedId),
      ),
    )
    .returning({ id: activityEvents.id });

  // Both ends of a reminder cascade on a place's deletion. Nothing deletes
  // the folded place, but its reminders move with the rest all the same.
  const reminderRows = await tx
    .select({
      id: reminders.id,
      from: reminders.fromParticipantId,
      to: reminders.toParticipantId,
    })
    .from(reminders)
    .where(
      and(
        eq(reminders.groupId, groupId),
        or(
          eq(reminders.fromParticipantId, mergedId),
          eq(reminders.toParticipantId, mergedId),
        ),
      ),
    );
  for (const row of reminderRows) {
    await tx
      .update(reminders)
      .set({
        fromParticipantId: row.from === mergedId ? keptId : row.from,
        toParticipantId: row.to === mergedId ? keptId : row.to,
      })
      .where(eq(reminders.id, row.id));
  }

  const creator = await tx
    .update(groups)
    .set({ createdByParticipantId: keptId })
    .where(
      and(eq(groups.id, groupId), eq(groups.createdByParticipantId, mergedId)),
    )
    .returning({ id: groups.id });

  const [group] = await tx
    .select({ defaultSplit: groups.defaultSplit })
    .from(groups)
    .where(eq(groups.id, groupId));
  let defaultSplit: MergeRecord["defaultSplit"] = null;
  if (group && mentions(group.defaultSplit, mergedId)) {
    const after = foldDefaultSplit(group.defaultSplit, keptId, mergedId);
    await tx
      .update(groups)
      .set({ defaultSplit: after })
      .where(eq(groups.id, groupId));
    defaultSplit = { before: group.defaultSplit, after };
  }

  // An import's mapping of names in a file to places, kept for a run that has
  // not been committed yet and for the record of one that has.
  const runs = await tx
    .select({ id: importRuns.id, mapping: importRuns.participantMapping })
    .from(importRuns)
    .where(eq(importRuns.groupId, groupId));
  const movedRuns: { id: string; mapping: unknown }[] = [];
  for (const run of runs) {
    if (!mentions(run.mapping, mergedId)) continue;
    const mapping = Object.fromEntries(
      Object.entries((run.mapping ?? {}) as Record<string, unknown>).map(
        ([name, id]) => [name, id === mergedId ? keptId : id],
      ),
    );
    await tx
      .update(importRuns)
      .set({ participantMapping: mapping })
      .where(eq(importRuns.id, run.id));
    movedRuns.push({ id: run.id, mapping: run.mapping });
  }

  /*
   * The folded place's links and requests are revoked, not moved: a guest
   * link is a bearer token, and pointed at the kept place it would open an
   * account's place to whoever holds it. §10: the removed place's personal
   * link is retired.
   */
  const revoked = await tx
    .update(guestInvitations)
    .set({ revokedAt: now })
    .where(
      and(
        eq(guestInvitations.participantId, mergedId),
        isNull(guestInvitations.revokedAt),
      ),
    )
    .returning({ id: guestInvitations.id });
  for (const invitation of revoked) {
    await revokeSessionsForInvitation(invitation.id, { db: tx, now });
  }
  await retireSeatRequestNotifications(
    tx,
    revoked.map((row) => row.id),
  );
  // Not carried over: the kept place has an account, and that says how it is
  // paid back. Undo brings the place back without its link, and without these.
  await dropSeatPayouts(tx, mergedId);

  await tx
    .update(participants)
    .set({ removedAt: now, mergedIntoId: keptId, updatedAt: now })
    .where(eq(participants.id, mergedId));

  return {
    expenses: expenseRecords,
    settlements: settlementRecords,
    recurring: recurringRecords,
    expenseAuthors: expenseAuthors.map((row) => row.id),
    settlementAuthors: settlementAuthors.map((row) => row.id),
    recurringAuthors: recurringAuthors.map((row) => row.id),
    attachments: movedAttachments.map((row) => row.id),
    activity: movedActivity.map((row) => row.id),
    reminders: reminderRows,
    groupCreator: creator.length > 0,
    defaultSplit,
    importRuns: movedRuns,
    revokedInvitations: revoked.map((row) => row.id),
  };
}

/* ------------------------------------------------------------------------ */
/* Doing the merge                                                           */
/* ------------------------------------------------------------------------ */

async function groupFacts(
  tx: Database,
  groupId: string,
): Promise<Pick<GroupAccess, "groupId" | "group">> {
  const [group] = await tx
    .select({
      id: groups.id,
      name: groups.name,
      currencyMode: groups.currencyMode,
      baseCurrency: groups.baseCurrency,
      timezone: groups.timezone,
      archivedAt: groups.archivedAt,
    })
    .from(groups)
    .where(eq(groups.id, groupId))
    .limit(1);
  if (!group) throw gone();
  if (group.archivedAt !== null) {
    throw new MergeError("mergeGone", "This group is archived.");
  }
  return { groupId: group.id, group };
}

/** Test seams, and nothing a caller in the product sets. */
export interface MergeTestHooks {
  /**
   * Runs after the rows have moved and before the balance guard — where the
   * guard's own test breaks the share-combining on purpose, to watch it
   * refuse and roll everything back.
   */
  readonly afterMove?: (tx: Database) => Promise<void>;
}

interface DoMerge {
  readonly groupId: string;
  readonly keptId: string;
  readonly mergedId: string;
  readonly keptName: string;
  readonly accountUserId: string;
  readonly accountName: string;
  readonly ownerUserId: string | null;
  readonly startedByUserId: string;
  readonly existingMergeId?: string;
  readonly now: Date;
  readonly hooks?: MergeTestHooks;
}

/** The merge itself, inside the caller's transaction, both places locked. */
async function doMerge(
  tx: Database,
  input: DoMerge,
  conflict: boolean,
): Promise<string> {
  const facts = await groupFacts(tx, input.groupId);
  const before = await loadGroupBalances(facts, { db: tx });

  const [kept] = await tx
    .select({ displayName: participants.displayName })
    .from(participants)
    .where(eq(participants.id, input.keptId));
  const [merged] = await tx
    .select({ displayName: participants.displayName })
    .from(participants)
    .where(eq(participants.id, input.mergedId));
  const previousName = kept!.displayName;
  const keptName =
    input.keptName === merged!.displayName ? merged!.displayName : previousName;

  const record = await moveRows(
    tx,
    input.groupId,
    input.keptId,
    input.mergedId,
    input.now,
  );
  if (keptName !== previousName) {
    await tx
      .update(participants)
      .set({ displayName: keptName, updatedAt: input.now })
      .where(eq(participants.id, input.keptId));
  }

  await input.hooks?.afterMove?.(tx);

  const after = await loadGroupBalances(facts, { db: tx });
  assertNobodyElseMoved(before, after, {
    keptId: input.keptId,
    mergedId: input.mergedId,
  });

  const values = {
    status: "done" as const,
    conflict,
    previousName,
    keptName,
    ownerUserId: input.ownerUserId,
    record,
    completedAt: input.now,
  };
  let mergeId: string;
  if (input.existingMergeId) {
    await tx
      .update(placeMerges)
      .set(values)
      .where(eq(placeMerges.id, input.existingMergeId));
    await retireMergeRequestNotifications(tx, [input.existingMergeId]);
    mergeId = input.existingMergeId;
  } else {
    const [row] = await tx
      .insert(placeMerges)
      .values({
        ...values,
        groupId: input.groupId,
        keptParticipantId: input.keptId,
        mergedParticipantId: input.mergedId,
        accountUserId: input.accountUserId,
        startedByUserId: input.startedByUserId,
      })
      .returning({ id: placeMerges.id });
    mergeId = row!.id;
  }

  const owner = input.ownerUserId
    ? await ownerSeat(tx, input.groupId, input.ownerUserId)
    : null;
  await recordActivity(tx, {
    groupId: input.groupId,
    action: "participant.merged",
    entityType: "place_merge",
    entityId: mergeId,
    actorType: "user",
    actorUserId: input.accountUserId,
    actorParticipantId: input.keptId,
    actorLabel: input.accountName,
    metadata: {
      // Names, as every participant event keeps them, and the two places by
      // id so the line can follow a rename.
      displayName: merged!.displayName,
      mergedName: merged!.displayName,
      keptName,
      participantId: input.keptId,
      ...(owner && input.ownerUserId !== input.accountUserId
        ? { ownerName: owner.displayName, ownerParticipantId: owner.id }
        : {}),
    },
  });
  return mergeId;
}

async function ownerSeat(
  tx: Database,
  groupId: string,
  userId: string,
): Promise<{ id: string; displayName: string } | null> {
  const [row] = await tx
    .select({ id: participants.id, displayName: participants.displayName })
    .from(groupMembers)
    .innerJoin(participants, eq(participants.id, groupMembers.participantId))
    .where(
      and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId)),
    )
    .limit(1);
  return row ?? null;
}

export type MergeOutcome =
  | { readonly status: "done"; readonly mergeId: string }
  | { readonly status: "awaiting_owner"; readonly mergeId: string }
  | { readonly status: "awaiting_account"; readonly mergeId: string };

/**
 * "This is also me": the account holder folds a guest place this device
 * holds the link to into their own place in the same group (F1, the B2 row).
 *
 * The proof is the cookie, read again here — `tokens` are the device's guest
 * session tokens, never an id the browser names — exactly as
 * `claimGuestSessions` reads them. Finished on this one press when there is
 * no conflict, or when the account holder owns the group (one press is both);
 * otherwise waits for an owner (`confirmMerge`).
 */
export async function startMergeFromDevice(
  user: UserActor,
  tokens: readonly string[],
  input: { readonly groupId: string; readonly keptName?: string },
  options: { db?: Database; now?: Date; hooks?: MergeTestHooks } = {},
): Promise<MergeOutcome> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const held = await resolveGuestSessions(tokens, { db, now });
  const session = held.find((one) => one.groupId === input.groupId);
  if (!session) {
    throw new MergeError(
      "mergeNotOnDevice",
      "This device does not hold the link to that place.",
    );
  }
  const access = await authorizeGroup(user, input.groupId, {
    db,
    requireActive: true,
  });
  if (!access.participantId) throw gone();
  const keptId = access.participantId;
  const mergedId = session.context.participantId;
  const notificationIds: string[] = [];

  const outcome = await db.transaction(async (tx) => {
    const rows = await lockPlaces(tx, input.groupId, [keptId, mergedId]);
    const { kept, merged } = keptAndMerged(rows, [keptId, mergedId]);
    if (kept.id !== keptId || kept.userId !== user.userId) throw gone();
    await refuseIfWaiting(tx, kept.id, merged.id);

    const conflicts = await findConflicts(
      tx,
      input.groupId,
      kept.id,
      merged.id,
    );
    const conflict = hasConflict(conflicts);
    const owns = access.role === "owner";
    if (conflict && !owns) {
      const [row] = await tx
        .insert(placeMerges)
        .values({
          groupId: input.groupId,
          keptParticipantId: kept.id,
          mergedParticipantId: merged.id,
          accountUserId: user.userId,
          startedByUserId: user.userId,
          status: "awaiting_owner",
          conflict: true,
          previousName: kept.displayName,
          keptName: input.keptName ?? kept.displayName,
        })
        .returning({ id: placeMerges.id });
      notificationIds.push(
        ...(await recordMergeRequestNotification(tx, {
          type: "merge.confirm_requested",
          groupId: input.groupId,
          groupName: access.group.name,
          mergeId: row!.id,
          userIds: await ownersOf(tx, input.groupId, user.userId),
          actorLabel: kept.displayName,
          keptName: kept.displayName,
          mergedName: merged.displayName,
        })),
      );
      return { status: "awaiting_owner", mergeId: row!.id } as const;
    }

    const mergeId = await doMerge(
      tx,
      {
        groupId: input.groupId,
        keptId: kept.id,
        mergedId: merged.id,
        keptName: input.keptName ?? kept.displayName,
        accountUserId: user.userId,
        accountName: user.name,
        ownerUserId: conflict ? user.userId : null,
        startedByUserId: user.userId,
        now,
        hooks: options.hooks,
      },
      conflict,
    );
    return { status: "done", mergeId } as const;
  });
  // Pushed at once: nothing on the asker's screen takes the request back.
  await dispatchNotifications(notificationIds);
  return outcome;
}

/** Every owner of the group but `except`, who is asking. */
async function ownersOf(
  tx: Database,
  groupId: string,
  except: string,
): Promise<string[]> {
  const rows = await tx
    .select({ userId: groupMembers.userId })
    .from(groupMembers)
    .where(
      and(eq(groupMembers.groupId, groupId), eq(groupMembers.role, "owner")),
    );
  return rows.map((row) => row.userId).filter((id) => id !== except);
}

/**
 * "Merge with…" on the People page: an owner names two places in the group.
 *
 * The place with an account is the one kept, whichever was picked first.
 * When the owner is that account, their press is both and the merge is done;
 * otherwise it waits for the account holder (`acceptMerge`).
 */
export async function startMergeAsOwner(
  access: GroupAccess,
  input: {
    readonly placeId: string;
    readonly otherId: string;
    /** Only when the owner is the account holder, whose press is the merge. */
    readonly keptName?: string;
  },
  options: { db?: Database; now?: Date; hooks?: MergeTestHooks } = {},
): Promise<MergeOutcome> {
  requirePermission(access, "removeParticipants");
  if (access.actor.kind !== "user") {
    throw new MergeError("mergeGone", "Only an owner can start this.");
  }
  const owner = access.actor;
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const ids = [input.placeId, input.otherId] as const;
  const notificationIds: string[] = [];

  const outcome = await db.transaction(async (tx) => {
    const rows = await lockPlaces(tx, access.groupId, ids);
    const { kept, merged } = keptAndMerged(rows, ids);
    await refuseIfWaiting(tx, kept.id, merged.id);
    const conflicts = await findConflicts(
      tx,
      access.groupId,
      kept.id,
      merged.id,
    );
    const conflict = hasConflict(conflicts);

    if (kept.userId === owner.userId) {
      const mergeId = await doMerge(
        tx,
        {
          groupId: access.groupId,
          keptId: kept.id,
          mergedId: merged.id,
          keptName: input.keptName ?? kept.displayName,
          accountUserId: owner.userId,
          accountName: owner.name,
          ownerUserId: conflict ? owner.userId : null,
          startedByUserId: owner.userId,
          now,
          hooks: options.hooks,
        },
        conflict,
      );
      return { status: "done", mergeId } as const;
    }

    const [row] = await tx
      .insert(placeMerges)
      .values({
        groupId: access.groupId,
        keptParticipantId: kept.id,
        mergedParticipantId: merged.id,
        accountUserId: kept.userId,
        startedByUserId: owner.userId,
        ownerUserId: owner.userId,
        status: "awaiting_account",
        conflict,
        previousName: kept.displayName,
        keptName: kept.displayName,
      })
      .returning({ id: placeMerges.id });
    const seat = await ownerSeat(tx, access.groupId, owner.userId);
    notificationIds.push(
      ...(await recordMergeRequestNotification(tx, {
        type: "merge.requested",
        groupId: access.groupId,
        groupName: access.group.name,
        mergeId: row!.id,
        userIds: [kept.userId],
        actorLabel: seat?.displayName ?? owner.name,
        keptName: kept.displayName,
        mergedName: merged.displayName,
      })),
    );
    return { status: "awaiting_account", mergeId: row!.id } as const;
  });
  await dispatchNotifications(notificationIds);
  return outcome;
}

/** One question about a pair at a time. */
async function refuseIfWaiting(
  tx: Database,
  keptId: string,
  mergedId: string,
): Promise<void> {
  const [waiting] = await tx
    .select({ id: placeMerges.id })
    .from(placeMerges)
    .where(
      and(
        inArray(placeMerges.status, ["awaiting_owner", "awaiting_account"]),
        or(
          inArray(placeMerges.mergedParticipantId, [keptId, mergedId]),
          inArray(placeMerges.keptParticipantId, [keptId, mergedId]),
        ),
      ),
    )
    .limit(1);
  if (waiting) {
    throw new MergeError(
      "mergeGone",
      "A merge of one of these places is already waiting for an answer.",
    );
  }
}

async function waitingMerge(
  tx: Database,
  mergeId: string,
  status: "awaiting_owner" | "awaiting_account",
) {
  if (!/^[0-9a-f-]{36}$/i.test(mergeId)) throw gone();
  const [row] = await tx
    .select()
    .from(placeMerges)
    .where(and(eq(placeMerges.id, mergeId), eq(placeMerges.status, status)))
    .limit(1)
    .for("update");
  if (!row) throw gone();
  return row;
}

/**
 * F3, an owner's side: confirms a merge with a conflict that the account
 * holder asked for. The rows are read again now, so the merge done is the one
 * the data allows today, not the one it allowed when it was asked.
 */
export async function confirmMerge(
  access: GroupAccess,
  mergeId: string,
  options: { db?: Database; now?: Date; hooks?: MergeTestHooks } = {},
): Promise<MergeOutcome> {
  requirePermission(access, "removeParticipants");
  if (access.actor.kind !== "user") throw gone();
  const owner = access.actor;
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  return db.transaction(async (tx) => {
    const row = await waitingMerge(tx, mergeId, "awaiting_owner");
    if (row.groupId !== access.groupId) throw gone();
    const ids = [row.keptParticipantId, row.mergedParticipantId] as const;
    const { kept, merged } = keptAndMerged(
      await lockPlaces(tx, row.groupId, ids),
      ids,
    );
    if (kept.id !== row.keptParticipantId || kept.userId !== row.accountUserId)
      throw gone();
    const conflict = hasConflict(
      await findConflicts(tx, row.groupId, kept.id, merged.id),
    );
    const [account] = await tx
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, row.accountUserId));
    await doMerge(
      tx,
      {
        groupId: row.groupId,
        keptId: kept.id,
        mergedId: merged.id,
        keptName: row.keptName,
        accountUserId: row.accountUserId,
        accountName: account?.name ?? kept.displayName,
        ownerUserId: owner.userId,
        startedByUserId: row.startedByUserId ?? row.accountUserId,
        existingMergeId: row.id,
        now,
        hooks: options.hooks,
      },
      conflict,
    );
    return { status: "done", mergeId: row.id } as const;
  });
}

/**
 * F3, the account holder's side: accepts a merge an owner started, choosing
 * which name stays. Only the account whose place is kept can.
 */
export async function acceptMerge(
  user: UserActor,
  mergeId: string,
  input: { readonly keptName?: string } = {},
  options: { db?: Database; now?: Date; hooks?: MergeTestHooks } = {},
): Promise<MergeOutcome> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  return db.transaction(async (tx) => {
    const row = await waitingMerge(tx, mergeId, "awaiting_account");
    if (row.accountUserId !== user.userId) throw gone();
    const ids = [row.keptParticipantId, row.mergedParticipantId] as const;
    const places = await lockPlaces(tx, row.groupId, ids);
    // Once their place is locked, so that a removal cannot land in between.
    await accessForMerge(tx, user, row.groupId, { requireActive: true });
    const { kept, merged } = keptAndMerged(places, ids);
    if (kept.id !== row.keptParticipantId || kept.userId !== user.userId)
      throw gone();
    const conflict = hasConflict(
      await findConflicts(tx, row.groupId, kept.id, merged.id),
    );
    await doMerge(
      tx,
      {
        groupId: row.groupId,
        keptId: kept.id,
        mergedId: merged.id,
        keptName: input.keptName ?? kept.displayName,
        accountUserId: user.userId,
        accountName: user.name,
        ownerUserId: row.ownerUserId,
        startedByUserId: row.startedByUserId ?? user.userId,
        existingMergeId: row.id,
        now,
        hooks: options.hooks,
      },
      conflict,
    );
    return { status: "done", mergeId: row.id } as const;
  });
}

/**
 * "Keep both": the person asked says no. An owner declines what waits for an
 * owner, the account holder what waits for them, and either only while they are
 * in the group; nothing moves either way.
 */
export async function declineMerge(
  user: UserActor,
  mergeId: string,
  options: { db?: Database } = {},
): Promise<void> {
  const db = options.db ?? getDb();
  await db.transaction(async (tx) => {
    if (!/^[0-9a-f-]{36}$/i.test(mergeId)) throw gone();
    const [row] = await tx
      .select()
      .from(placeMerges)
      .where(
        and(
          eq(placeMerges.id, mergeId),
          inArray(placeMerges.status, ["awaiting_owner", "awaiting_account"]),
        ),
      )
      .limit(1)
      .for("update");
    if (!row) throw gone();
    const access = await accessForMerge(tx, user, row.groupId);
    const allowed =
      row.status === "awaiting_account"
        ? row.accountUserId === user.userId
        : access.role === "owner";
    if (!allowed) throw gone();
    await tx
      .update(placeMerges)
      .set({ status: "declined" })
      .where(eq(placeMerges.id, row.id));
    await retireMergeRequestNotifications(tx, [row.id]);
  });
}

/**
 * The Undo on "Keep both": asks the same question again, while nothing has
 * moved since. Open to whoever declined it, by the rule `declineMerge` used;
 * the card comes back from `listWaitingMerges`, and its badge row is written
 * again, not pushed — it already reached the lock screen once.
 */
export async function undoDeclineMerge(
  user: UserActor,
  mergeId: string,
  options: { db?: Database } = {},
): Promise<void> {
  const db = options.db ?? getDb();
  await db.transaction(async (tx) => {
    if (!/^[0-9a-f-]{36}$/i.test(mergeId)) throw gone();
    const [row] = await tx
      .select()
      .from(placeMerges)
      .where(
        and(eq(placeMerges.id, mergeId), eq(placeMerges.status, "declined")),
      )
      .limit(1)
      .for("update");
    if (!row) throw gone();
    // An owner-started merge names its owner from the start; one waiting for
    // an owner has none until an owner confirms it.
    const status =
      row.ownerUserId !== null && row.startedByUserId === row.ownerUserId
        ? ("awaiting_account" as const)
        : ("awaiting_owner" as const);
    const access = await accessForMerge(tx, user, row.groupId);
    const allowed =
      status === "awaiting_account"
        ? row.accountUserId === user.userId
        : access.role === "owner";
    if (!allowed) throw gone();
    const ids = [row.keptParticipantId, row.mergedParticipantId] as const;
    const live = (await lockPlaces(tx, row.groupId, ids)).filter(
      (place) => place.removedAt === null,
    );
    if (live.length !== 2) throw gone();
    await refuseIfWaiting(tx, row.keptParticipantId, row.mergedParticipantId);
    await tx
      .update(placeMerges)
      .set({ status })
      .where(eq(placeMerges.id, row.id));

    const [group] = await tx
      .select({ name: groups.name })
      .from(groups)
      .where(eq(groups.id, row.groupId));
    const kept = live.find((place) => place.id === row.keptParticipantId)!;
    const merged = live.find((place) => place.id === row.mergedParticipantId)!;
    const asker =
      status === "awaiting_account"
        ? await ownerSeat(tx, row.groupId, row.ownerUserId!)
        : null;
    await recordMergeRequestNotification(tx, {
      type:
        status === "awaiting_account"
          ? "merge.requested"
          : "merge.confirm_requested",
      groupId: row.groupId,
      groupName: group?.name ?? "",
      mergeId: row.id,
      userIds:
        status === "awaiting_account"
          ? [row.accountUserId]
          : await ownersOf(tx, row.groupId, row.accountUserId),
      actorLabel: asker?.displayName ?? kept.displayName,
      keptName: kept.displayName,
      mergedName: merged.displayName,
      alreadyTold: true,
    });
  });
}

/* ------------------------------------------------------------------------ */
/* Undo                                                                      */
/* ------------------------------------------------------------------------ */

function editedRefusal(description: string, at: string): MergeError {
  return new MergeError(
    "mergeUndoEdited",
    `${description} was changed after the merge, so this can't be put back as it was.`,
    { expense: description, date: Date.parse(at) || 0 },
  );
}

/** Whether `userId` is one of the two who agreed to the merge. */
function agreed(
  row: { accountUserId: string; ownerUserId: string | null },
  userId: string,
) {
  return row.accountUserId === userId || row.ownerUserId === userId;
}

/**
 * Undo: puts back exactly what the merge moved. Open for thirty days, and only
 * to the two who agreed, for as long as they are in the group; refused, naming
 * the entry, when anything the merge rewrote has been edited since — putting
 * the old rows back would throw that edit away.
 *
 * Returns the group it changed, read from the merge, for the caller to redraw.
 */
export async function undoMerge(
  user: UserActor,
  mergeId: string,
  options: { db?: Database; now?: Date } = {},
): Promise<{ readonly groupId: string }> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  if (!/^[0-9a-f-]{36}$/i.test(mergeId)) throw gone();

  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(placeMerges)
      .where(and(eq(placeMerges.id, mergeId), eq(placeMerges.status, "done")))
      .limit(1)
      .for("update");
    if (!row || !row.record || !row.completedAt) throw gone();
    const keptId = row.keptParticipantId;
    const mergedId = row.mergedParticipantId;
    const ids = [keptId, mergedId] as const;
    /*
     * Locked before the access is read, not after. `removeParticipant` locks
     * the place of whoever is leaving, and the kept place is the account
     * holder's own, so their removal either committed before this — and the
     * membership read next is gone — or waits until the undo is done. The
     * other person who may ask is the owner, who cannot be removed at all.
     */
    const places = await lockPlaces(tx, row.groupId, ids);
    // Before anything that says there is a merge here to be asked about.
    await accessForMerge(tx, user, row.groupId, { requireActive: true });
    if (!agreed(row, user.userId)) {
      throw new MergeError(
        "mergeUndoNotYours",
        "Only the two people who agreed to this merge can undo it.",
      );
    }
    if (now.getTime() - row.completedAt.getTime() > MERGE_UNDO_MS) {
      throw new MergeError(
        "mergeUndoExpired",
        "This merge is more than 30 days old, so it stands.",
      );
    }
    const record = row.record as MergeRecord;
    const [folded] = await tx
      .select({ mergedIntoId: participants.mergedIntoId })
      .from(participants)
      .where(eq(participants.id, mergedId));
    if (places.length !== 2 || folded?.mergedIntoId !== keptId) throw gone();
    /*
     * Both places are the account holder's. Once they have left the group,
     * putting the folded one back would return them to it as a guest place,
     * and split the balance they left square between a place in the group and
     * one that is not. Their place is restored first, and then this works.
     */
    if (places.find((place) => place.id === keptId)!.removedAt !== null) {
      throw gone();
    }

    // Refused before anything is written, naming what was edited.
    if (record.expenses.length > 0) {
      const current = await tx
        .select({
          id: expenses.id,
          description: expenses.description,
          version: entryVersion(expenses.updatedAt),
        })
        .from(expenses)
        .where(
          inArray(
            expenses.id,
            record.expenses.map((one) => one.id),
          ),
        );
      for (const kept of record.expenses) {
        const now = current.find((one) => one.id === kept.id);
        if (!now || now.version !== kept.version) {
          throw editedRefusal(
            now?.description ?? kept.description,
            now?.version ?? "",
          );
        }
      }
    }
    if (record.recurring.length > 0) {
      const current = await tx
        .select({
          id: recurringExpenses.id,
          description: recurringExpenses.description,
          version: entryVersion(recurringExpenses.updatedAt),
        })
        .from(recurringExpenses)
        .where(
          inArray(
            recurringExpenses.id,
            record.recurring.map((one) => one.id),
          ),
        );
      for (const kept of record.recurring) {
        const now = current.find((one) => one.id === kept.id);
        if (!now || now.version !== kept.version) {
          throw editedRefusal(
            now?.description ?? kept.description,
            now?.version ?? "",
          );
        }
      }
    }
    if (record.settlements.length > 0) {
      const current = await tx
        .select({
          id: settlements.id,
          version: entryVersion(settlements.updatedAt),
        })
        .from(settlements)
        .where(
          inArray(
            settlements.id,
            record.settlements.map((one) => one.id),
          ),
        );
      for (const kept of record.settlements) {
        const now = current.find((one) => one.id === kept.id);
        if (!now || now.version !== kept.version) {
          throw new MergeError(
            "mergeUndoRepaymentEdited",
            "A repayment was changed after the merge, so this can't be put back as it was.",
            { date: Date.parse(now?.version ?? "") || 0 },
          );
        }
      }
    }

    const facts = await groupFacts(tx, row.groupId);
    const before = await loadGroupBalances(facts, { db: tx });

    // The folded place first: the rows put back below name it again.
    await tx
      .update(participants)
      .set({ removedAt: null, mergedIntoId: null, updatedAt: now })
      .where(eq(participants.id, mergedId));

    for (const expense of record.expenses) {
      await tx
        .delete(expensePayers)
        .where(eq(expensePayers.expenseId, expense.id));
      await tx
        .delete(expenseShares)
        .where(eq(expenseShares.expenseId, expense.id));
      const restore = (rows: readonly AllocationRow[]) =>
        rows.map((one) => ({
          id: one.id,
          expenseId: expense.id,
          participantId: one.participantId,
          amount: BigInt(one.amount),
          convertedAmount: asBigint(one.convertedAmount),
        }));
      if (expense.payers.length > 0) {
        await tx.insert(expensePayers).values(restore(expense.payers));
      }
      if (expense.shares.length > 0) {
        await tx.insert(expenseShares).values(restore(expense.shares));
      }
      await tx
        .update(expenses)
        .set({
          splitMethod: expense.splitMethod,
          splitInput: expense.splitInput,
          updatedAt: nextVersion(expenses.updatedAt),
        })
        .where(eq(expenses.id, expense.id));
    }
    for (const settlement of record.settlements) {
      await tx
        .update(settlements)
        .set({
          fromParticipantId: settlement.from,
          toParticipantId: settlement.to,
          betweenOwnPlaces: settlement.marked,
          updatedAt: nextVersion(settlements.updatedAt),
        })
        .where(eq(settlements.id, settlement.id));
    }
    for (const template of record.recurring) {
      await tx
        .update(recurringExpenses)
        .set({
          payers: template.payers,
          splitMethod: template.splitMethod,
          splitInput: template.splitInput,
          updatedAt: nextVersion(recurringExpenses.updatedAt),
        })
        .where(eq(recurringExpenses.id, template.id));
    }

    const back = <T extends { id: unknown }>(
      ids: readonly string[],
      run: (ids: string[]) => Promise<T[]>,
    ) => (ids.length > 0 ? run([...ids]) : Promise.resolve([]));
    await back(record.expenseAuthors, (list) =>
      tx
        .update(expenses)
        .set({ createdByParticipantId: mergedId })
        .where(
          and(
            inArray(expenses.id, list),
            eq(expenses.createdByParticipantId, keptId),
          ),
        )
        .returning({ id: expenses.id }),
    );
    await back(record.settlementAuthors, (list) =>
      tx
        .update(settlements)
        .set({ createdByParticipantId: mergedId })
        .where(
          and(
            inArray(settlements.id, list),
            eq(settlements.createdByParticipantId, keptId),
          ),
        )
        .returning({ id: settlements.id }),
    );
    await back(record.recurringAuthors, (list) =>
      tx
        .update(recurringExpenses)
        .set({ createdByParticipantId: mergedId })
        .where(
          and(
            inArray(recurringExpenses.id, list),
            eq(recurringExpenses.createdByParticipantId, keptId),
          ),
        )
        .returning({ id: recurringExpenses.id }),
    );
    await back(record.attachments, (list) =>
      tx
        .update(attachments)
        .set({ uploadedByParticipantId: mergedId })
        .where(
          and(
            inArray(attachments.id, list),
            eq(attachments.uploadedByParticipantId, keptId),
          ),
        )
        .returning({ id: attachments.id }),
    );
    await back(record.activity, (list) =>
      tx
        .update(activityEvents)
        .set({ actorParticipantId: mergedId })
        .where(
          and(
            inArray(activityEvents.id, list),
            eq(activityEvents.actorParticipantId, keptId),
          ),
        )
        .returning({ id: activityEvents.id }),
    );
    for (const reminder of record.reminders) {
      await tx
        .update(reminders)
        .set({
          fromParticipantId: reminder.from,
          toParticipantId: reminder.to,
        })
        .where(eq(reminders.id, reminder.id));
    }
    if (record.groupCreator) {
      await tx
        .update(groups)
        .set({ createdByParticipantId: mergedId })
        .where(
          and(
            eq(groups.id, row.groupId),
            eq(groups.createdByParticipantId, keptId),
          ),
        );
    }
    if (record.defaultSplit) {
      const [group] = await tx
        .select({ defaultSplit: groups.defaultSplit })
        .from(groups)
        .where(eq(groups.id, row.groupId));
      // Only if nobody has saved another one since.
      if (
        JSON.stringify(group?.defaultSplit ?? null) ===
        JSON.stringify(record.defaultSplit.after ?? null)
      ) {
        await tx
          .update(groups)
          .set({ defaultSplit: record.defaultSplit.before })
          .where(eq(groups.id, row.groupId));
      }
    }
    for (const run of record.importRuns) {
      await tx
        .update(importRuns)
        .set({ participantMapping: run.mapping })
        .where(eq(importRuns.id, run.id));
    }
    await tx
      .update(participants)
      .set({ displayName: row.previousName, updatedAt: now })
      .where(
        and(
          eq(participants.id, keptId),
          eq(participants.displayName, row.keptName),
        ),
      );

    const after = await loadGroupBalances(facts, { db: tx });
    assertNobodyElseMoved(before, after, { keptId, mergedId }, "undo");

    await tx
      .update(placeMerges)
      .set({ status: "undone", undoneAt: now })
      .where(eq(placeMerges.id, row.id));

    const [merged] = await tx
      .select({ displayName: participants.displayName })
      .from(participants)
      .where(eq(participants.id, mergedId));
    const seat = await ownerSeat(tx, row.groupId, user.userId);
    await recordActivity(tx, {
      groupId: row.groupId,
      action: "participant.merge_undone",
      entityType: "place_merge",
      entityId: row.id,
      actorType: "user",
      actorUserId: user.userId,
      actorParticipantId: seat?.id ?? null,
      actorLabel: user.name,
      metadata: {
        displayName: merged?.displayName ?? "",
        mergedName: merged?.displayName ?? "",
        keptName: row.previousName,
        participantId: keptId,
      },
    });
    return { groupId: row.groupId };
  });
}

/* ------------------------------------------------------------------------ */
/* Reading                                                                   */
/* ------------------------------------------------------------------------ */

/** A balance in one currency, before and after; positive is owed money. */
export interface MergePosition {
  readonly currency: string;
  readonly before: string;
  readonly after: string;
}

/**
 * Everything F2 draws, and nothing that names an account: places are named
 * by their ids in the group, which every screen of it already holds, and
 * whether the reader is the account holder or an owner is said as a flag.
 */
export interface MergePreview {
  readonly groupName: string;
  readonly kept: { readonly id: string; readonly name: string };
  readonly merged: { readonly id: string; readonly name: string };
  /** The kept place before and after, per currency; the merged one goes. */
  readonly keptPositions: readonly MergePosition[];
  readonly mergedPositions: readonly MergePosition[];
  /**
   * Everybody else who is not square, per currency: drawn "unchanged" beside
   * the two, because rule 1 makes it so and the server checks it.
   */
  readonly others: readonly {
    readonly id: string;
    readonly name: string;
    readonly positions: readonly { currency: string; amount: string }[];
  }[];
  /**
   * Each expense with a share for both places, as F2 draws Dinner: what the
   * two shares come to together, and what everybody else keeps.
   */
  readonly sharedExpenses: readonly {
    readonly description: string;
    readonly amount: string;
    readonly currency: string;
    readonly splitMethod: SplitMethod;
    readonly keptShare: string;
    readonly mergedShare: string;
    readonly others: readonly { name: string; share: string }[];
  }[];
  /** Live entries naming the folded place, which move. */
  readonly counts: {
    readonly expenses: number;
    readonly repayments: number;
    readonly recurring: number;
  };
  readonly conflicts: {
    readonly expenses: readonly string[];
    readonly recurring: readonly string[];
    readonly repayments: readonly {
      readonly amount: string;
      readonly currency: string;
      readonly settledOn: string;
      readonly fromMerged: boolean;
    }[];
  };
  /** Whether an owner confirms, and which one's name to show. */
  readonly ownerAsked: boolean;
  readonly ownerName: string | null;
  readonly readerIsAccount: boolean;
}

/**
 * F2: what a merge of these two places would move, read now. Reads only.
 *
 * `access` is the reader's own; any member may look, since the figures are
 * the group's balances they can already read. Refuses the same pairs the
 * merge would.
 */
export async function previewMerge(
  access: GroupAccess,
  input: { readonly placeId: string; readonly otherId: string },
  options: { db?: Database } = {},
): Promise<MergePreview> {
  const db = options.db ?? getDb();
  const ids = [input.placeId, input.otherId] as const;
  const rows = await db
    .select({
      id: participants.id,
      groupId: participants.groupId,
      displayName: participants.displayName,
      userId: participants.userId,
      removedAt: participants.removedAt,
    })
    .from(participants)
    .where(
      and(
        eq(participants.groupId, access.groupId),
        // The ids come from the page's address. One that is not a UUID is a
        // place that is not there, rather than PostgreSQL's error.
        inArray(
          participants.id,
          ids.filter((id) => z.uuid().safeParse(id).success),
        ),
      ),
    );
  const { kept, merged } = keptAndMerged(rows, ids);
  const conflicts = await findConflicts(db, access.groupId, kept.id, merged.id);
  const balances = await loadGroupBalances(access, { db });

  const positions = (id: string, after: (currency: string) => bigint) =>
    balances.currencies
      .map((entry) => {
        const before =
          entry.balances.find((row) => row.participantId === id)?.amount ?? 0n;
        return {
          currency: entry.currency,
          before: before.toString(),
          after: after(entry.currency).toString(),
        };
      })
      .filter((row) => row.before !== "0" || row.after !== "0");
  const at = (currency: string, id: string) =>
    balances.currencies
      .find((entry) => entry.currency === currency)
      ?.balances.find((row) => row.participantId === id)?.amount ?? 0n;

  const [liveExpenses] = await db
    .select({ count: sql<number>`count(DISTINCT ${expenses.id})::int` })
    .from(expenses)
    .leftJoin(expensePayers, eq(expensePayers.expenseId, expenses.id))
    .leftJoin(expenseShares, eq(expenseShares.expenseId, expenses.id))
    .where(
      and(
        eq(expenses.groupId, access.groupId),
        isNull(expenses.deletedAt),
        or(
          eq(expensePayers.participantId, merged.id),
          eq(expenseShares.participantId, merged.id),
        ),
      ),
    );
  const [liveRepayments] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(settlements)
    .where(
      and(
        eq(settlements.groupId, access.groupId),
        isNull(settlements.deletedAt),
        or(
          eq(settlements.fromParticipantId, merged.id),
          eq(settlements.toParticipantId, merged.id),
        ),
      ),
    );
  const templates = await db
    .select({
      payers: recurringExpenses.payers,
      splitInput: recurringExpenses.splitInput,
    })
    .from(recurringExpenses)
    .where(
      and(
        eq(recurringExpenses.groupId, access.groupId),
        isNull(recurringExpenses.deletedAt),
      ),
    );

  const names = new Map(
    (
      await db
        .select({ id: participants.id, name: participants.displayName })
        .from(participants)
        .where(eq(participants.groupId, access.groupId))
    ).map((row) => [row.id, row.name]),
  );
  const others = [...names.keys()]
    .filter((id) => id !== kept.id && id !== merged.id)
    .map((id) => ({
      id,
      name: names.get(id) ?? "",
      positions: balances.currencies
        .map((entry) => ({
          currency: entry.currency,
          amount: (
            entry.balances.find((row) => row.participantId === id)?.amount ?? 0n
          ).toString(),
        }))
        .filter((row) => row.amount !== "0"),
    }))
    .filter((row) => row.positions.length > 0);

  const sharedIds = conflicts.expenses.map((one) => one.id);
  const sharedRows =
    sharedIds.length === 0
      ? []
      : await db
          .select({
            id: expenses.id,
            description: expenses.description,
            amount: expenses.amount,
            currency: expenses.currency,
            splitMethod: expenses.splitMethod,
          })
          .from(expenses)
          .where(inArray(expenses.id, sharedIds));
  const shareRows =
    sharedIds.length === 0
      ? []
      : await db
          .select({
            expenseId: expenseShares.expenseId,
            participantId: expenseShares.participantId,
            amount: expenseShares.amount,
          })
          .from(expenseShares)
          .where(inArray(expenseShares.expenseId, sharedIds));
  const shareOf = (expenseId: string, id: string) =>
    shareRows
      .filter((row) => row.expenseId === expenseId && row.participantId === id)
      .reduce((sum, row) => sum + row.amount, 0n);
  const sharedExpenses = sharedIds.flatMap((id) => {
    const row = sharedRows.find((one) => one.id === id);
    if (!row) return [];
    return [
      {
        description: row.description,
        amount: row.amount.toString(),
        currency: row.currency,
        splitMethod: row.splitMethod,
        keptShare: shareOf(id, kept.id).toString(),
        mergedShare: shareOf(id, merged.id).toString(),
        others: shareRows
          .filter(
            (share) =>
              share.expenseId === id &&
              share.participantId !== kept.id &&
              share.participantId !== merged.id,
          )
          .map((share) => ({
            name: names.get(share.participantId) ?? "",
            share: share.amount.toString(),
          })),
      },
    ];
  });

  const conflict = hasConflict(conflicts);
  const [owner] = await db
    .select({ name: participants.displayName, userId: groupMembers.userId })
    .from(groupMembers)
    .innerJoin(participants, eq(participants.id, groupMembers.participantId))
    .where(
      and(
        eq(groupMembers.groupId, access.groupId),
        eq(groupMembers.role, "owner"),
      ),
    )
    .orderBy(asc(groupMembers.joinedAt))
    .limit(1);
  const ownerIsAccount = owner?.userId === kept.userId;
  const readerIsAccount =
    access.actor.kind === "user" && access.actor.userId === kept.userId;

  return {
    groupName: access.group.name,
    kept: { id: kept.id, name: kept.displayName },
    merged: { id: merged.id, name: merged.displayName },
    keptPositions: positions(
      kept.id,
      (currency) => at(currency, kept.id) + at(currency, merged.id),
    ),
    mergedPositions: positions(merged.id, () => 0n),
    others,
    sharedExpenses,
    counts: {
      expenses: liveExpenses?.count ?? 0,
      repayments: liveRepayments?.count ?? 0,
      recurring: templates.filter((one) => templatePeople(one).has(merged.id))
        .length,
    },
    conflicts: {
      expenses: conflicts.expenses.map((one) => one.description),
      recurring: conflicts.recurring.map((one) => one.description),
      repayments: conflicts.repayments.map((one) => ({
        amount: one.amount.toString(),
        currency: one.currency,
        settledOn: one.settledOn,
        fromMerged: one.fromMerged,
      })),
    },
    ownerAsked: conflict && !ownerIsAccount,
    ownerName: owner?.name ?? null,
    readerIsAccount,
  };
}

/** A merge waiting for the reader's answer: F3. */
export interface WaitingMerge {
  readonly mergeId: string;
  readonly groupId: string;
  readonly groupName: string;
  readonly keptName: string;
  readonly mergedName: string;
  /** The two places, by their ids in the group: what `previewMerge` reads. */
  readonly keptId: string;
  readonly mergedId: string;
  /**
   * Who asked, by their name in the group: the owner who started it, or the
   * account holder whose merge waits for an owner.
   */
  readonly askerName: string;
  /** `owner`: the reader confirms as an owner. `account`: as the place's holder. */
  readonly askedAs: "owner" | "account";
  readonly createdAt: Date;
}

const keptPlace = alias(participants, "kept_place");

/**
 * Every merge waiting for the reader, newest first, in the groups they are in
 * now. No account id in it.
 */
export async function listWaitingMerges(
  userId: string,
  options: { db?: Database } = {},
): Promise<WaitingMerge[]> {
  const db = options.db ?? getDb();
  const rows = await db
    .select({
      mergeId: placeMerges.id,
      groupId: placeMerges.groupId,
      groupName: groups.name,
      status: placeMerges.status,
      accountUserId: placeMerges.accountUserId,
      keptName: keptPlace.displayName,
      mergedName: participants.displayName,
      keptId: placeMerges.keptParticipantId,
      mergedId: placeMerges.mergedParticipantId,
      starterName: sql<string | null>`(
        SELECT p.display_name FROM ${participants} p
        WHERE p.group_id = ${placeMerges.groupId}
          AND p.user_id = ${placeMerges.startedByUserId}
          AND p.removed_at IS NULL
        LIMIT 1)`,
      createdAt: placeMerges.createdAt,
      role: groupMembers.role,
    })
    .from(placeMerges)
    .innerJoin(groups, eq(groups.id, placeMerges.groupId))
    .innerJoin(
      groupMembers,
      and(
        eq(groupMembers.groupId, placeMerges.groupId),
        eq(groupMembers.userId, userId),
      ),
    )
    .innerJoin(
      participants,
      eq(participants.id, placeMerges.mergedParticipantId),
    )
    .innerJoin(keptPlace, eq(keptPlace.id, placeMerges.keptParticipantId))
    .where(
      and(
        isNull(groups.archivedAt),
        inArray(placeMerges.status, ["awaiting_owner", "awaiting_account"]),
      ),
    )
    .orderBy(desc(placeMerges.createdAt));

  return rows
    .filter((row) =>
      row.status === "awaiting_account"
        ? row.accountUserId === userId
        : row.role === "owner",
    )
    .map((row) => ({
      mergeId: row.mergeId,
      groupId: row.groupId,
      groupName: row.groupName,
      keptName: row.keptName,
      mergedName: row.mergedName,
      keptId: row.keptId,
      mergedId: row.mergedId,
      askerName:
        row.status === "awaiting_account"
          ? (row.starterName ?? "")
          : row.keptName,
      askedAs: row.status === "awaiting_account" ? "account" : "owner",
      createdAt: row.createdAt,
    }));
}

/**
 * Whether the reader may undo a merge now, and until when: F4's toast and
 * F6's line. Null for everybody but the two who agreed, and null wherever
 * `undoMerge` would refuse them whatever has been edited: they have left the
 * group, it is archived, or the person whose places these are has left it.
 */
export async function undoableUntil(
  userId: string,
  mergeId: string,
  options: { db?: Database; now?: Date } = {},
): Promise<Date | null> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const [row] = await db
    .select({
      accountUserId: placeMerges.accountUserId,
      ownerUserId: placeMerges.ownerUserId,
      completedAt: placeMerges.completedAt,
      status: placeMerges.status,
    })
    .from(placeMerges)
    .innerJoin(groups, eq(groups.id, placeMerges.groupId))
    .innerJoin(
      groupMembers,
      and(
        eq(groupMembers.groupId, placeMerges.groupId),
        eq(groupMembers.userId, userId),
      ),
    )
    .innerJoin(keptPlace, eq(keptPlace.id, placeMerges.keptParticipantId))
    .where(
      and(
        eq(placeMerges.id, mergeId),
        isNull(groups.archivedAt),
        isNull(keptPlace.removedAt),
      ),
    )
    .limit(1);
  if (!row || row.status !== "done" || !row.completedAt) return null;
  if (!agreed(row, userId)) return null;
  const until = new Date(row.completedAt.getTime() + MERGE_UNDO_MS);
  return until > now ? until : null;
}

/**
 * The maintenance sweep's part: records whose thirty days are up. A merge
 * still standing then stands for good; one still waiting has lapsed.
 */
export async function prunePlaceMerges(
  now: Date = new Date(),
  options: { db?: Database } = {},
): Promise<number> {
  const db = options.db ?? getDb();
  const cutoff = new Date(now.getTime() - MERGE_UNDO_MS);
  const deleted = await db
    .delete(placeMerges)
    .where(
      lt(
        sql`coalesce(${placeMerges.completedAt}, ${placeMerges.createdAt})`,
        cutoff,
      ),
    )
    .returning({ id: placeMerges.id });
  return deleted.length;
}
