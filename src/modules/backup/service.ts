import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, gt, inArray, isNull, lte, sql } from "drizzle-orm";
import { getDb, type Database } from "@/lib/db/client";
import {
  backupDestinations,
  backupKeys,
  backupRuns,
  users,
} from "@/lib/db/schema";
import { publish, QUEUES, type BackupRunPayload } from "@/lib/jobs/queue";
import { logger } from "@/lib/logger";
import { open, seal } from "@/lib/security/secret-box";
import { encryptTo, keyFingerprint, parseRecipient } from "./age";
import { buildBundle, serialiseBundle } from "./bundle";
import { onlyAgeFiles } from "./ciphertext";
import {
  BackupError,
  scrub,
  shownDetail,
  type BackupErrorCode,
} from "./errors";
import {
  bundleName,
  destinationTag,
  isListedBy,
  parseBundle,
  parseBundleName,
  selectPrunable,
  type RetentionMode,
} from "./naming";
import {
  credentialSchemas,
  PROVIDER_NAMES,
  type BackupProvider,
  type OwnOAuthApp,
} from "./providers";
import {
  nextRunAfter,
  nextRunOnFinish,
  retryDelayMs,
  shouldSkipUnchanged,
  type Frequency,
} from "./schedule";
import { listReceipts, syncReceipts, type ReceiptSync } from "./receipts";
import { getStorage, type StorageDriver } from "@/lib/storage";
import {
  openTransport,
  type BackupTransport,
  type OpenOptions,
} from "./transport";

/**
 * Cloud backup: keys, destinations, and the run that writes to one.
 *
 * The rules this file keeps, in the order they matter:
 *
 *  1. **A person only ever reaches their own rows.** Every function that takes
 *     a user takes it as part of the lookup, never as a check after it, so a
 *     destination id from someone else's account finds nothing.
 *  2. **Credentials are sealed at rest and never leave.** What the screens get
 *     is a `DestinationView`, which has no field a secret could be in.
 *  3. **A run records what happened, in every case.** It writes one
 *     `backup_runs` row and moves the destination's schedule whether it
 *     worked, found nothing to do, or failed — a backup that stops quietly is
 *     the failure this exists to prevent.
 *  4. **A run never throws at the queue.** A failure is data, with a code and
 *     a retry time. Handing it back to the queue would only retry it at once,
 *     which is the wrong cadence for a revoked token.
 */

/** The seal's purpose string; a ciphertext for one purpose opens for no other. */
const SEAL_PURPOSE = "backup-destination";

/**
 * A run that has been "running" this long is taken to be dead. Counted from
 * when a worker picked it up (`claimRun`), or from when it was queued if none
 * has yet.
 */
const STALE_RUN_MS = 2 * 60 * 60 * 1000;

/** What a run cut short by its server says about itself. */
const INTERRUPTED = {
  status: "failed",
  errorCode: "interrupted",
  errorDetail: "The server stopped before this backup finished.",
} as const;

/**
 * The runs this process is working on now, so that a stop which cuts them
 * short can close them (`closeRunsInHand`) instead of leaving them "running"
 * until the reaper's two hours are up.
 */
const runsInHand = new Set<string>();

/** How long a connection may wait in `setup` for the person to finish the wizard. */
const SETUP_GRACE_MS = 24 * 60 * 60 * 1000;

/** How soon a run that stopped at its receipt budget is picked up again. */
const RECEIPT_CONTINUE_MS = 60 * 60 * 1000;

export const MAX_DESTINATIONS_PER_USER = 5;

export type BackupInputCode =
  | "invalidKey"
  | "noKey"
  | "tooMany"
  | "notFound"
  | "invalidDetails"
  /** Stopped when the account was taken back; its owner has to turn it on. */
  | "held";

/** A refusal caused by what was asked, as opposed to a fault in the cloud. */
export class BackupInputError extends Error {
  readonly code: BackupInputCode;

  constructor(code: BackupInputCode, message = code) {
    super(message);
    this.name = "BackupInputError";
    this.code = code;
  }
}

// ── The recovery key's public half ───────────────────────────────────────────

export interface BackupKeyView {
  readonly fingerprint: string;
  readonly createdAt: Date;
}

export async function getBackupKey(
  userId: string,
  options: { db?: Database } = {},
): Promise<(BackupKeyView & { readonly recipient: string }) | null> {
  const db = options.db ?? getDb();
  const [row] = await db
    .select()
    .from(backupKeys)
    .where(eq(backupKeys.userId, userId))
    .limit(1);
  return row ?? null;
}

/**
 * Stores the public half of a recovery key.
 *
 * Only a *recipient* is accepted: `parseRecipient` refuses the private half
 * outright, so a client that sent the wrong string by mistake cannot make this
 * server hold the one thing it must never hold.
 *
 * Replacing a key changes what later backups are encrypted to. Files already
 * written stay readable by the old key only, which is why the screen asks
 * people to keep it.
 *
 * And it brings every running destination's next backup forward to now, for
 * the scheduler's next sweep. A new key is most often made because the old one
 * is lost, and until a backup is written under the new one, nothing in the
 * cloud is a copy its owner can open. That backup is written whatever else has
 * changed — the key is part of what a run compares (`contentHashOf`) — and
 * its receipts are sent again under the new key (`syncReceipts`).
 */
export async function saveBackupKey(
  userId: string,
  recipient: string,
  options: { db?: Database; now?: Date } = {},
): Promise<BackupKeyView> {
  const parsed = await parseRecipient(recipient);
  if (!parsed) throw new BackupInputError("invalidKey");
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const fingerprint = await keyFingerprint(parsed);

  return db.transaction(async (tx) => {
    const [previous] = await tx
      .select({ recipient: backupKeys.recipient })
      .from(backupKeys)
      .where(eq(backupKeys.userId, userId))
      .limit(1)
      .for("update");

    const [row] = await tx
      .insert(backupKeys)
      .values({ userId, recipient: parsed, fingerprint, createdAt: now })
      .onConflictDoUpdate({
        target: backupKeys.userId,
        set: { recipient: parsed, fingerprint, createdAt: now },
      })
      .returning({
        fingerprint: backupKeys.fingerprint,
        createdAt: backupKeys.createdAt,
      });
    if (!row) throw new Error("The key was not saved.");

    if (previous && previous.recipient !== parsed) {
      await tx
        .update(backupDestinations)
        .set({ nextRunAt: now, updatedAt: now })
        .where(
          and(
            eq(backupDestinations.userId, userId),
            eq(backupDestinations.status, "active"),
            gt(backupDestinations.nextRunAt, now),
          ),
        );
    }
    return row;
  });
}

