import "server-only";
import type { z } from "zod";
import {
  consumeRateLimit,
  RateLimitedError,
  type RateLimitBucket,
} from "@/lib/security/rate-limit";
import { isStillSignedIn } from "@/modules/auth/cookies";
import { beginConnection, type Begun } from "./begin";
import type { OAuthKind } from "./oauth";
import type { TripDoor } from "./oauth-state";
import { oauthAppSchema } from "./providers";
import type { choicesSchema, createSchema, testSchema } from "./schemas";
import {
  BackupInputError,
  countRetentionPreview,
  createDestination,
  deleteDestination,
  finishSetup,
  replaceCredentials,
  requestRun,
  testDestination,
} from "./service";

/**
 * What a signed-in person can ask of their backups, once what they sent has
 * been read: the allowance it spends, and what one press sets going.
 *
 * The web's actions and the iPhone app's routes both call this, so neither can
 * be the way round a limit the other keeps. A refusal is thrown as the
 * service's `BackupError` or `BackupInputError`, for each to pass on as a code.
 */

async function spend(bucket: RateLimitBucket, userId: string): Promise<void> {
  const limit = await consumeRateLimit(bucket, userId);
  if (!limit.allowed) throw new RateLimitedError(limit.retryAfterSeconds);
}

const sessionOf = (userId: string) => ({
  stillSignedIn: () => isStillSignedIn(userId),
});

/** Proves a set of typed details works, without keeping them. */
export async function tryDestination(
  userId: string,
  { provider, credentials }: z.infer<typeof testSchema>,
): Promise<void> {
  await spend("backupTest", userId);
  await testDestination(provider, credentials);
}

/**
 * Sets out for Google, Dropbox or Microsoft: through an app the person pasted,
 * the one a reconnect was made through, or the operator's.
 *
 * Only a pasted app spends anything, since only it is a guess at a secret.
 * What comes back is the address to go to and what the way back must
 * recognise; whoever calls this seals the latter into the cookie.
 */
export async function setOut(
  userId: string,
  input: {
    readonly kind: OAuthKind;
    readonly door: TripDoor;
    readonly app?: {
      readonly clientId?: string;
      readonly clientSecret?: string;
    };
    readonly reconnectId?: string;
  },
): Promise<Begun> {
  const { kind, door, reconnectId } = input;
  if (!input.app) return beginConnection({ userId, kind, door, reconnectId });
  await spend("backupTest", userId);
  const app = oauthAppSchema.safeParse(input.app);
  if (!app.success) throw new BackupInputError("invalidDetails");
  return beginConnection({ userId, kind, door, reconnectId, app: app.data });
}

/**
 * Forgets the destination a new one replaces, if the person has one in mind,
 * and starts the new one's first backup.
 *
 * The first run is the real proof that it works end to end, so it is queued at
 * once instead of waiting for the night. A queue that is down only delays it:
 * the schedule picks the destination up within minutes.
 */
async function settleIn(
  userId: string,
  id: string,
  replaces: string | undefined,
): Promise<{ id: string }> {
  if (replaces && replaces !== id) await deleteDestination(userId, replaces);
  await requestRun(userId, id).catch(() => undefined);
  return { id };
}

/**
 * Keeps a destination made of typed details, and starts its first backup.
 *
 * For the providers that are connected by typing — a bucket, a WebDAV server,
 * Proton Drive. The ones connected by a trip to the provider are made by the
 * OAuth return and finished by `completeSetup`, because the page that held the
 * wizard's choices is gone by then.
 */
export async function addDestination(
  userId: string,
  { replaces, ...rest }: z.infer<typeof createSchema>,
): Promise<{ id: string }> {
  await spend("backupTest", userId);
  const { id } = await createDestination(userId, rest, sessionOf(userId));
  return settleIn(userId, id, replaces);
}

/**
 * Step 4 for a destination the OAuth return made: the person has said which
 * groups and how often, and the connection becomes a destination that runs.
 */
export async function completeSetup(
  userId: string,
  id: string,
  { replaces, ...choices }: z.infer<typeof choicesSchema>,
): Promise<{ id: string }> {
  await finishSetup(userId, id, choices);
  return settleIn(userId, id, replaces);
}

/**
 * How many of a destination's backups going back to a count of `keep` would
 * delete, for the question Manage asks before it switches tiers off.
 *
 * It lists the cloud folder, so it spends from the same allowance as the
 * restore screen's listing. A refusal from the cloud comes back as a code like
 * any other, and the screen then asks without a number.
 */
export async function previewCount(
  userId: string,
  id: string,
  keep: number,
): Promise<{ count: number }> {
  await spend("backupDownload", userId);
  return countRetentionPreview(userId, id, keep);
}

/** New typed details for a destination that stopped accepting the old ones. */
export async function giveNewDetails(
  userId: string,
  id: string,
  details: Record<string, unknown>,
): Promise<void> {
  await spend("backupTest", userId);
  await replaceCredentials(userId, id, details, sessionOf(userId));
}

/** "Back up now". Returns at once; the screen watches the run it opened. */
export async function runNow(
  userId: string,
  id: string,
): Promise<{ started: boolean }> {
  await spend("backupRun", userId);
  const result = await requestRun(userId, id);
  return { started: result.status === "queued" };
}
