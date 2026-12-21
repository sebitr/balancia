import "server-only";
import { and, asc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { getDb, type Database } from "@/lib/db/client";
import {
  attachments,
  expenses,
  groups,
  participants,
  recurringExpenses,
  recurringOccurrences,
  settlements,
} from "@/lib/db/schema";
import { SPLIT_METHODS, type SplitMethod } from "@/modules/expenses/split";

/**
 * What an export needs to be restored faithfully that the screens' own reads
 * do not carry.
 *
 * Everything else in an export comes through the services the screens use, so
 * that a file cannot disagree with what was shown. These columns are not shown
 * anywhere as such — a split's original inputs, where a rate came from, which
 * entry a series generated, which receipt sits on which entry — so there is no
 * screen read to agree with, and they are read here, straight from the tables,
 * scoped to the one group the caller has already authorised.
 *
 * Nothing in here is a key to anything: no storage key, no token, no account
 * id. Who wrote an entry is the *place* that wrote it, which is a participant
 * id like every other in the file.
 */

export type RateSource = "manual" | "import" | "api";
export type ActorType = "user" | "guest" | "system";

export interface SplitEntryDetail {
  readonly participantId: string;
  readonly value?: string;
}

export interface GroupRestoreDetails {
  readonly group: {
    readonly description: string | null;
    readonly icon: string | null;
    readonly iconColor: string | null;
    readonly defaultSplit: {
      readonly method: SplitMethod;
      readonly includedIds: readonly string[];
      readonly values: Readonly<Record<string, string>>;
    } | null;
  };
  readonly participants: ReadonlyMap<
    string,
    { readonly removedAt: Date | null; readonly createdAt: Date }
  >;
  readonly expenses: ReadonlyMap<
    string,
    {
      readonly splitInput: {
        readonly method: SplitMethod;
        readonly entries: readonly SplitEntryDetail[];
      } | null;
      readonly exchangeRateSource: RateSource | null;
      readonly exchangeRateAt: Date | null;
      readonly createdByParticipantId: string | null;
      readonly createdByActorType: ActorType;
    }
  >;
  readonly receipts: ReadonlyMap<
    string,
    readonly {
      readonly id: string;
      readonly fileName: string;
      readonly contentType: string;
      readonly byteSize: bigint;
    }[]
  >;
  readonly settlements: ReadonlyMap<
    string,
    {
      readonly exchangeRateSource: RateSource | null;
      readonly exchangeRateAt: Date | null;
      readonly createdByParticipantId: string | null;
      readonly createdByActorType: ActorType;
    }
  >;
  readonly recurring: ReadonlyMap<
    string,
    {
      readonly notes: string | null;
      readonly exchangeRate: string | null;
      readonly exchangeRateSource: RateSource | null;
      readonly payers: readonly {
        readonly participantId: string;
        readonly amount: string;
      }[];
      readonly splitMethod: SplitMethod;
      readonly splitEntries: readonly SplitEntryDetail[];
      readonly nextRunAt: Date | null;
      readonly lastRunAt: Date | null;
      readonly createdAt: Date;
      readonly createdByParticipantId: string | null;
      readonly createdByActorType: ActorType;
      readonly occurrences: readonly {
        readonly occurrenceDate: string;
        readonly expenseId: string | null;
      }[];
    }
  >;
}

const isMethod = (value: unknown): value is SplitMethod =>
  typeof value === "string" &&
  (SPLIT_METHODS as readonly string[]).includes(value);

/**
 * A stored list of split entries, or null when the column holds something
 * else. It is `jsonb`, written by every version of the form since the first,
 * so it is read rather than cast: a row from before the current shape comes
 * out as "no inputs", which a restore treats like any expense without them.
 */
function entriesOf(value: unknown): SplitEntryDetail[] | null {
  if (!Array.isArray(value)) return null;
  const entries: SplitEntryDetail[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) return null;
    const { participantId, value: input } = item as Record<string, unknown>;
    if (typeof participantId !== "string") return null;
    if (input !== undefined && input !== null && typeof input !== "string") {
      return null;
    }
    entries.push(
      typeof input === "string"
        ? { participantId, value: input }
        : { participantId },
    );
  }
  return entries;
}

