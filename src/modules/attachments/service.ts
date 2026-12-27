import "server-only";
import { z } from "zod";
import { randomBytes } from "node:crypto";
import { and, eq, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { fileTypeFromBuffer } from "file-type";
import { getDb, type Database } from "@/lib/db/client";
import { attachments, expenses, groups } from "@/lib/db/schema";
import { getEnv } from "@/lib/env";
import { getStorage, type StoredObject } from "@/lib/storage";
import {
  EditConflictError,
  entryVersion,
} from "@/modules/expenses/edit-conflict";
import { logger } from "@/lib/logger";
import { telemetry } from "@/lib/telemetry";
import { activityActorFrom, recordActivity } from "@/modules/activity/service";
import {
  AuthorizationError,
  requirePermission,
  type GroupAccess,
} from "@/lib/security/authorization";

/**
 * Receipt attachments.
 *
 * Upload rules, all enforced here rather than in the route handler:
 *
 *  - Size is capped by UPLOAD_MAX_BYTES, and what one group keeps in total by
 *    GROUP_STORAGE_MAX_BYTES and GROUP_STORAGE_MAX_FILES.
 *  - The MIME type comes from sniffing the file's magic bytes, not from the
 *    client's Content-Type and not from the extension. A .jpg that is really
 *    an HTML file is rejected.
 *  - Only raster images and PDF are accepted. SVG is refused on purpose: it is
 *    an XML document that can carry script, and no one needs a vector receipt.
 *  - The stored object key is random and server-generated, so nothing
 *    user-controlled reaches the filesystem or bucket path.
 *  - Every download re-checks group authorization.
 *  - A receipt's object leaves storage with its row, whichever way the row
 *    goes: deleted on its own, swept, or cascaded away with its group.
 */

/** Content types Balancia will store. */
const ALLOWED_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/heic",
  "image/heif",
  "application/pdf",
]);

/**
 * How much one group may keep in storage: 2 GiB, in at most 5,000 files.
 *
 * Not a quota anybody is meant to meet. A receipt photographed on a phone is a
 * megabyte or two once the browser has re-encoded it, so the bytes are a
 * thousand-odd receipts — years of a busy household — and the count bounds
 * the other shape of the same problem, a flood of tiny files. What they stop
 * is the volume filling up through one group: guests may upload, a guest link
 * is a bearer token that can be forwarded, and the per-address rate limit on
 * its own still lets a patient stranger write tens of gigabytes a day.
 *
 * Constants rather than settings, deliberately. A deployment that genuinely
 * needs more is rare enough to change a number here, and a knob would be one
 * more thing every operator has to read about before leaving it alone.
 */
export const GROUP_STORAGE_MAX_BYTES = 2 * 1024 * 1024 * 1024;
export const GROUP_STORAGE_MAX_FILES = 5_000;

export class UploadRejectedError extends Error {
  /** Translated by the Server Action funnel; see `lib/actions.ts`. */
  readonly params: Readonly<Record<string, string | number>>;

  constructor(
    message: string,
    readonly code:
      | "fileEmpty"
      | "fileTooLarge"
      | "fileType"
      | "groupStorageFull" = "fileEmpty",
    params: Readonly<Record<string, string | number>> = {},
  ) {
    super(message);
    this.name = "UploadRejectedError";
    this.params = params;
  }
}

/**
 * The refusal for a file over `maxBytes`, wherever the size was learned — here
 * from the bytes, or in the route from a body that ran past the limit before
 * it was even parsed.
 */
export function fileTooLarge(maxBytes: number): UploadRejectedError {
  const limitMb = Math.floor(maxBytes / (1024 * 1024));
  return new UploadRejectedError(
    `That file is larger than the ${limitMb} MB upload limit.`,
    "fileTooLarge",
    { limit: limitMb },
  );
}

export interface UploadedAttachment {
  readonly id: string;
  readonly fileName: string;
  readonly contentType: string;
  readonly byteSize: bigint;
}

