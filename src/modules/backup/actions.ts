"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { actionError, runAction, type ActionResult } from "@/lib/actions";
import { getCurrentUser } from "@/lib/security/actor";
import { setPendingConnection } from "@/app/api/backup/oauth/cookie";
import { BackupError, type BackupErrorCode } from "./errors";
import { KIND_OF } from "./oauth";
import { estimateReceipts } from "./receipts";
import {
  addDestination,
  completeSetup,
  giveNewDetails,
  previewCount,
  runNow,
  setOut,
  tryDestination,
} from "./requests";
import {
  choicesSchema,
  createSchema,
  credentialsSchema,
  groupIdsSchema,
  keepLastSchema,
  pastedAppSchema,
  patchSchema,
  recipientSchema,
  testSchema,
} from "./schemas";
import {
  BackupInputError,
  deleteDestination,
  saveBackupKey,
  updateDestination,
  type BackupInputCode,
} from "./service";

/**
 * What the backup screens can ask the server to do.
 *
 * Every function here acts on the caller's own rows and takes no user id; the
 * service looks everything up through the signed-in account, so an id that
 * belongs to somebody else finds nothing and answers like one that never existed.
 *
 * ## Refusals are codes, not sentences
 *
 * A failed backup step is not an error in the server's sense — a bucket policy,
 * a full Dropbox, a mistyped password are ordinary outcomes the screen has a
 * sentence ready for. So a refusal comes back as `{ ok: false, code, detail }`
 * inside a *successful* action result, and the client words it in the reader's
 * language, from its own catalogue (`cloudBackup.error`). `detail` is only what
 * Balancia can say itself, or an HTTP status: never the storage server's words
 * (`rclone.ts`).
 *
 * Only a genuine fault — a bug, a database that vanished — is a failed action,
 * and it gets the generic message and a log line like everywhere else.
 */

export type BackupOutcome<T = null> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly code: BackupErrorCode | BackupInputCode;
      readonly detail: string;
    };

async function attempt<T>(body: () => Promise<T>): Promise<BackupOutcome<T>> {
  try {
    return { ok: true, value: await body() };
  } catch (error) {
    if (error instanceof BackupError) {
      return { ok: false, code: error.code, detail: error.detail };
    }
    if (error instanceof BackupInputError) {
      return { ok: false, code: error.code, detail: "" };
    }
    throw error;
  }
}

/** Refreshes the settings hub (its row summarises this) and the screen itself. */
function refresh(): void {
  revalidatePath("/settings");
  revalidatePath("/settings/backup");
}

const destinationId = z.uuid();

async function requireUser() {
  const user = await getCurrentUser();
  if (!user) {
    const t = await getTranslations("serverErrors");
    return { user: null, refusal: actionError(t("signedInRequired")) } as const;
  }
  return { user, refusal: null } as const;
}

async function malformed() {
  const t = await getTranslations("serverErrors");
  return actionError(t("malformedRequest"));
}

/**
 * Stores the public half of the recovery key the browser just made.
 *
 * The private half is not an argument to anything on this page, and a client
 * that sent it by mistake is refused by the service — see `saveBackupKey`.
 */
export async function saveRecoveryKeyAction(
  recipient: string,
): Promise<ActionResult<BackupOutcome<{ fingerprint: string }>>> {
  const { user, refusal } = await requireUser();
  if (!user) return refusal;
  const parsed = recipientSchema.safeParse(recipient);
  if (!parsed.success) return malformed();

  return runAction("saveBackupKey", async () => {
    const outcome = await attempt(async () => {
      const saved = await saveBackupKey(user.userId, parsed.data);
      return { fingerprint: saved.fingerprint };
    });
    if (outcome.ok) refresh();
    return outcome;
  });
}

/** Proves a set of typed details works, without keeping them. */
export async function testDestinationAction(
  input: z.input<typeof testSchema>,
): Promise<ActionResult<BackupOutcome>> {
  const { user, refusal } = await requireUser();
  if (!user) return refusal;
  const parsed = testSchema.safeParse(input);
  if (!parsed.success) return malformed();

  return runAction("testBackupDestination", async () => {
    return attempt(async () => {
      await tryDestination(user.userId, parsed.data);
      return null;
    });
  });
}

const ownAppSchema = pastedAppSchema.extend({
  provider: z.enum(["google_drive", "dropbox", "onedrive"]),
});

/**
 * Sets out for Google, Dropbox or Microsoft through an app the person
 * registered themselves, and answers with the provider's address to go to.
 *
 * A client secret cannot ride in a link — it would sit in the history, in the
 * server's logs and in the `Referer` of whatever the provider's page loads —
 * so it is posted here, kept in the sealed cookie the trip already uses, and
 * what comes back is only the address to navigate to. The page does that with
 * a plain assignment, not a form or a fetch: the page's `form-action 'self'`
 * would refuse a form whose answer redirects to the provider.
 *
 * Nothing is saved yet. The app is stored, sealed, with the connection the
 * callback makes, and only if the provider accepts it.
 */
export async function beginOwnAppConnectionAction(
  input: z.input<typeof ownAppSchema>,
): Promise<ActionResult<BackupOutcome<{ url: string }>>> {
  const { user, refusal } = await requireUser();
  if (!user) return refusal;
  const parsed = ownAppSchema.safeParse(input);
  if (!parsed.success) return malformed();

  const { provider, ...app } = parsed.data;

  return runAction("beginBackupConnection", async () => {
    return attempt(async () => {
      const { pending, url } = await setOut(user.userId, {
        kind: KIND_OF[provider],
        door: "web",
        app,
      });
      await setPendingConnection(pending);
      return { url: url.toString() };
    });
  });
}