function splitInputOf(
  value: unknown,
): { method: SplitMethod; entries: SplitEntryDetail[] } | null {
  if (typeof value !== "object" || value === null) return null;
  const { method, entries } = value as Record<string, unknown>;
  if (!isMethod(method)) return null;
  const read = entriesOf(entries);
  return read ? { method, entries: read } : null;
}

function payersOf(
  value: unknown,
): { participantId: string; amount: string }[] | null {
  if (!Array.isArray(value)) return null;
  const payers: { participantId: string; amount: string }[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) return null;
    const { participantId, amount } = item as Record<string, unknown>;
    if (typeof participantId !== "string") return null;
    if (typeof amount !== "string" && typeof amount !== "number") return null;
    payers.push({ participantId, amount: String(amount) });
  }
  return payers;
}

function defaultSplitOf(
  value: unknown,
): GroupRestoreDetails["group"]["defaultSplit"] {
  if (typeof value !== "object" || value === null) return null;
  const { method, includedIds, values } = value as Record<string, unknown>;
  if (!isMethod(method) || !Array.isArray(includedIds)) return null;
  const ids = includedIds.filter((id): id is string => typeof id === "string");
  const kept: Record<string, string> = {};
  if (typeof values === "object" && values !== null) {
    for (const [id, entry] of Object.entries(values)) {
      if (typeof entry === "string") kept[id] = entry;
    }
  }
  return { method, includedIds: ids, values: kept };
}