function generateStorageKey(groupId: string): string {
  // Group prefix keeps buckets browsable for an operator; the random component
  // is what actually makes the key unguessable.
  const random = randomBytes(24).toString("hex");
  return `receipts/${groupId}/${random}`;
}

/**
 * A stored receipt, copied to a new object for another group.
 *
 * Storage keys are unique (`attachments_storage_key_unique`), and a receipt's
 * object goes when its row goes, so two groups can never share one file: the
 * second group's delete would take the first group's receipt with it. A copy
 * of a group therefore gets copies of the files, under keys of its own,
 * generated here like every other key.
 *
 * Authorisation is the caller's. This reads whatever key it is given, so it
 * is only ever handed a key read from a row the caller has already checked
 * belongs to a group the person may see (`restoreGroupAsCopy`).
 */
export async function copyStoredReceipt(
  sourceKey: string,
  groupId: string,
  contentType: string,
): Promise<StoredObject> {
  const storage = getStorage();
  const bytes = await storage.get(sourceKey);
  return storage.put(generateStorageKey(groupId), bytes, contentType);
}

/**
 * Cleans a client-supplied name for display and Content-Disposition.
 *
 * The name is never used as a path — the storage key is generated — but it is
 * echoed back in a download header, so directory components, control
 * characters and quotes all have to go.
 */
