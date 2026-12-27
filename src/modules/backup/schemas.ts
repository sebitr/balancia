import { z } from "zod";
import { MAX_RECIPIENT_LENGTH } from "./age";
import { RETENTION_MODES } from "./naming";
import { BACKUP_PROVIDERS, PROVIDERS } from "./providers";

/**
 * What a backup screen may send, for the actions the web calls and the routes
 * the iPhone app does.
 *
 * What does not fit one of these is a client's mistake and is refused as
 * malformed. What a person can get wrong — a bucket that is not there, a key
 * that is not one — passes here and is refused by the service, with a code the
 * screen has a sentence for.
 */

const frequency = z.enum(["daily", "weekly"]);
export const keepLastSchema = z.number().int().min(1).max(100);
const retention = z.enum(RETENTION_MODES);
export const groupIdsSchema = z.array(z.uuid()).max(500);

/** Checked against the provider's own schema, in the service. */
export const credentialsSchema = z.record(z.string(), z.unknown());

export const recipientSchema = z.string().max(MAX_RECIPIENT_LENGTH);

export const testSchema = z.object({
  // The OAuth providers are connected by the redirect, never by typed details.
  provider: z
    .enum(BACKUP_PROVIDERS)
    .refine((provider) => PROVIDERS[provider].kind === "credentials"),
  credentials: credentialsSchema,
});

/** What step 4 of the wizard decides, whichever way the destination was connected. */
export const choicesSchema = z.object({
  frequency,
  keepLast: keepLastSchema,
  retention,
  excludedGroupIds: groupIdsSchema,
  includeReceipts: z.boolean(),
  /**
   * A destination this one stands in for ("Where to back up → Change"). It is
   * forgotten once the new one is in place; what it already wrote to its cloud
   * stays there.
   */
  replaces: z.uuid().optional(),
});

export const createSchema = choicesSchema.extend(testSchema.shape);

export const patchSchema = choicesSchema
  .omit({ replaces: true })
  .extend({ paused: z.boolean() })
  .partial();

/** An app the person registered themselves, as they pasted it. */
export const pastedAppSchema = z.object({
  clientId: z.string().max(1000),
  clientSecret: z.string().max(2000),
});

/** Setting out for the provider from the iPhone app. */
export const beginTripSchema = pastedAppSchema.partial().extend({
  reconnect: z.uuid().optional(),
});

/** What a provider sends somebody back with, when they said yes. */
export const returnSchema = z.object({
  state: z.string().min(1).max(512),
  code: z.string().min(1).max(4096),
});
