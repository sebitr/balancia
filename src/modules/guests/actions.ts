"use server";

import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { actionError, runAction, type ActionResult } from "@/lib/actions";
import {
  focusGroupOnDevice,
  putGroupBackOnDevice,
  takeGroupOffDevice,
} from "./device";

/**
 * What a guest does to the list of groups this browser holds.
 *
 * Each of these touches this browser's cookie and nothing else, so each is
 * reachable by anyone who can post to it: the worst a stranger's request can
 * do is rearrange or empty their own cookie. A group id names which entry; it
 * is never a way to a session the browser does not already hold.
 */

const groupIdSchema = z.uuid();

/**
 * Takes a group off this device, with no question asked first (§8 of
 * `docs/design/people-across-groups.md`): the seat and its link are untouched,
 * so the toast's Undo — or the link — is the whole of the way back.
 *
 * A group the device no longer holds is already off it, which is what was
 * asked for, so that is not a refusal.
 */
export async function removeGroupFromDeviceAction(
  groupId: unknown,
): Promise<ActionResult> {
  const parsed = groupIdSchema.safeParse(groupId);
  if (!parsed.success) {
    const t = await getTranslations("serverErrors");
    return actionError(t("malformedRequest"));
  }
  return runAction("guests.removeFromDevice", async () => {
    await takeGroupOffDevice(parsed.data);
  });
}

/** The toast's Undo: puts back the group just taken off, while it can. */
export async function restoreGroupToDeviceAction(
  groupId: unknown,
  groupName: string,
): Promise<ActionResult> {
  const parsed = groupIdSchema.safeParse(groupId);
  if (!parsed.success) {
    const t = await getTranslations("serverErrors");
    return actionError(t("malformedRequest"));
  }
  const restored = await runAction("guests.restoreToDevice", () =>
    putGroupBackOnDevice(parsed.data),
  );
  if (restored.ok && !restored.data) {
    const t = await getTranslations("guestDevice");
    return actionError(t("undoGone", { group: groupName }));
  }
  return restored.ok ? { ok: true } : { ok: false, error: restored.error };
}

/**
 * "Create your account", pressed inside a group.
 *
 * Moves that group's session to the front of the list before going on, so
 * the registration screen shows the group the reader was in and the claim at
 * sign-in takes that seat (see `focusGroupOnDevice`). Not a claim itself: it
 * changes which seat would be claimed, and the reader still has every screen
 * of the flow in front of them before any is.
 */
export async function continueToAccountAction(
  formData: FormData,
): Promise<void> {
  const parsed = groupIdSchema.safeParse(formData.get("groupId"));
  if (parsed.success) await focusGroupOnDevice(parsed.data);
  redirect("/register");
}