// ── Sealed credentials ───────────────────────────────────────────────────────

function sealCredentials(id: string, credentials: unknown): string {
  // The id is sealed with them, so a row copied onto another destination does
  // not open there.
  return seal(SEAL_PURPOSE, JSON.stringify({ id, credentials }));
}

function openCredentials(id: string, sealed: string): unknown {
  const plain = open(SEAL_PURPOSE, sealed);
  if (plain === null) {
    throw new BackupError(
      "reconnect",
      "The saved details can no longer be read. This usually follows a change of AUTH_SECRET.",
    );
  }
  try {
    const parsed = JSON.parse(plain) as { id?: unknown; credentials?: unknown };
    if (parsed.id !== id) throw new Error("mismatch");
    return parsed.credentials;
  } catch {
    throw new BackupError("reconnect", "The saved details are damaged.");
  }
}

// ── Destinations ─────────────────────────────────────────────────────────────

export interface RunView {
  readonly id: string;
  readonly trigger: "schedule" | "manual";
  readonly status: "running" | "succeeded" | "unchanged" | "failed";
  readonly startedAt: Date;
  readonly finishedAt: Date | null;
  readonly groupCount: number;
  readonly bytes: number;
  readonly objectName: string | null;
  readonly receiptsWritten: number;
  readonly receiptsPending: number;
  readonly errorCode: BackupErrorCode | null;
  readonly errorDetail: string | null;
}

export interface DestinationView {
  readonly id: string;
  readonly provider: BackupProvider;
  readonly label: string;
  readonly frequency: Frequency;
  readonly keepLast: number;
  /** Whether `keepLast` is the whole rule or the floor under the tiers. */
  readonly retention: RetentionMode;
  readonly excludedGroupIds: readonly string[];
  readonly includeReceipts: boolean;
  readonly status: "setup" | "active" | "paused" | "needs_reconnect";
  readonly nextRunAt: Date;
  readonly lastRunAt: Date | null;
  readonly lastSuccessAt: Date | null;
  readonly consecutiveFailures: number;
  readonly createdAt: Date;
  /** What a screen should raise above everything else, if anything. */
  readonly attention: "reconnect" | "held" | "failing" | null;
  readonly latestRun: RunView | null;
  readonly latestSuccess: RunView | null;
}

const RUN_COLUMNS = {
  id: backupRuns.id,
  destinationId: backupRuns.destinationId,
  trigger: backupRuns.trigger,
  status: backupRuns.status,
  startedAt: backupRuns.startedAt,
  finishedAt: backupRuns.finishedAt,
  groupCount: backupRuns.groupCount,
  bytes: backupRuns.bytes,
  objectName: backupRuns.objectName,
  receiptsWritten: backupRuns.receiptsWritten,
  receiptsPending: backupRuns.receiptsPending,
  errorCode: backupRuns.errorCode,
  errorDetail: backupRuns.errorDetail,
} as const;

function toRunView(row: {
  id: string;
  trigger: "schedule" | "manual";
  status: RunView["status"];
  startedAt: Date;
  finishedAt: Date | null;
  groupCount: number;
  bytes: number;
  objectName: string | null;
  receiptsWritten: number;
  receiptsPending: number;
  errorCode: string | null;
  errorDetail: string | null;
}): RunView {
  return {
    id: row.id,
    trigger: row.trigger,
    status: row.status,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    groupCount: row.groupCount,
    bytes: row.bytes,
    objectName: row.objectName,
    receiptsWritten: row.receiptsWritten,
    receiptsPending: row.receiptsPending,
    errorCode: row.errorCode as BackupErrorCode | null,
    errorDetail: shownDetail(row.errorDetail),
  };
}

/** After this many failures in a row, a screen stops calling it a hiccup. */
const FAILING_AFTER = 3;

export async function listDestinations(
  userId: string,
  options: { db?: Database } = {},
): Promise<DestinationView[]> {
  const db = options.db ?? getDb();
  const rows = await db
    .select()
    .from(backupDestinations)
    .where(eq(backupDestinations.userId, userId))
    .orderBy(asc(backupDestinations.createdAt));
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);

  const latest = await db
    .selectDistinctOn([backupRuns.destinationId], RUN_COLUMNS)
    .from(backupRuns)
    .where(inArray(backupRuns.destinationId, ids))
    .orderBy(backupRuns.destinationId, desc(backupRuns.startedAt));
  const latestSuccess = await db
    .selectDistinctOn([backupRuns.destinationId], RUN_COLUMNS)
    .from(backupRuns)
    .where(
      and(
        inArray(backupRuns.destinationId, ids),
        inArray(backupRuns.status, ["succeeded", "unchanged"]),
      ),
    )
    .orderBy(backupRuns.destinationId, desc(backupRuns.startedAt));

  const byDestination = <T extends { destinationId: string }>(list: T[]) =>
    new Map(list.map((entry) => [entry.destinationId, entry]));
  const latestBy = byDestination(latest);
  const successBy = byDestination(latestSuccess);

  return rows.map((row) => {
    const run = latestBy.get(row.id);
    const success = successBy.get(row.id);
    return {
      id: row.id,
      provider: row.provider,
      label: row.label,
      frequency: row.frequency,
      keepLast: row.keepLast,
      retention: row.retention,
      excludedGroupIds: row.excludedGroupIds,
      includeReceipts: row.includeReceipts,
      status: row.status,
      nextRunAt: row.nextRunAt,
      lastRunAt: row.lastRunAt,
      lastSuccessAt: row.lastSuccessAt,
      consecutiveFailures: row.consecutiveFailures,
      createdAt: row.createdAt,
      attention:
        row.status === "needs_reconnect"
          ? "reconnect"
          : row.heldAt
            ? "held"
            : row.consecutiveFailures >= FAILING_AFTER
              ? "failing"
              : null,
      latestRun: run ? toRunView(run) : null,
      latestSuccess: success ? toRunView(success) : null,
    };
  });
}

async function loadOwn(
  userId: string,
  id: string,
  db: Database,
): Promise<typeof backupDestinations.$inferSelect> {
  const [row] = await db
    .select()
    .from(backupDestinations)
    .where(
      and(eq(backupDestinations.id, id), eq(backupDestinations.userId, userId)),
    )
    .limit(1);
  // The same answer for "not yours" and "not there".
  if (!row) throw new BackupInputError("notFound");
  return row;
}

