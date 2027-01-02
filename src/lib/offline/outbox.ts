import type { ExpenseInput, SettlementInput } from "@/modules/expenses/schemas";
import {
  OUTBOX_STORE,
  idbDelete,
  idbGet,
  idbGetAll,
  idbPut,
  idbUpdate,
  randomKey,
} from "./idb";
import { belongsTo, type DeviceActor, type EntryOwner } from "./owner";
import type { BlockReason } from "./replay";

/**
 * Changes typed with no server to send them to: new expenses and income, edits
 * of an expense, and repayments.
 *
 * The queue is per device, not per group: one list, drained in the order it
 * was filled, so an evening's expenses reach the server in the order they
 * happened rather than in whichever order the groups were opened.
 *
 * What is stored is the request body the server already accepts —
 * `expenseInputSchema`, minor-unit strings and all — and not some parallel
 * offline shape. An entry that came out of this queue is indistinguishable
 * from one typed with five bars of signal, because it is literally the same
 * payload; there is no second code path for the domain to drift along.
 */

/** The status an entry is in, from the reader's point of view. */
export type QueuedStatus =
  /** Waiting for a network. This is where nearly everything sits. */
  | "queued"
  /** Refused for a reason retrying will not fix; the reader has to look. */
  | "blocked";

/** What every queued change carries, whatever it would do. */
interface QueuedChange {
  /**
   * The idempotency key, which is also this record's primary key.
   *
   * One value doing both jobs is deliberate: it makes it structurally
   * impossible for the queue to hold two records that would write the same
   * expense, and impossible for a replay to be sent under a key other than the
   * one its record is filed under.
   */
  readonly clientKey: string;
  readonly groupId: string;
  /** Carried so the pending list can name the group with no network. */
  readonly groupName: string;
  /**
   * Who typed it, and so the only person it is ever sent as.
   *
   * The queue is the device's, and a device can change hands between an
   * entry being typed and a network turning up. Without this the flush sent
   * the entry under whichever session was present by then — see `owner.ts`.
   * Null only for an entry typed from a form that knew nobody, which is held
   * rather than sent.
   */
  readonly owner: EntryOwner | null;
  /**
   * The names of the people on it, by participant id, so the pending list can
   * say who without a server. Absent on a new expense, which says nothing
   * about people there.
   */
  readonly people?: Readonly<Record<string, string>>;
  /**
   * When a request carrying it last went out, answered or not. Dropping the
   * record after that does not mean the server does not have it.
   */
  readonly sentAt?: number | null;
  /** When the person pressed the button, not when it was sent. */
  readonly queuedAt: number;
  readonly attempts: number;
  readonly lastAttemptAt: number | null;
  readonly status: QueuedStatus;
  readonly blockedFor: BlockReason | null;
}

/** A new expense or income. Records from before there were kinds are these. */
export interface QueuedExpense extends QueuedChange {
  readonly kind?: "expense";
  readonly payload: ExpenseInput;
}

/** A change to an expense the server already has. */
export interface QueuedEdit extends QueuedChange {
  readonly kind: "edit";
  readonly payload: ExpenseInput;
  readonly expenseId: string;
  /**
   * The version the fields were read from. The server refuses the edit if the
   * expense has moved on since, so it never lands over somebody else's change.
   */
  readonly baseVersion: string;
  /**
   * The keys of the queued edits this one replaced, any of which may have
   * reached the server unheard. See `updateExpense`.
   */
  readonly supersedes: readonly string[];
}

/** A repayment between two people in the group. */
export interface QueuedRepayment extends QueuedChange {
  readonly kind: "repayment";
  readonly payload: SettlementInput;
  /**
   * Set once the person has been told one like it is already recorded and
   * said to record this one too.
   */
  readonly allowDuplicate?: boolean;
}

export type QueuedEntry = QueuedExpense | QueuedEdit | QueuedRepayment;