function sanitizeFileName(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? "receipt";
  const cleaned = base.replace(/[\u0000-\u001f\u007f"\\]/g, "").trim();
  return cleaned.slice(0, 200) || "receipt";
}

export async function uploadAttachment(
  access: GroupAccess,
  file: { name: string; bytes: Buffer },
  options: { db?: Database } = {},
): Promise<UploadedAttachment> {
  requirePermission(access, "uploadReceipt");
  const env = getEnv();
  const db = options.db ?? getDb();

  if (file.bytes.byteLength === 0) {
    throw new UploadRejectedError("That file is empty.", "fileEmpty");
  }
  if (file.bytes.byteLength > env.UPLOAD_MAX_BYTES) {
    throw fileTooLarge(env.UPLOAD_MAX_BYTES);
  }

  const detected = await fileTypeFromBuffer(file.bytes);
  if (!detected || !ALLOWED_MIME_TYPES.has(detected.mime)) {
    throw new UploadRejectedError(
      "Receipts must be a JPEG, PNG, WebP, GIF, HEIC image or a PDF.",
      "fileType",
    );
  }

  const storage = getStorage();
  const key = generateStorageKey(access.groupId);
  const stored = await storage.put(key, file.bytes, detected.mime);

  try {
    const record = await db.transaction(async (tx) => {
      // One upload at a time per group, so two arriving together cannot both
      // read the total from before the other and both squeeze under the
      // ceiling. `no key update` rather than `update`, which would also hold
      // up every expense being written into the group: the foreign key check
      // on an insert takes a key-share lock, and this does not conflict with
      // it.
      await tx
        .select({ id: groups.id })
        .from(groups)
        .where(eq(groups.id, access.groupId))
        .for("no key update");

      // Unlinked uploads count: until the sweeper takes them they occupy the
      // volume like any other, and they are the cheapest way to fill it.
      const [held] = await tx
        .select({
          bytes: sql<string>`coalesce(sum(${attachments.byteSize}), 0)`,
          files: sql<number>`count(*)::int`,
        })
        .from(attachments)
        .where(
          and(
            eq(attachments.groupId, access.groupId),
            isNull(attachments.deletedAt),
          ),
        );
      if (
        BigInt(held?.bytes ?? 0) + BigInt(stored.byteSize) >
          BigInt(GROUP_STORAGE_MAX_BYTES) ||
        (held?.files ?? 0) + 1 > GROUP_STORAGE_MAX_FILES
      ) {
        throw new UploadRejectedError(
          "This group has run out of room for receipts, so this one was not kept.",
          "groupStorageFull",
        );
      }

      const [inserted] = await tx
        .insert(attachments)
        .values({
          groupId: access.groupId,
          storageKey: stored.key,
          fileName: sanitizeFileName(file.name),
          contentType: detected.mime,
          byteSize: BigInt(stored.byteSize),
          checksum: stored.checksum,
          uploadedByParticipantId: access.participantId,
        })
        .returning({
          id: attachments.id,
          fileName: attachments.fileName,
          contentType: attachments.contentType,
          byteSize: attachments.byteSize,
        });
      return inserted;
    });

    // Whether a receipt was a picture or a document, and nothing else. Not the
    // file name — which is often a merchant and a date — not the size, not the
    // checksum, and obviously not the file.
    await telemetry.receiptAttached({
      kind: detected.mime === "application/pdf" ? "pdf" : "image",
    });

    return record;
  } catch (error) {
    // The row is the source of truth. If it fails — or the group had no room
    // for it — the blob is unreferenced garbage: remove it now rather than
    // leaving the volume to grow.
    await storage.delete(stored.key).catch(() => undefined);
    throw error;
  }
}

/** The most receipts one expense holds; the same ceiling the entry form has. */
export const MAX_RECEIPTS_PER_EXPENSE = 10;

/** The expense already holds as many receipts as it may. */
export class ReceiptLimitError extends Error {
  constructor() {
    super(
      `An expense holds at most ${MAX_RECEIPTS_PER_EXPENSE} receipts. Remove one first.`,
    );
    this.name = "ReceiptLimitError";
  }
}

async function requireLiveExpense(
  db: Database,
  groupId: string,
  expenseId: string,
): Promise<void> {
  const [expense] = await db
    .select({ id: expenses.id })
    .from(expenses)
    .where(
      and(
        eq(expenses.id, expenseId),
        eq(expenses.groupId, groupId),
        isNull(expenses.deletedAt),
      ),
    )
    .limit(1);
  if (!expense) {
    throw new AuthorizationError(
      "That expense is not part of this group.",
      "notInGroup",
    );
  }
}

async function receiptsHeld(
  db: Database,
  groupId: string,
  expenseId: string,
): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(attachments)
    .where(
      and(
        eq(attachments.groupId, groupId),
        eq(attachments.expenseId, expenseId),
        isNull(attachments.deletedAt),
      ),
    );
  return row?.count ?? 0;
}

/**
 * A receipt put on an expense that already exists: the upload, with every rule
 * `uploadAttachment` has, and then the link the entry form makes when it is
 * saved.
 *
 * For a caller that has no form — an assistant on `/mcp`. The expense is checked
 * first, so a file is never stored for one that is not there, and the ceiling
 * is checked twice: before the file is written, to refuse cheaply, and under a
 * lock on the expense once it is, so two uploads arriving together cannot both
 * take the last place. A file that cannot be linked is removed again rather than
 * left as an orphan for the sweeper.
 */
export async function attachReceiptToExpense(
  access: GroupAccess,
  expenseId: string,
  file: { name: string; bytes: Buffer },
  options: { db?: Database } = {},
): Promise<UploadedAttachment> {
  requirePermission(access, "editAnyExpense");
  const db = options.db ?? getDb();

  await requireLiveExpense(db, access.groupId, expenseId);
  if (
    (await receiptsHeld(db, access.groupId, expenseId)) >=
    MAX_RECEIPTS_PER_EXPENSE
  ) {
    throw new ReceiptLimitError();
  }

  const uploaded = await uploadAttachment(access, file, { db });
  try {
    await db.transaction(async (tx) => {
      const [locked] = await tx
        .select({
          description: expenses.description,
          amount: expenses.amount,
          currency: expenses.currency,
          direction: expenses.direction,
        })
        .from(expenses)
        .where(
          and(
            eq(expenses.id, expenseId),
            eq(expenses.groupId, access.groupId),
            isNull(expenses.deletedAt),
          ),
        )
        .for("no key update");
      if (!locked) {
        throw new AuthorizationError(
          "That expense is not part of this group.",
          "notInGroup",
        );
      }
      if (
        (await receiptsHeld(tx, access.groupId, expenseId)) >=
        MAX_RECEIPTS_PER_EXPENSE
      ) {
        throw new ReceiptLimitError();
      }
      await tx
        .update(attachments)
        .set({ expenseId })
        .where(
          and(eq(attachments.id, uploaded.id), isNull(attachments.expenseId)),
        );

      // The same line a removal writes, saying the receipts are what moved —
      // in the transaction that links the file, so the history never names a
      // receipt that is not on the entry. For an assistant it carries "via an
      // AI assistant" like every other change it makes. Never the file's name,
      // which is often a merchant and a date.
      await recordActivity(tx, {
        groupId: access.groupId,
        action: "expense.updated",
        entityType: "expense",
        entityId: expenseId,
        ...activityActorFrom(access),
        metadata: {
          description: locked.description,
          amount: locked.amount.toString(),
          currency: locked.currency,
          direction: locked.direction,
          changed: ["receipts"],
        },
      });
    });
  } catch (error) {
    await deleteAttachment(access, uploaded.id, { db }).catch(() => undefined);
    throw error;
  }
  return uploaded;
}

export interface AttachmentDownload {
  readonly fileName: string;
  readonly contentType: string;
  readonly bytes: Buffer;
}

/**
 * Fetches an attachment for download. The lookup is scoped by the authorized
 * group, so an attachment ID from another group simply does not resolve.
 */
export async function downloadAttachment(
  access: GroupAccess,
  attachmentId: string,
  options: { db?: Database } = {},
): Promise<AttachmentDownload> {
  const db = options.db ?? getDb();
  const [record] = await db
    .select({
      storageKey: attachments.storageKey,
      fileName: attachments.fileName,
      contentType: attachments.contentType,
    })
    .from(attachments)
    .where(
      and(
        eq(attachments.id, attachmentId),
        eq(attachments.groupId, access.groupId),
        isNull(attachments.deletedAt),
      ),
    )
    .limit(1);

  if (!record) {
    throw new AuthorizationError(
      "That receipt is not part of this group.",
      "notInGroup",
    );
  }

  const bytes = await getStorage().get(record.storageKey);
  return {
    fileName: record.fileName,
    contentType: record.contentType,
    bytes,
  };
}

export interface AttachmentSummary {
  readonly id: string;
  readonly fileName: string;
  readonly contentType: string;
  readonly byteSize: bigint;
  readonly createdAt: Date;
}

export async function listAttachmentsForExpense(
  groupId: string,
  expenseId: string,
  options: { db?: Database } = {},
): Promise<AttachmentSummary[]> {
  // A malformed id names no expense, so it has no attachments. Checked before
  // the query, which PostgreSQL would refuse (22P02) rather than find nothing.
  if (!z.uuid().safeParse(expenseId).success) return [];
  const db = options.db ?? getDb();
  return db
    .select({
      id: attachments.id,
      fileName: attachments.fileName,
      contentType: attachments.contentType,
      byteSize: attachments.byteSize,
      createdAt: attachments.createdAt,
    })
    .from(attachments)
    .where(
      and(
        eq(attachments.groupId, groupId),
        eq(attachments.expenseId, expenseId),
        isNull(attachments.deletedAt),
      ),
    );
}

export async function deleteAttachment(
  access: GroupAccess,
  attachmentId: string,
  options: { db?: Database } = {},
): Promise<void> {
  requirePermission(access, "uploadReceipt");
  const db = options.db ?? getDb();

  const deleted = await db
    .update(attachments)
    .set({ deletedAt: new Date() })
    .where(
      and(
        eq(attachments.id, attachmentId),
        eq(attachments.groupId, access.groupId),
        isNull(attachments.deletedAt),
      ),
    )
    .returning({ storageKey: attachments.storageKey });

  if (deleted.length === 0) {
    throw new AuthorizationError(
      "That receipt is not part of this group.",
      "notInGroup",
    );
  }

  await getStorage()
    .delete(deleted[0].storageKey)
    .catch((error: unknown) => {
      // The row is already marked deleted; a stuck blob is a cleanup problem,
      // not a reason to fail the user's action. The row keeps its key, and the
      // sweeper removes the object again before it removes the row.
      logger.warn(
        { err: error },
        "Failed to remove stored receipt; it will be swept later",
      );
    });
}

/**
 * Takes one receipt off an expense, from the expense's own screen.
 *
 * Narrower than `deleteAttachment`, which only knows the group: this one is
 * told which expense the person was looking at and finds the receipt only if
 * it is on that expense. A receipt id from another expense of the same group,
 * from an upload nobody has linked yet, or from another group simply does not
 * resolve — the same answer as one that never existed.
 *
 * It takes two permissions, not one. Uploading a receipt is `uploadReceipt`;
 * taking one off an expense changes that expense, which is `editAnyExpense`,
 * and a role that could do the first without the second must not be able to
 * edit an entry's record by the back door.
 *
 * There is no way back, deliberately. The object leaves storage with the row —
 * that is what the page says about deleted receipts, and a person who removes
 * a photograph of a receipt is owed that it is gone — so the screen asks first
 * instead of offering an Undo the server could not honour.
 *
 * The row is marked and the activity written in one transaction, so the log
 * never says a receipt was removed that is still there, nor the reverse. The
 * object is removed after it commits, as in `deleteAttachment`.
 */
export async function removeExpenseReceipt(
  access: GroupAccess,
  expenseId: string,
  attachmentId: string,
  options: {
    db?: Database;
    /** The expense's version the removal was decided on; see `deleteExpense`. */
    expectedVersion?: string;
  } = {},
): Promise<void> {
  requirePermission(access, "editAnyExpense");
  requirePermission(access, "uploadReceipt");
  const db = options.db ?? getDb();

  const storageKey = await db.transaction(async (tx) => {
    const [expense] = await tx
      .select({
        description: expenses.description,
        amount: expenses.amount,
        currency: expenses.currency,
        direction: expenses.direction,
        version: entryVersion(expenses.updatedAt),
      })
      .from(expenses)
      .where(
        and(
          eq(expenses.id, expenseId),
          eq(expenses.groupId, access.groupId),
          isNull(expenses.deletedAt),
        ),
      )
      .limit(1)
      // Held until the receipt is off it, so that no edit lands between the
      // version being compared and the file being removed.
      .for("update");

    if (
      expense &&
      options.expectedVersion !== undefined &&
      expense.version !== options.expectedVersion
    ) {
      throw new EditConflictError();
    }

    const removed = expense
      ? await tx
          .update(attachments)
          .set({ deletedAt: new Date() })
          .where(
            and(
              eq(attachments.id, attachmentId),
              eq(attachments.groupId, access.groupId),
              eq(attachments.expenseId, expenseId),
              isNull(attachments.deletedAt),
            ),
          )
          .returning({ storageKey: attachments.storageKey })
      : [];

    if (!expense || removed.length === 0) {
      throw new AuthorizationError(
        "That receipt is not part of this expense.",
        "notInGroup",
      );
    }

    // The same action an edit writes, saying the receipts were what moved.
    // Never the file's name — often a merchant and a date — and not its key.
    await recordActivity(tx, {
      groupId: access.groupId,
      action: "expense.updated",
      entityType: "expense",
      entityId: expenseId,
      ...activityActorFrom(access),
      metadata: {
        description: expense.description,
        amount: expense.amount.toString(),
        currency: expense.currency,
        direction: expense.direction,
        changed: ["receipts"],
      },
    });

    return removed[0].storageKey;
  });

  await getStorage()
    .delete(storageKey)
    .catch((error: unknown) => {
      // Marked deleted already; the sweeper removes the object again before it
      // removes the row, exactly as for `deleteAttachment`.
      logger.warn(
        { err: error },
        "Failed to remove stored receipt; it will be swept later",
      );
    });
}

/**
 * Removes uploads that were never attached to an expense — the residue of a
 * form the user abandoned, or a transaction that rolled back after the blob
 * was written — and the rows of receipts deleted long ago, objects included.
 * Run by the worker on a schedule.
 */
export async function sweepOrphanedAttachments(
  olderThan: Date,
  options: { db?: Database } = {},
): Promise<number> {
  const db = options.db ?? getDb();
  const orphans = await db
    .select({ id: attachments.id, storageKey: attachments.storageKey })
    .from(attachments)
    .where(
      and(
        isNull(attachments.expenseId),
        isNull(attachments.deletedAt),
        lt(attachments.createdAt, olderThan),
      ),
    )
    .limit(500);

  // `deleteAttachment` removes the object straight away, so for most of these
  // it is already gone and removing it again costs nothing. For the rest this
  // is the "later" that function's log line promises.
  const deleted = await db
    .select({ id: attachments.id, storageKey: attachments.storageKey })
    .from(attachments)
    .where(
      and(
        isNotNull(attachments.deletedAt),
        lt(attachments.deletedAt, olderThan),
      ),
    )
    .limit(500);

  return purge(db, [...orphans, ...deleted]);
}

/**
 * Object first, row second — and the row only once its object is gone.
 *
 * The row is the only record of where the object is. Deleting it first, or
 * deleting it whatever the storage said, turns every failed delete into a file
 * nothing can find again. Left in place, a row whose object would not go
 * matches the same query on the next run and is tried again.
 */
async function purge(
  db: Database,
  rows: readonly { id: string; storageKey: string }[],
): Promise<number> {
  const storage = getStorage();
  const removed: string[] = [];
  for (const row of rows) {
    try {
      await storage.delete(row.storageKey);
      removed.push(row.id);
    } catch {
      // Counted below; the key is not worth a log line of its own.
    }
  }

  if (removed.length < rows.length) {
    logger.warn(
      { failed: rows.length - removed.length },
      "Some stored receipts could not be removed; the next sweep retries them",
    );
  }
  if (removed.length > 0) {
    await db.delete(attachments).where(inArray(attachments.id, removed));
  }
  return removed.length;
}

/**
 * The object keys of every receipt a group holds — linked, never linked or
 * already deleted — for a caller about to delete the group.
 *
 * Deleting a group cascades through `attachments`, and those rows are the only
 * record of where each file is. Once they are gone nothing can find the
 * objects again, so a deleted group's receipts, and whatever a photograph of
 * one gives away, would sit in the volume or the bucket for good. The keys are
 * read here, inside the transaction that deletes the group, and the objects
 * removed by `removeStoredReceipts` once it has committed — after, because a
 * rollback must not leave rows pointing at files that no longer exist.
 *
 * The group's row is locked first. An upload holds a lock on the same row
 * while it inserts (see `uploadAttachment`), so one already in flight commits
 * before this reads, and one arriving later waits for the deletion and then
 * fails on its foreign key, taking its own object with it. Nothing slips a row
 * in between this read and the cascade.
 */
export async function storageKeysOfGroup(
  tx: Database,
  groupId: string,
): Promise<string[]> {
  await tx
    .select({ id: groups.id })
    .from(groups)
    .where(eq(groups.id, groupId))
    .for("update");

  const rows = await tx
    .select({ storageKey: attachments.storageKey })
    .from(attachments)
    .where(eq(attachments.groupId, groupId));
  return rows.map((row) => row.storageKey);
}

/**
 * Removes stored receipts whose rows have already been deleted.
 *
 * Best effort, one object at a time: the deletion this follows has committed,
 * and a bucket that was briefly unreachable is no reason to report it as
 * failed. What could not be removed is logged as a count — never a key, never
 * a file name, which is often a merchant and a date.
 */
export async function removeStoredReceipts(
  keys: readonly string[],
): Promise<void> {
  if (keys.length === 0) return;
  const storage = getStorage();
  let failed = 0;
  for (const key of keys) {
    try {
      await storage.delete(key);
    } catch {
      failed += 1;
    }
  }
  if (failed > 0) {
    logger.warn(
      { failed, total: keys.length },
      "Stored receipts outlived the group they belonged to",
    );
  }
}