/**
 * The app a destination was connected through, when it is the person's own.
 *
 * For a reconnect, which must go back through the same app the refresh token
 * was issued to. Read here, from the sealed row, and not asked of the browser:
 * the secret was never sent back to it. None for a destination that uses the
 * operator's app.
 */
export async function getDestinationApp(
  userId: string,
  id: string,
  seams: Seams = {},
): Promise<OwnOAuthApp | undefined> {
  const db = seams.db ?? getDb();
  const row = await loadOwn(userId, id, db);
  const parsed = credentialSchemas[row.provider].safeParse(
    openCredentials(row.id, row.credentials),
  );
  if (!parsed.success) return undefined;
  return (parsed.data as { app?: OwnOAuthApp }).app;
}

export interface NewDestination {
  readonly provider: BackupProvider;
  /** Validated here against the provider's schema. */
  readonly credentials: unknown;
  readonly label?: string;
  readonly frequency?: Frequency;
  readonly keepLast?: number;
  /** Tiered unless said otherwise: a new destination starts with the tiers. */
  readonly retention?: RetentionMode;
  readonly excludedGroupIds?: readonly string[];
  readonly includeReceipts?: boolean;
  /**
   * Keep it as a connection waiting for step 4 of the wizard, which `finishSetup`
   * turns into a destination. Used by the OAuth return, where the person left
   * the page and the choices they had made went with it.
   */
  readonly draft?: boolean;
}

export interface Seams {
  readonly db?: Database;
  /** Replaceable so a test can use a transport that needs no network. */
  readonly openTransport?: (
    provider: BackupProvider,
    credentials: unknown,
    options?: OpenOptions,
  ) => Promise<BackupTransport>;
  readonly now?: () => Date;
  /** Where receipts are read from; the configured storage driver unless a test says otherwise. */
  readonly storage?: StorageDriver;
  /**
   * Asked once a connection has been tested and before it is kept.
   *
   * The test waits on a server the person asking named, which can take minutes
   * over its answer. A session borrowed for a moment could otherwise keep one
   * test open, let the owner take the account back, and have its destination
   * saved afterwards. Every request passes `isStillSignedIn`; absent means
   * there is no session to ask about, as in a test or a script.
   */
  readonly stillSignedIn?: () => Promise<boolean>;
  /** Most receipt bytes one run may send. The default is `RECEIPT_BYTE_BUDGET`. */
  readonly receiptByteBudget?: number;
}

function defaultLabel(provider: BackupProvider, credentials: unknown): string {
  const name = PROVIDER_NAMES[provider];
  const detail = (() => {
    const c = credentials as Record<string, unknown>;
    if (typeof c.account === "string" && c.account) return c.account;
    if (provider === "s3" && typeof c.bucket === "string") return c.bucket;
    if (provider === "webdav" && typeof c.url === "string") {
      return new URL(c.url).host;
    }
    if (typeof c.username === "string") return c.username;
    if (typeof c.appleId === "string") return c.appleId;
    return "";
  })();
  return detail ? `${name} · ${detail}` : name;
}

/**
 * Opens a destination with details not yet saved, proves it works, and hands
 * back the details as they stand afterwards.
 *
 * Opening an account provider spends its refresh token at once, and a
 * provider that rotates it (Microsoft can) answers with a new one. What gets
 * sealed must be that new one: the one passed in may already be spent, and a
 * destination saved with it would fail its first run with nothing the person
 * did wrong.
 */
async function proveDetails(
  provider: BackupProvider,
  details: unknown,
  seams: Seams,
): Promise<unknown> {
  let current = details;
  const transport = await (seams.openTransport ?? openTransport)(
    provider,
    details,
    {
      onRefreshToken: async (refreshToken) => {
        current = { ...(current as object), refreshToken };
      },
    },
  );
  await transport.check();
  return current;
}

/** Refuses to keep what a session that has since ended asked for. */
async function assertStillSignedIn(seams: Seams): Promise<void> {
  if (seams.stillSignedIn && !(await seams.stillSignedIn())) {
    throw new BackupInputError("notFound");
  }
}

/**
 * Proves a set of details works the way a backup will use it, without saving
 * anything. Throws `BackupError` with a code the screen can word.
 *
 * Returns the details as they stand after the test, which is what to save if
 * they are saved: for an account provider the refresh token may have been
 * rotated by it.
 */
export async function testDestination(
  provider: BackupProvider,
  credentials: unknown,
  seams: Seams = {},
): Promise<unknown> {
  const parsed = credentialSchemas[provider].safeParse(credentials);
  if (!parsed.success) throw new BackupInputError("invalidDetails");
  return proveDetails(provider, parsed.data, seams);
}

export async function createDestination(
  userId: string,
  input: NewDestination,
  seams: Seams = {},
): Promise<{ readonly id: string }> {
  const db = seams.db ?? getDb();
  const now = (seams.now ?? (() => new Date()))();

  if (!(await getBackupKey(userId, { db })))
    throw new BackupInputError("noKey");

  // A connection left waiting from an earlier attempt is replaced by this one:
  // there is one wizard, and a person who starts it again is not resuming.
  await db
    .delete(backupDestinations)
    .where(
      and(
        eq(backupDestinations.userId, userId),
        eq(backupDestinations.status, "setup"),
      ),
    );

  const existing = await db
    .select({ id: backupDestinations.id })
    .from(backupDestinations)
    .where(eq(backupDestinations.userId, userId));
  if (existing.length >= MAX_DESTINATIONS_PER_USER) {
    throw new BackupInputError("tooMany");
  }

  const parsed = credentialSchemas[input.provider].safeParse(input.credentials);
  if (!parsed.success) throw new BackupInputError("invalidDetails");

  // Not saved until it has been shown to work. A destination that can never be
  // written to would otherwise sit there looking fine until the first night.
  const proven = await proveDetails(input.provider, parsed.data, seams);
  await assertStillSignedIn(seams);

  const id = randomUUID();
  await db.insert(backupDestinations).values({
    id,
    userId,
    provider: input.provider,
    label: (input.label ?? defaultLabel(input.provider, parsed.data)).slice(
      0,
      120,
    ),
    credentials: sealCredentials(id, proven),
    frequency: input.frequency ?? "daily",
    keepLast: input.keepLast ?? 10,
    retention: input.retention ?? "tiered",
    excludedGroupIds: [...(input.excludedGroupIds ?? [])],
    includeReceipts: input.includeReceipts ?? false,
    status: input.draft ? "setup" : "active",
    // The first backup is the proof it works, so it is not made to wait a day.
    nextRunAt: now,
    createdAt: now,
    updatedAt: now,
  });
  return { id };
}