/**
 * Queue changes are broadcast rather than polled.
 *
 * Two listeners exist — the pending count in the group header and the sheet
 * that lists what is waiting — and both must move the moment an entry is
 * queued or sent. A store event would only tell other tabs; this tells this
 * one, which is where the reader is looking.
 */
type Listener = () => void;
const listeners = new Set<Listener>();

export function subscribeToOutbox(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function announce(): void {
  for (const listener of listeners) listener();
}

const flushRequests = new Set<Listener>();

export function subscribeToFlushRequests(listener: Listener): () => void {
  flushRequests.add(listener);
  return () => flushRequests.delete(listener);
}

/**
 * Asks whoever is sending the queue to do it now: after the person releases a
 * held change there is no reconnect coming to prompt it.
 */
export function requestFlush(): void {
  for (const listener of flushRequests) listener();
}

/** What the form says about a change it wants kept. */
interface Kept {
  groupId: string;
  groupName: string;
  owner: EntryOwner | null;
  people?: Readonly<Record<string, string>>;
  clientKey?: string;
  now?: number;
}

function unsent(input: Kept) {
  return {
    clientKey: input.clientKey ?? randomKey(),
    groupId: input.groupId,
    groupName: input.groupName,
    owner: input.owner,
    ...(input.people ? { people: input.people } : {}),
    queuedAt: input.now ?? Date.now(),
    attempts: 0,
    lastAttemptAt: null,
    status: "queued",
    blockedFor: null,
  } as const;
}

/**
 * Files a record, or throws when the device would not keep it — a private
 * window, a full disk. The queue is the only copy, so the form must not say
 * "saved" over a write that did not happen.
 */
async function file<T extends QueuedEntry>(entry: T): Promise<T> {
  if ((await idbPut(OUTBOX_STORE, entry)) === false) {
    throw new Error("The device would not keep this change.");
  }
  announce();
  return entry;
}

/**
 * Puts a new entry in the queue and hands back what was stored.
 *
 * The key is fixed before the first attempt to send and never changes
 * afterwards. That ordering is the whole guarantee: every attempt to write
 * this expense — the one happening now, the one after the tunnel, the one from
 * a tab that woke up tomorrow — carries the same key, so the server can
 * recognise them as one expense however many arrive.
 *
 * The caller may supply it, and the form does. It mints the key before
 * choosing between the server and the queue, so an entry that tried the
 * network first and fell back to here replays under the key that attempt used
 * — which is what makes a lost answer safe rather than a second expense.
 */
export function enqueueEntry(
  input: Kept & { payload: ExpenseInput },
): Promise<QueuedExpense> {
  return file({ ...unsent(input), payload: input.payload });
}

export function enqueueRepayment(
  input: Kept & { payload: SettlementInput },
): Promise<QueuedRepayment> {
  return file({
    ...unsent(input),
    kind: "repayment",
    payload: input.payload,
  });
}

/**
 * Queues a change to an existing expense.
 *
 * `replaces` is the key of a queued edit the form was filled from, so that
 * this one includes it. Only then is the older record dropped: two edits typed
 * over the same server copy do not include each other, and both are kept — the
 * second is refused as a conflict and shown.
 */
export async function enqueueEdit(
  input: Kept & {
    payload: ExpenseInput;
    expenseId: string;
    baseVersion: string;
    replaces?: string;
  },
): Promise<QueuedEdit> {
  const found = input.replaces ? await getQueued(input.replaces) : null;
  const replaced =
    found?.kind === "edit" && found.expenseId === input.expenseId
      ? found
      : null;

  const entry = await file<QueuedEdit>({
    ...unsent(input),
    kind: "edit",
    payload: input.payload,
    expenseId: input.expenseId,
    baseVersion: input.baseVersion,
    supersedes: replaced ? [...replaced.supersedes, replaced.clientKey] : [],
  });
  // After the new one is safely filed, never before.
  if (replaced) await removeQueued(replaced.clientKey);
  return entry;
}

/**
 * The person, shown what is on the server now, says theirs still stands: the
 * edit is queued afresh over the version they were shown, under a new key.
 */
export async function keepMine(
  entry: QueuedEdit,
  baseVersion: string,
  now: number = Date.now(),
): Promise<void> {
  await file<QueuedEdit>({
    ...entry,
    clientKey: randomKey(),
    baseVersion,
    supersedes: [],
    sentAt: null,
    queuedAt: now,
    attempts: 0,
    lastAttemptAt: null,
    status: "queued",
    blockedFor: null,
  });
  await removeQueued(entry.clientKey);
}

/** The person says a held repayment is a second payment, not the same one. */
export async function recordAnyway(entry: QueuedRepayment): Promise<void> {
  await idbUpdate(OUTBOX_STORE, entry.clientKey, {
    ...entry,
    allowDuplicate: true,
    attempts: 0,
    lastAttemptAt: null,
    status: "queued",
    blockedFor: null,
  } satisfies QueuedRepayment);
  announce();
}

export function getQueued(clientKey: string): Promise<QueuedEntry | null> {
  return idbGet<QueuedEntry>(OUTBOX_STORE, clientKey);
}

/** Notes that a request for this change is about to go out. */
export async function markSent(entry: QueuedEntry, now: number): Promise<void> {
  await idbUpdate(OUTBOX_STORE, entry.clientKey, { ...entry, sentAt: now });
}

/** Everything waiting, oldest first. */
export async function listQueued(): Promise<QueuedEntry[]> {
  const entries = await idbGetAll<QueuedEntry>(OUTBOX_STORE);
  return entries.sort((a, b) => a.queuedAt - b.queuedAt);
}

/**
 * What this reader has waiting in the group on screen, oldest first — the
 * group's own pending rows.
 *
 * Somebody else's entries are left out even when they are for the same group.
 * They will not be sent from here (see `flush.ts`), so listing them would be a
 * line saying "syncing" that never finishes, about an evening this reader did
 * not type.
 */
export async function listQueuedFor(
  actor: DeviceActor,
): Promise<QueuedEntry[]> {
  return (await listQueued()).filter(
    (entry) => entry.groupId === actor.groupId && belongsTo(entry.owner, actor),
  );
}

/**
 * The account's changes in every group but the one on screen.
 *
 * By default only the refused ones. A change waiting for a network shows on
 * its own group's screen, but a refused one is waiting for a person, and the
 * group may be the very thing they have lost: removed from it, they have no
 * screen there to be told on. Home asks for the waiting ones too. A guest has
 * one group, so there is no elsewhere.
 */
export async function listElsewhere(
  actor: DeviceActor,
  { waitingToo = false } = {},
): Promise<QueuedEntry[]> {
  if (!actor.userId) return [];
  return (await listQueued()).filter(
    (entry) =>
      (waitingToo || entry.status === "blocked") &&
      entry.groupId !== actor.groupId &&
      belongsTo(entry.owner, actor),
  );
}

export async function countQueued(): Promise<number> {
  return (await listQueued()).length;
}

/** Drops an entry: it reached the server, or the reader threw it away. */
export async function removeQueued(clientKey: string): Promise<void> {
  await idbDelete(OUTBOX_STORE, clientKey);
  announce();
}

/**
 * Records an attempt that did not land.
 *
 * Writes the attempt back whether it is going to be retried or not, so the
 * count and the timestamp the backoff reads stay true, and so a blocked entry
 * keeps the reason it was blocked for. Only over an entry that is still
 * there: the answer this follows may arrive after the entry was discarded, or
 * after signing out emptied the device.
 */
export async function recordAttempt(
  entry: QueuedEntry,
  update: {
    status: QueuedStatus;
    blockedFor: BlockReason | null;
    now?: number;
  },
): Promise<void> {
  const next = {
    ...entry,
    attempts: entry.attempts + 1,
    lastAttemptAt: update.now ?? Date.now(),
    status: update.status,
    blockedFor: update.blockedFor,
  };
  await idbUpdate(OUTBOX_STORE, entry.clientKey, next);
  announce();
}
