import "server-only";
import { z } from "zod";
import { resolveRequestLocale } from "@/i18n/request";
import { consumeRateLimit, RateLimitedError } from "@/lib/security/rate-limit";
import { readSessionCookie } from "./cookies";
import { afterResponse } from "./deliver";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "./passwords";
import { changePassword, setFirstPassword } from "./service";

/**
 * A signed-in reader's own password, from the Security screen or the app.
 *
 * Not in `actions.ts`, because every export of a `"use server"` module is a
 * callable endpoint, and `saveOwnPassword` takes a user id.
 */

/** Messages are keys under `serverValidation`; see `describeIssue`. */
const newPassword = z
  .string()
  .min(MIN_PASSWORD_LENGTH, "passwordMin")
  .max(MAX_PASSWORD_LENGTH);

/** An account's first password: there is no current one to ask for. */
export const firstPasswordSchema = z.object({ newPassword });

export const passwordChangeSchema = z.object({
  currentPassword: z.string().min(1, "currentPassword"),
  newPassword,
});

/** Either of the two: with the current password a change, without it a first. */
export const ownPasswordSchema = z.object({
  currentPassword: passwordChangeSchema.shape.currentPassword.optional(),
  newPassword,
});

/**
 * Changes the password, or sets the first one when no current password came.
 *
 * Leaving it out is no way round it: `setFirstPassword` refuses an account
 * that already has a password.
 */
export async function saveOwnPassword(
  userId: string,
  input: z.infer<typeof ownPasswordSchema>,
): Promise<void> {
  // Keyed by account, before the current password is checked: a session is
  // all this needs, and a stolen one must not be a way to guess with, nor to
  // burn the hash with.
  const limit = await consumeRateLimit("passwordChange", userId);
  if (!limit.allowed) throw new RateLimitedError(limit.retryAfterSeconds);

  const options = {
    // The cookie this request arrived with is the one session the change
    // keeps; see `revokeOtherSessionsForUser`.
    currentSessionToken: await readSessionCookie(),
    locale: await resolveRequestLocale(),
    deliver: afterResponse,
  };
  if (input.currentPassword === undefined) {
    await setFirstPassword(userId, input.newPassword, options);
    return;
  }
  await changePassword(
    userId,
    input.currentPassword,
    input.newPassword,
    options,
  );
}