export interface SetupChoices {
  readonly frequency: Frequency;
  readonly keepLast: number;
  readonly retention: RetentionMode;
  readonly excludedGroupIds: readonly string[];
  readonly includeReceipts: boolean;
}

/**
 * Step 4: turns a connection waiting in `setup` into a destination that runs.
 *
 * Refuses anything that is not waiting, so a stale tab cannot reset the choices
 * of a destination that has been running for a month. The first backup is
 * queued by the caller, which knows whether a queue is there.
 */
export async function finishSetup(
  userId: string,
  id: string,
  choices: SetupChoices,
  seams: Seams = {},
): Promise<void> {
  const db = seams.db ?? getDb();
  const now = (seams.now ?? (() => new Date()))();
  const row = await loadOwn(userId, id, db);
  if (row.status !== "setup") throw new BackupInputError("notFound");

  await db
    .update(backupDestinations)
    .set({
      frequency: choices.frequency,
      keepLast: choices.keepLast,
      retention: choices.retention,
      excludedGroupIds: [...choices.excludedGroupIds],
      includeReceipts: choices.includeReceipts,
      status: "active",
      nextRunAt: now,
      updatedAt: now,
    })
    .where(
      and(eq(backupDestinations.id, id), eq(backupDestinations.userId, userId)),
    );
}

export interface DestinationPatch {
  readonly frequency?: Frequency;
  readonly keepLast?: number;
  /**
   * Tiers on deletes nothing, so the screen saves it in silence. Tiers off
   * deletes, at the next backup written, every file beyond the newest
   * `keepLast`, so the screen asks first (`countRetentionPreview`). Here
   * both are one write: the question belongs to the screen.
   */
  readonly retention?: RetentionMode;
  readonly excludedGroupIds?: readonly string[];
  readonly includeReceipts?: boolean;
  readonly paused?: boolean;
  readonly label?: string;
}

export async function updateDestination(
  userId: string,
  id: string,
  patch: DestinationPatch,
  seams: Seams = {},
): Promise<void> {
  const db = seams.db ?? getDb();
  const now = (seams.now ?? (() => new Date()))();
  const row = await loadOwn(userId, id, db);

  const set: Partial<typeof backupDestinations.$inferInsert> = {
    updatedAt: now,
  };
  if (patch.keepLast !== undefined) set.keepLast = patch.keepLast;
  if (patch.retention !== undefined) set.retention = patch.retention;
  if (patch.excludedGroupIds !== undefined) {
    set.excludedGroupIds = [...patch.excludedGroupIds];
  }
  if (patch.includeReceipts !== undefined) {
    set.includeReceipts = patch.includeReceipts;
    // Switching receipts on starts them tonight, or sooner: waiting a day to
    // learn the first of thousands has begun to upload is a poor answer to a
    // switch that has just been flipped.
    if (
      patch.includeReceipts &&
      !row.includeReceipts &&
      row.status === "active"
    ) {
      set.nextRunAt = now;
    }
  }
  if (patch.label !== undefined) set.label = patch.label.slice(0, 120);

  if (patch.frequency !== undefined && patch.frequency !== row.frequency) {
    set.frequency = patch.frequency;
    // Counted from the last good backup, so choosing "weekly" does not wait a
    // whole new week and choosing "daily" does not wait out the old one.
    const base = row.lastSuccessAt ?? now;
    set.nextRunAt = new Date(
      Math.max(now.getTime(), nextRunAfter(base, patch.frequency).getTime()),
    );
  }

  if (patch.paused !== undefined) {
    if (patch.paused) {
      if (row.status === "active") set.status = "paused";
    } else if (row.status === "paused") {
      set.status = "active";
      set.nextRunAt = now;
      // The owner saying it is theirs, if it was waiting for that.
      set.heldAt = null;
    }
  }

  await db
    .update(backupDestinations)
    .set(set)
    .where(
      and(eq(backupDestinations.id, id), eq(backupDestinations.userId, userId)),
    );
}

/** After the person reconnects: new credentials, and the schedule resumes. */
export async function replaceCredentials(
  userId: string,
  id: string,
  credentials: unknown,
  seams: Seams = {},
): Promise<void> {
  const db = seams.db ?? getDb();
  const now = (seams.now ?? (() => new Date()))();
  const row = await loadOwn(userId, id, db);

  const parsed = credentialSchemas[row.provider].safeParse(credentials);
  if (!parsed.success) throw new BackupInputError("invalidDetails");
  const proven = await proveDetails(row.provider, parsed.data, seams);
  await assertStillSignedIn(seams);

  await db
    .update(backupDestinations)
    .set({
      credentials: sealCredentials(id, proven),
      status: "active",
      heldAt: null,
      consecutiveFailures: 0,
      nextRunAt: now,
      updatedAt: now,
    })
    .where(eq(backupDestinations.id, id));
}

/**
 * Forgets a destination. Files already written to it are the person's and stay
 * where they are: Balancia deletes only what its own retention rule names, and
 * only while the destination exists.
 */
export async function deleteDestination(
  userId: string,
  id: string,
  seams: Seams = {},
): Promise<void> {
  const db = seams.db ?? getDb();
  await loadOwn(userId, id, db);
  await db
    .delete(backupDestinations)
    .where(
      and(eq(backupDestinations.id, id), eq(backupDestinations.userId, userId)),
    );
}

export async function listRuns(
  userId: string,
  destinationId: string,
  options: { db?: Database; limit?: number } = {},
): Promise<RunView[]> {
  const db = options.db ?? getDb();
  await loadOwn(userId, destinationId, db);
  const rows = await db
    .select(RUN_COLUMNS)
    .from(backupRuns)
    .where(eq(backupRuns.destinationId, destinationId))
    .orderBy(desc(backupRuns.startedAt))
    .limit(options.limit ?? 10);
  return rows.map(toRunView);
}

/**
 * Opens the transport of a destination: unseals its credentials, and keeps any
 * refresh token the provider rotates along the way.
 */