export async function loadRestoreDetails(
  groupId: string,
  options: { db?: Database } = {},
): Promise<GroupRestoreDetails> {
  const db = options.db ?? getDb();

  const [
    [group],
    people,
    expenseRows,
    receiptRows,
    settlementRows,
    templateRows,
  ] = await Promise.all([
    db
      .select({
        description: groups.description,
        icon: groups.icon,
        iconColor: groups.iconColor,
        defaultSplit: groups.defaultSplit,
      })
      .from(groups)
      .where(eq(groups.id, groupId))
      .limit(1),
    db
      .select({
        id: participants.id,
        removedAt: participants.removedAt,
        createdAt: participants.createdAt,
      })
      .from(participants)
      .where(eq(participants.groupId, groupId)),
    db
      .select({
        id: expenses.id,
        splitInput: expenses.splitInput,
        exchangeRateSource: expenses.exchangeRateSource,
        exchangeRateAt: expenses.exchangeRateAt,
        createdByParticipantId: expenses.createdByParticipantId,
        createdByActorType: expenses.createdByActorType,
      })
      .from(expenses)
      .where(and(eq(expenses.groupId, groupId), isNull(expenses.deletedAt))),
    /*
     * The receipts on each entry, as the entry's own screen lists them: kept,
     * not removed. A removed receipt's file is deleted with it, so listing one
     * would promise something no restore could give back.
     */
    db
      .select({
        id: attachments.id,
        expenseId: attachments.expenseId,
        fileName: attachments.fileName,
        contentType: attachments.contentType,
        byteSize: attachments.byteSize,
      })
      .from(attachments)
      .where(
        and(
          eq(attachments.groupId, groupId),
          isNotNull(attachments.expenseId),
          isNull(attachments.deletedAt),
        ),
      )
      .orderBy(asc(attachments.createdAt), asc(attachments.id)),
    db
      .select({
        id: settlements.id,
        exchangeRateSource: settlements.exchangeRateSource,
        exchangeRateAt: settlements.exchangeRateAt,
        createdByParticipantId: settlements.createdByParticipantId,
        createdByActorType: settlements.createdByActorType,
      })
      .from(settlements)
      .where(
        and(eq(settlements.groupId, groupId), isNull(settlements.deletedAt)),
      ),
    db
      .select({
        id: recurringExpenses.id,
        notes: recurringExpenses.notes,
        exchangeRate: recurringExpenses.exchangeRate,
        exchangeRateSource: recurringExpenses.exchangeRateSource,
        payers: recurringExpenses.payers,
        splitMethod: recurringExpenses.splitMethod,
        splitInput: recurringExpenses.splitInput,
        nextRunAt: recurringExpenses.nextRunAt,
        lastRunAt: recurringExpenses.lastRunAt,
        createdAt: recurringExpenses.createdAt,
        createdByParticipantId: recurringExpenses.createdByParticipantId,
        createdByActorType: recurringExpenses.createdByActorType,
      })
      .from(recurringExpenses)
      .where(
        and(
          eq(recurringExpenses.groupId, groupId),
          isNull(recurringExpenses.deletedAt),
        ),
      ),
  ]);

  const occurrenceRows =
    templateRows.length === 0
      ? []
      : await db
          .select({
            templateId: recurringOccurrences.recurringExpenseId,
            occurrenceDate: recurringOccurrences.occurrenceDate,
            expenseId: recurringOccurrences.expenseId,
          })
          .from(recurringOccurrences)
          .where(
            inArray(
              recurringOccurrences.recurringExpenseId,
              templateRows.map((row) => row.id),
            ),
          )
          .orderBy(asc(recurringOccurrences.occurrenceDate));

  const receipts = new Map<
    string,
    {
      id: string;
      fileName: string;
      contentType: string;
      byteSize: bigint;
    }[]
  >();
  for (const row of receiptRows) {
    if (row.expenseId === null) continue;
    const list = receipts.get(row.expenseId) ?? [];
    list.push({
      id: row.id,
      fileName: row.fileName,
      contentType: row.contentType,
      byteSize: row.byteSize,
    });
    receipts.set(row.expenseId, list);
  }

  const occurrences = new Map<
    string,
    { occurrenceDate: string; expenseId: string | null }[]
  >();
  for (const row of occurrenceRows) {
    const list = occurrences.get(row.templateId) ?? [];
    list.push({ occurrenceDate: row.occurrenceDate, expenseId: row.expenseId });
    occurrences.set(row.templateId, list);
  }

  return {
    group: {
      description: group?.description ?? null,
      icon: group?.icon ?? null,
      iconColor: group?.iconColor ?? null,
      defaultSplit: defaultSplitOf(group?.defaultSplit),
    },
    participants: new Map(
      people.map((row) => [
        row.id,
        { removedAt: row.removedAt, createdAt: row.createdAt },
      ]),
    ),
    expenses: new Map(
      expenseRows.map((row) => [
        row.id,
        {
          splitInput: splitInputOf(row.splitInput),
          exchangeRateSource: row.exchangeRateSource,
          exchangeRateAt: row.exchangeRateAt,
          createdByParticipantId: row.createdByParticipantId,
          createdByActorType: row.createdByActorType,
        },
      ]),
    ),
    receipts,
    settlements: new Map(
      settlementRows.map((row) => [
        row.id,
        {
          exchangeRateSource: row.exchangeRateSource,
          exchangeRateAt: row.exchangeRateAt,
          createdByParticipantId: row.createdByParticipantId,
          createdByActorType: row.createdByActorType,
        },
      ]),
    ),
    recurring: new Map(
      templateRows.map((row) => [
        row.id,
        {
          notes: row.notes,
          exchangeRate: row.exchangeRate,
          exchangeRateSource: row.exchangeRateSource,
          payers: payersOf(row.payers) ?? [],
          splitMethod: row.splitMethod,
          splitEntries: entriesOf(row.splitInput) ?? [],
          nextRunAt: row.nextRunAt,
          lastRunAt: row.lastRunAt,
          createdAt: row.createdAt,
          createdByParticipantId: row.createdByParticipantId,
          createdByActorType: row.createdByActorType,
          occurrences: occurrences.get(row.id) ?? [],
        },
      ]),
    ),
  };
}