/** Keeps a destination made of typed details, and starts its first backup. */
export async function createDestinationAction(
  input: z.input<typeof createSchema>,
): Promise<ActionResult<BackupOutcome<{ id: string }>>> {
  const { user, refusal } = await requireUser();
  if (!user) return refusal;
  const parsed = createSchema.safeParse(input);
  if (!parsed.success) return malformed();

  return runAction("createBackupDestination", async () => {
    const outcome = await attempt(() =>
      addDestination(user.userId, parsed.data),
    );
    if (outcome.ok) refresh();
    return outcome;
  });
}

const finishSchema = choicesSchema.extend({ id: destinationId });

/**
 * Step 4 for a destination the OAuth return made: the person has said which
 * groups and how often, and the connection becomes a destination that runs.
 */
export async function finishSetupAction(
  input: z.input<typeof finishSchema>,
): Promise<ActionResult<BackupOutcome<{ id: string }>>> {
  const { user, refusal } = await requireUser();
  if (!user) return refusal;
  const parsed = finishSchema.safeParse(input);
  if (!parsed.success) return malformed();

  return runAction("finishBackupSetup", async () => {
    const { id, ...choices } = parsed.data;
    const outcome = await attempt(() =>
      completeSetup(user.userId, id, choices),
    );
    if (outcome.ok) refresh();
    return outcome;
  });
}

/**
 * What switching receipts on would send, for the groups as they are ticked.
 *
 * A number a person can weigh against their cloud quota is worth more than any
 * amount of explanation, so the screens ask this each time the ticks change.
 */
export async function estimateReceiptsAction(
  excludedGroupIds: string[],
): Promise<ActionResult<{ count: number; bytes: number }>> {
  const { user, refusal } = await requireUser();
  if (!user) return refusal;
  const parsed = groupIdsSchema.safeParse(excludedGroupIds);
  if (!parsed.success) return malformed();

  return runAction("estimateBackupReceipts", async () => {
    return estimateReceipts(user.userId, { excluding: parsed.data });
  });
}

export async function updateDestinationAction(
  id: string,
  patch: z.input<typeof patchSchema>,
): Promise<ActionResult<BackupOutcome>> {
  const { user, refusal } = await requireUser();
  if (!user) return refusal;
  const parsedId = destinationId.safeParse(id);
  const parsed = patchSchema.safeParse(patch);
  if (!parsedId.success || !parsed.success) return malformed();

  return runAction("updateBackupDestination", async () => {
    const outcome = await attempt(async () => {
      await updateDestination(user.userId, parsedId.data, parsed.data);
      return null;
    });
    if (outcome.ok) refresh();
    return outcome;
  });
}

/** What going back to a count of `keep` would delete, for Manage to ask first. */
export async function previewCountRetentionAction(
  id: string,
  keep: number,
): Promise<ActionResult<BackupOutcome<{ count: number }>>> {
  const { user, refusal } = await requireUser();
  if (!user) return refusal;
  const parsedId = destinationId.safeParse(id);
  const parsedKeep = keepLastSchema.safeParse(keep);
  if (!parsedId.success || !parsedKeep.success) return malformed();

  return runAction("previewBackupRetention", async () => {
    return attempt(() =>
      previewCount(user.userId, parsedId.data, parsedKeep.data),
    );
  });
}

/** New typed details for a destination that stopped accepting the old ones. */
export async function replaceCredentialsAction(
  id: string,
  details: Record<string, unknown>,
): Promise<ActionResult<BackupOutcome>> {
  const { user, refusal } = await requireUser();
  if (!user) return refusal;
  const parsedId = destinationId.safeParse(id);
  const parsed = credentialsSchema.safeParse(details);
  if (!parsedId.success || !parsed.success) return malformed();

  return runAction("replaceBackupCredentials", async () => {
    const outcome = await attempt(async () => {
      await giveNewDetails(user.userId, parsedId.data, parsed.data);
      return null;
    });
    if (outcome.ok) refresh();
    return outcome;
  });
}

/**
 * Forgets a destination. What is already in the cloud stays there: the files
 * are the person's, and Balancia only ever deletes the ones its own retention
 * rule names, and only while it is still connected.
 */
export async function removeDestinationAction(
  id: string,
): Promise<ActionResult<BackupOutcome>> {
  const { user, refusal } = await requireUser();
  if (!user) return refusal;
  const parsedId = destinationId.safeParse(id);
  if (!parsedId.success) return malformed();

  return runAction("removeBackupDestination", async () => {
    const outcome = await attempt(async () => {
      await deleteDestination(user.userId, parsedId.data);
      return null;
    });
    if (outcome.ok) refresh();
    return outcome;
  });
}

/** "Back up now". Returns at once; the screen watches the run it opened. */
export async function runBackupNowAction(
  id: string,
): Promise<ActionResult<BackupOutcome<{ started: boolean }>>> {
  const { user, refusal } = await requireUser();
  if (!user) return refusal;
  const parsedId = destinationId.safeParse(id);
  if (!parsedId.success) return malformed();

  return runAction("runBackupNow", async () => {
    const outcome = await attempt(() => runNow(user.userId, parsedId.data));
    if (outcome.ok) refresh();
    return outcome;
  });
}