async function transportFor(
  db: Database,
  dest: typeof backupDestinations.$inferSelect,
  seams: Seams,
): Promise<BackupTransport> {
  const credentials = openCredentials(dest.id, dest.credentials);
  // What this transport last wrote, or found. A rotation lands only over that:
  // a run takes long enough for its owner to reconnect meanwhile, and the
  // details they just gave are newer than a token this run refreshed.
  let sealed = dest.credentials;
  return (seams.openTransport ?? openTransport)(dest.provider, credentials, {
    onRefreshToken: async (refreshToken) => {
      // Providers that rotate the token expect the new one next time.
      const next = sealCredentials(dest.id, {
        ...(credentials as object),
        refreshToken,
      });
      const [kept] = await db
        .update(backupDestinations)
        .set({ credentials: next })
        .where(
          and(
            eq(backupDestinations.id, dest.id),
            eq(backupDestinations.credentials, sealed),
          ),
        )
        .returning({ id: backupDestinations.id });
      if (kept) sealed = next;
    },
  });
}

export interface BackupFile {
  readonly name: string;
  readonly takenAt: Date;
}

/** The backups at one of this person's destinations, newest first. */
export async function listBackupFiles(
  userId: string,
  destinationId: string,
  seams: Seams = {},
): Promise<BackupFile[]> {
  const db = seams.db ?? getDb();
  const dest = await loadOwn(userId, destinationId, db);
  const transport = await transportFor(db, dest, seams);
  const tag = destinationTag(dest.id);
  const files: BackupFile[] = [];
  for (const name of await transport.list()) {
    // Only files this feature wrote, and not another destination's that shares
    // the folder. Whatever else is there is not for a download button to hand
    // out. `isListedBy` says why an untagged one still is.
    const takenAt = parseBundleName(name);
    if (takenAt && isListedBy(name, tag)) files.push({ name, takenAt });
  }
  return files.sort((a, b) => b.takenAt.getTime() - a.takenAt.getTime());
}

/**
 * One backup, still encrypted, for the restore screen to decrypt in the browser.
 * The server reads ciphertext and passes ciphertext on, as it arrives, without
 * holding the file. Only ciphertext: what does not open as an age file is
 * refused here, before there is a stream to answer with.
 */
export async function readBackupFile(
  userId: string,
  destinationId: string,
  name: string,
  seams: Seams & { readonly signal?: AbortSignal } = {},
): Promise<ReadableStream<Uint8Array>> {
  if (parseBundleName(name) === null) throw new BackupInputError("notFound");
  const db = seams.db ?? getDb();
  const dest = await loadOwn(userId, destinationId, db);
  if (!isListedBy(name, destinationTag(dest.id))) {
    throw new BackupInputError("notFound");
  }
  const transport = await transportFor(db, dest, seams);
  return onlyAgeFiles(await transport.read(name, undefined, seams.signal));
}

/**
 * How many of a destination's backups the count rule would delete if it kept
 * the newest `keepLast`, as the folder stands: what the screen names before
 * tiers are switched off. The number is the one being chosen, which need not
 * be the one stored: the floor under the tiers is not on screen while they
 * are on.
 *
 * Read from the destination's own listing and chosen by the very function a
 * run uses, with the run's proof of which legacy files are its own, so the
 * number is the one the next run would act on — less the backup that run
 * writes, which pushes one more out of the newest `keepLast` exactly as it
 * would under the count today. Throws as a listing does when the cloud cannot
 * be reached; the screen then says what goes without a number.
 */
export async function countRetentionPreview(
  userId: string,
  destinationId: string,
  keepLast: number,
  seams: Seams = {},
): Promise<{ readonly count: number }> {
  const db = seams.db ?? getDb();
  const now = (seams.now ?? (() => new Date()))();
  const dest = await loadOwn(userId, destinationId, db);
  const transport = await transportFor(db, dest, seams);
  const names = await transport.list();
  const owner = {
    tag: destinationTag(dest.id),
    legacyOwned: await legacyNamesWrittenBy(db, dest.id, names),
  };
  return {
    count: selectPrunable(names, keepLast, owner, "count", now).length,
  };
}

// ── Running a backup ─────────────────────────────────────────────────────────

/**
 * Opens a run, unless one is already going. Null means "already going".
 *
 * Two things can ask at once — the scheduler, and a person pressing the
 * button — and writing the same files twice at once helps nobody. The advisory
 * lock makes "is one running? then start one" a single step.
 */
async function startRun(
  db: Database,
  destinationId: string,
  trigger: "schedule" | "manual",
  now: Date,
): Promise<string | null> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${destinationId}, 0))`,
    );
    const [running] = await tx
      .select({ id: backupRuns.id })
      .from(backupRuns)
      .where(
        and(
          eq(backupRuns.destinationId, destinationId),
          eq(backupRuns.status, "running"),
          gt(backupRuns.startedAt, new Date(now.getTime() - STALE_RUN_MS)),
        ),
      )
      .limit(1);
    if (running) return null;
    const [row] = await tx
      .insert(backupRuns)
      .values({ destinationId, trigger, startedAt: now })
      .returning({ id: backupRuns.id });
    return row?.id ?? null;
  });
}

export type RequestResult =
  | { readonly status: "queued"; readonly runId: string }
  | { readonly status: "already-running" };

/** "Back up now": opens the run so the screen can show it, then queues the work. */
export async function requestRun(
  userId: string,
  destinationId: string,
  seams: Seams = {},
): Promise<RequestResult> {
  const db = seams.db ?? getDb();
  const now = (seams.now ?? (() => new Date()))();
  const row = await loadOwn(userId, destinationId, db);
  if (row.heldAt) throw new BackupInputError("held");

  const runId = await startRun(db, destinationId, "manual", now);
  if (!runId) return { status: "already-running" };

  const payload: BackupRunPayload = { destinationId, runId, trigger: "manual" };
  const queued = await publish(QUEUES.backupRun, payload, {
    retryLimit: 0,
    expireInSeconds: 2 * 60 * 60,
  }).catch(() => null);
  if (queued === null) {
    // No queue to hand it to (a demo instance, or the database blinked). The
    // run row must not be left claiming it is under way.
    await finishRun(db, runId, {
      status: "failed",
      errorCode: "unknown",
      errorDetail: "The job queue could not be reached.",
      finishedAt: now,
    });
    throw new BackupError("unknown", "The job queue could not be reached.");
  }
  return { status: "queued", runId };
}

/**
 * Writes how a run ended, if it is still open. True when this call closed it.
 *
 * Only an open run: one that was already closed — reaped as stale, or closed
 * when its server stopped — keeps the account it was given. Overwriting that
 * with a later "succeeded" is how a run came to say two things at once, while
 * the sweep had already queued its replacement.
 */
async function finishRun(
  db: Database,
  runId: string,
  result: {
    status: RunView["status"];
    finishedAt: Date;
    groupCount?: number;
    bytes?: number;
    objectName?: string;
    receiptsWritten?: number;
    receiptsPending?: number;
    errorCode?: BackupErrorCode;
    errorDetail?: string;
  },
): Promise<boolean> {
  const closed = await db
    .update(backupRuns)
    .set({
      status: result.status,
      finishedAt: result.finishedAt,
      groupCount: result.groupCount ?? 0,
      bytes: result.bytes ?? 0,
      objectName: result.objectName ?? null,
      receiptsWritten: result.receiptsWritten ?? 0,
      receiptsPending: result.receiptsPending ?? 0,
      errorCode: result.errorCode ?? null,
      errorDetail: result.errorDetail ?? null,
    })
    .where(and(eq(backupRuns.id, runId), eq(backupRuns.status, "running")))
    .returning({ id: backupRuns.id });
  return closed.length > 0;
}

/**
 * Takes a queued run for the worker that is about to do it, or says it is no
 * longer there to take.
 *
 * A run is opened when it is queued, so a screen can show it at once, but the
 * worker serves the queue one job at a time and may reach it much later. Its
 * start is moved to now, so the reaper's clock counts the work and not the
 * wait. And a run that is no longer open — reaped while it waited, its
 * destination removed — is not done at all: the sweep that reaped it has
 * already queued another.
 */
async function claimRun(
  db: Database,
  runId: string,
  at: Date,
): Promise<boolean> {
  const claimed = await db
    .update(backupRuns)
    .set({ startedAt: at })
    .where(and(eq(backupRuns.id, runId), eq(backupRuns.status, "running")))
    .returning({ id: backupRuns.id });
  return claimed.length > 0;
}

/**
 * Closes the runs this process was in the middle of, as `interrupted`.
 *
 * Called once the queue has stopped (`onQueueStopped`), when pg-boss has
 * already given up on every job still in hand: whatever is left here will not
 * be finished by this process. Without it, a restart during a backup left the
 * run "running", and "Back up now" refused, for two hours. The destination is
 * not touched: a restart is not its fault, and a scheduled run that was due
 * is still due, so the next sweep queues it again.
 */
export async function closeRunsInHand(
  now = new Date(),
  options: { db?: Database } = {},
): Promise<number> {
  const ids = [...runsInHand];
  if (ids.length === 0) return 0;
  const db = options.db ?? getDb();
  const closed = await db
    .update(backupRuns)
    .set({ ...INTERRUPTED, finishedAt: now })
    .where(and(inArray(backupRuns.id, ids), eq(backupRuns.status, "running")))
    .returning({ id: backupRuns.id });
  return closed.length;
}

export interface RunOptions extends Seams {
  readonly trigger: "schedule" | "manual";
  /** The run the requester already opened. Without one, this opens its own. */
  readonly runId?: string;
}

export interface RunOutcome {
  readonly runId: string;
  readonly status: "succeeded" | "unchanged" | "failed";
  readonly errorCode?: BackupErrorCode;
  /** Old backups deleted by the retention rule. */
  readonly deleted: readonly string[];
}

/**
 * Writes one encrypted backup to one destination.
 *
 * Returns null when there was nothing to do (the destination is gone, has been
 * switched off or is held, its account is disabled, or another run is already
 * going).
 */
export async function runBackup(
  destinationId: string,
  options: RunOptions,
): Promise<RunOutcome | null> {
  const db = options.db ?? getDb();
  const clock = options.now ?? (() => new Date());
  const startedAt = clock();

  // A queued run is taken before anything else is read. One that is no longer
  // open was given up on while it waited, and its replacement may already be
  // queued: doing it now would be two runs, and this one's "succeeded" landing
  // over the account of its failure.
  if (options.runId && !(await claimRun(db, options.runId, startedAt))) {
    logger.info(
      { module: "backup", destinationId, runId: options.runId },
      "Backup skipped: its run was closed before a worker reached it",
    );
    return null;
  }

  const [found] = await db
    .select({ dest: backupDestinations })
    .from(backupDestinations)
    .innerJoin(users, eq(users.id, backupDestinations.userId))
    .where(
      and(eq(backupDestinations.id, destinationId), isNull(users.disabledAt)),
    )
    .limit(1);
  const dest = found?.dest;

  // Held is asked here as well as where a run is requested, for the run that
  // was already in the queue when the account was taken back.
  if (
    !dest ||
    dest.heldAt ||
    (options.trigger === "schedule" && dest.status !== "active")
  ) {
    // A run the requester opened for something that has since gone away.
    if (options.runId) {
      await finishRun(db, options.runId, {
        status: "failed",
        errorCode: "unknown",
        errorDetail: "The destination was removed or switched off.",
        finishedAt: startedAt,
      });
    }
    return null;
  }

  const runId =
    options.runId ?? (await startRun(db, dest.id, options.trigger, startedAt));
  if (!runId) return null;

  runsInHand.add(runId);
  try {
    return await writeBackup(db, dest, runId, startedAt, options);
  } finally {
    runsInHand.delete(runId);
  }
}

/**
 * The run itself, once it is this process's to do: everything from reading
 * the key to recording how it went.
 *
 * Each outcome is written to the run first, and to the destination only if
 * that closed the run. A run already closed by somebody else — the reaper, or
 * this process stopping — has had its account given, and the destination is
 * left to the run that replaced it.
 */
async function writeBackup(
  db: Database,
  dest: DestinationRow,
  runId: string,
  startedAt: Date,
  options: RunOptions,
): Promise<RunOutcome> {
  const clock = options.now ?? (() => new Date());
  const log = logger.child({
    module: "backup",
    destinationId: dest.id,
    runId,
    provider: dest.provider,
  });

  try {
    const key = await getBackupKey(dest.userId, { db });
    if (!key) {
      throw new BackupError(
        "no_key",
        "There is no recovery key to encrypt to.",
      );
    }
    // Worked out from the recipient itself rather than read beside it, so the
    // names receipts are given and the key they are encrypted to cannot differ.
    const fingerprint = await keyFingerprint(key.recipient);

    const transport = await transportFor(db, dest, options);

    // Receipts first, so that the data backup lists exactly the ones that made
    // it. A run cut short by its budget lists what is there and no more, and
    // the next one carries on.
    let sync: ReceiptSync | undefined;
    if (dest.includeReceipts) {
      sync = await syncReceipts({
        receipts: await listReceipts(dest.userId, {
          excluding: dest.excludedGroupIds,
          db,
        }),
        recipient: key.recipient,
        fingerprint,
        transport,
        storage: options.storage ?? getStorage(),
        byteBudget: options.receiptByteBudget,
      });
    }

    const built = await buildBundle(dest.userId, {
      excluding: dest.excludedGroupIds,
      db,
      now: startedAt,
      receipts: sync?.manifest,
      keyFingerprint: fingerprint,
    });
    const receiptsWritten = sync?.written ?? 0;
    const receiptsPending = sync?.pending ?? 0;

    if (
      shouldSkipUnchanged({
        trigger: options.trigger,
        contentHash: built.contentHash,
        lastContentHash: dest.lastContentHash,
        lastSuccessAt: dest.lastSuccessAt,
        now: startedAt,
      })
    ) {
      const finishedAt = clock();
      const closed = await finishRun(db, runId, {
        status: "unchanged",
        finishedAt,
        groupCount: built.bundle.groups.length,
        receiptsWritten,
        receiptsPending,
      });
      if (closed) {
        await markSuccess(
          db,
          dest.id,
          { startedAt, finishedAt },
          built.contentHash,
          {
            keepSuccessAt: true,
            receiptsPending,
          },
        );
      }
      log.info("Backup skipped: nothing changed");
      return { runId, status: "unchanged", deleted: [] };
    }

    const encrypted = await encryptTo(
      key.recipient,
      serialiseBundle(built.bundle),
    );
    const tag = destinationTag(dest.id);
    const name = bundleName(startedAt, tag);

    await transport.ensureDirectory();
    await transport.put(name, encrypted);

    // Retention comes after the write, never before: a failure to prune must
    // not cost the new copy, and a failure to write must not cost an old one.
    const deleted: string[] = [];
    try {
      const names = await transport.list();
      const owner = {
        tag,
        legacyOwned: await legacyNamesWrittenBy(db, dest.id, names),
      };
      for (const stale of selectPrunable(
        names,
        dest.keepLast,
        owner,
        dest.retention,
        startedAt,
      )) {
        await transport.remove(stale);
        deleted.push(stale);
      }
    } catch (error) {
      log.warn(
        { err: error instanceof Error ? error.message : "unknown" },
        "Backup written, but old backups could not be pruned",
      );
    }

    const finishedAt = clock();
    const closed = await finishRun(db, runId, {
      status: "succeeded",
      finishedAt,
      groupCount: built.bundle.groups.length,
      bytes: encrypted.byteLength,
      objectName: name,
      receiptsWritten,
      receiptsPending,
    });
    if (closed) {
      await markSuccess(
        db,
        dest.id,
        { startedAt, finishedAt },
        built.contentHash,
        { receiptsPending },
      );
    }
    log.info(
      {
        groups: built.bundle.groups.length,
        bytes: encrypted.byteLength,
        deleted: deleted.length,
        receiptsWritten,
        receiptsPending,
      },
      "Backup written",
    );
    return { runId, status: "succeeded", deleted };
  } catch (error) {
    const failure =
      error instanceof BackupError
        ? error
        : new BackupError(
            "unknown",
            scrub(error instanceof Error ? error.message : String(error)),
          );
    if (!(error instanceof BackupError)) {
      log.error({ err: error }, "Backup failed unexpectedly");
    } else {
      log.warn({ code: failure.code }, "Backup failed");
    }

    const finishedAt = clock();
    try {
      const closed = await finishRun(db, runId, {
        status: "failed",
        finishedAt,
        errorCode: failure.code,
        errorDetail: failure.detail,
      });
      if (closed) {
        await markFailure(db, dest.id, { startedAt, finishedAt }, failure.code);
      }
    } catch (recording) {
      // Not even the failure could be written — the database went with the
      // cloud. Still not the queue's to retry: the run stays open, and the
      // reaper closes it.
      log.error({ err: recording }, "Backup failure could not be recorded");
    }
    return { runId, status: "failed", errorCode: failure.code, deleted: [] };
  }
}

/**
 * Of the untagged backups in a folder, the ones this destination can prove it
 * wrote: its own run history names them, and no other destination's does.
 *
 * A name from before backups carried a destination's tag says nothing about
 * whose it is. The run history is the one record of which file each run
 * wrote, so it decides. A file older than the history kept (`pruneRuns`),
 * written by a destination that has since been removed, or by another
 * installation, is not provably this one's and is left where it is.
 */
async function legacyNamesWrittenBy(
  db: Database,
  destinationId: string,
  names: readonly string[],
): Promise<Set<string>> {
  const legacy = names.filter((name) => parseBundle(name)?.tag === null);
  if (legacy.length === 0) return new Set();
  const rows = await db
    .select({
      destinationId: backupRuns.destinationId,
      objectName: backupRuns.objectName,
    })
    .from(backupRuns)
    .where(inArray(backupRuns.objectName, legacy));
  const mine = new Set<string>();
  const theirs = new Set<string>();
  for (const row of rows) {
    if (row.objectName === null) continue;
    (row.destinationId === destinationId ? mine : theirs).add(row.objectName);
  }
  for (const name of theirs) mine.delete(name);
  return mine;
}

type DestinationRow = typeof backupDestinations.$inferSelect;

/**
 * Writes the end of a run onto its destination, judged against the row as it
 * is *now* and not as the run found it.
 *
 * A run can take fifteen minutes, and the person can use the screen while it
 * goes: pause it, resume it, choose weekly, switch receipts on, reconnect.
 * Writing back the row the run read at its start would quietly undo each of
 * those — a pause made during a run came undone at its end, and a resume made
 * during a manual run on a paused destination paused it again. So the row is
 * read again under a lock, and the run writes only what it owns: when it ran,
 * how it went, what it held, and when the next one is due — counted from the
 * schedule the person has now. The one status it changes is the one its
 * outcome is evidence for.
 */
async function settleDestination(
  db: Database,
  destinationId: string,
  decide: (
    current: DestinationRow,
  ) => Partial<typeof backupDestinations.$inferInsert>,
): Promise<void> {
  await db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(backupDestinations)
      .where(eq(backupDestinations.id, destinationId))
      .limit(1)
      .for("update");
    // Deleted while the run went on. There is nothing left to write to.
    if (!current) return;
    await tx
      .update(backupDestinations)
      .set(decide(current))
      .where(eq(backupDestinations.id, destinationId));
  });
}

async function markSuccess(
  db: Database,
  destinationId: string,
  run: { startedAt: Date; finishedAt: Date },
  contentHash: string,
  options: { keepSuccessAt?: boolean; receiptsPending?: number } = {},
): Promise<void> {
  const at = run.finishedAt;
  await settleDestination(db, destinationId, (current) => ({
    lastRunAt: at,
    // A skipped night checked, but it did not write: the last *copy* is still
    // the old one, and the weekly rewrite is counted from it.
    ...(options.keepSuccessAt ? {} : { lastSuccessAt: at }),
    lastContentHash: contentHash,
    consecutiveFailures: 0,
    nextRunAt: nextRunOnFinish({
      ...run,
      current: current.nextRunAt,
      // Receipts still waiting means the run stopped at its budget, not that
      // it is finished: come back within the hour rather than tomorrow, or a
      // big first backup takes a week to land.
      planned:
        (options.receiptsPending ?? 0) > 0
          ? new Date(at.getTime() + RECEIPT_CONTINUE_MS)
          : nextRunAfter(at, current.frequency),
    }),
    // A run that worked is proof the connection works again. Nothing else: a
    // pause stays a pause, whoever pressed what while this ran.
    ...(current.status === "needs_reconnect" && !current.heldAt
      ? { status: "active" as const }
      : {}),
    updatedAt: at,
  }));
}

async function markFailure(
  db: Database,
  destinationId: string,
  run: { startedAt: Date; finishedAt: Date },
  code: BackupErrorCode,
): Promise<void> {
  const at = run.finishedAt;
  await settleDestination(db, destinationId, (current) => {
    const failures = current.consecutiveFailures + 1;
    return {
      lastRunAt: at,
      consecutiveFailures: failures,
      nextRunAt: nextRunOnFinish({
        ...run,
        current: current.nextRunAt,
        planned: new Date(at.getTime() + retryDelayMs(failures)),
      }),
      // Retrying a revoked token only annoys the provider. The destination
      // waits for the person. Only an active one: a paused destination stays
      // paused, and says what is wrong when it is resumed.
      ...((code === "reconnect" || code === "app") &&
      current.status === "active"
        ? { status: "needs_reconnect" as const }
        : {}),
      updatedAt: at,
    };
  });
}

// ── The scheduler's half ─────────────────────────────────────────────────────

/**
 * Runs left "running" by a process that died outright — killed, out of
 * memory — are closed as interrupted. A process that is stopped closes its own
 * at once (`closeRunsInHand`); this is for the one that could not.
 *
 * It also closes a run that waited in the queue this long without a worker
 * reaching it, which is a backlog or a lost job. The sweep that does this
 * queues a fresh run straight after, and the old job, if it is ever reached,
 * finds its run closed and does nothing (`claimRun`).
 */
export async function reapStaleRuns(
  now: Date,
  options: { db?: Database } = {},
): Promise<number> {
  const db = options.db ?? getDb();
  const closed = await db
    .update(backupRuns)
    .set({ ...INTERRUPTED, finishedAt: now })
    .where(
      and(
        eq(backupRuns.status, "running"),
        lte(backupRuns.startedAt, new Date(now.getTime() - STALE_RUN_MS)),
      ),
    )
    .returning({ id: backupRuns.id });
  return closed.length;
}

/** A connection that waited a day for step 4 and never got it is let go. */
export async function reapStaleSetups(
  now: Date,
  options: { db?: Database } = {},
): Promise<number> {
  const db = options.db ?? getDb();
  const removed = await db
    .delete(backupDestinations)
    .where(
      and(
        eq(backupDestinations.status, "setup"),
        lte(
          backupDestinations.createdAt,
          new Date(now.getTime() - SETUP_GRACE_MS),
        ),
      ),
    )
    .returning({ id: backupDestinations.id });
  return removed.length;
}

/** Queues one run for every destination whose time has come. */
export async function sweepDueBackups(
  options: { db?: Database; now?: Date } = {},
): Promise<{ queued: number }> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  await reapStaleRuns(now, { db });
  await reapStaleSetups(now, { db });

  const due = await db
    .select({ id: backupDestinations.id })
    .from(backupDestinations)
    .innerJoin(users, eq(users.id, backupDestinations.userId))
    .where(
      and(
        eq(backupDestinations.status, "active"),
        isNull(backupDestinations.heldAt),
        lte(backupDestinations.nextRunAt, now),
        isNull(users.disabledAt),
      ),
    )
    .orderBy(asc(backupDestinations.nextRunAt))
    .limit(100);

  let queued = 0;
  for (const { id } of due) {
    const runId = await startRun(db, id, "schedule", now);
    if (!runId) continue;
    const payload: BackupRunPayload = {
      destinationId: id,
      runId,
      trigger: "schedule",
    };
    const sent = await publish(QUEUES.backupRun, payload, {
      retryLimit: 0,
      expireInSeconds: 2 * 60 * 60,
    }).catch(() => null);
    if (sent === null) {
      await finishRun(db, runId, {
        status: "failed",
        errorCode: "unknown",
        errorDetail: "The job queue could not be reached.",
        finishedAt: now,
      });
      continue;
    }
    queued += 1;
  }
  return { queued };
}

/** Keeps the thirty newest runs of each destination, and anything newer than `before`. */
export async function pruneRuns(
  before: Date,
  options: { db?: Database; keep?: number } = {},
): Promise<number> {
  const db = options.db ?? getDb();
  const keep = options.keep ?? 30;
  const removed = await db.execute(sql`
    DELETE FROM ${backupRuns}
    WHERE ${backupRuns.startedAt} < ${before}
      AND ${backupRuns.id} NOT IN (
        SELECT id FROM (
          SELECT id, row_number() OVER (
            PARTITION BY destination_id ORDER BY started_at DESC
          ) AS position
          FROM ${backupRuns}
        ) ranked
        WHERE position <= ${keep}
      )
  `);
  return removed.rowCount ?? 0;
}
