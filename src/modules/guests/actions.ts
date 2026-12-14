"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { actionError, runAction, type ActionResult } from "@/lib/actions";
import { getCurrentUser } from "@/lib/security/actor";
import { MAX_GUEST_SESSIONS } from "@/lib/security/guest-device";
import { clearGuestOffer } from "@/modules/auth/cookies";
import {
  bringSeatsIntoAccount,
  listBringableSeats,
  type BringableSeat,
} from "./bring";
import type { SeatClaimOutcome } from "./service";
import {
  focusGroupOnDevice,
  putGroupBackOnDevice,
  takeGroupOffDevice,
} from "./device";

/**
 * What a guest does to the list of groups this browser holds, and what an
 * account does with it after signing in on this browser.
 *
 * The first three touch this browser's cookie and nothing else, so each is
 * reachable by anyone who can post to it: the worst a stranger's request can
 * do is rearrange or empty their own cookie. A group id names which entry; it
 * is never a way to a session the browser does not already hold.
 *
 * The checklist's three, at the foot, want a signed-in reader and act as
 * that reader on this browser's guest cookie: the account comes from the
 * session, the seats from the cookie, and what the browser posts is only
 * which of those seats were ticked.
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
 * the registration screen shows the group the reader was in and the checklist
 * after sign-in lists that seat first (see `focusGroupOnDevice`). Not a claim
 * itself: it changes which seat is shown first, and the reader still has
 * every screen of the flow, the checklist last, in front of them before any
 * seat is linked.
 */
export async function continueToAccountAction(
  formData: FormData,
): Promise<void> {
  const parsed = groupIdSchema.safeParse(formData.get("groupId"));
  if (parsed.success) await focusGroupOnDevice(parsed.data);
  redirect("/register");
}

/** A tick per group, and never more than a device can hold. */
const tickedSchema = z.array(z.uuid()).max(MAX_GUEST_SESSIONS);

/**
 * The rows of the checklist, for the onboarding flow's own copy of it, and
 * the name of the account they would come into — the reader's own, which
 * the checklist says so that a browser somebody else signed in on says whose
 * account it is before anything moves.
 */
export async function loadBringableSeatsAction(): Promise<
  ActionResult<{
    accountName: string;
    accountEmail: string;
    seats: BringableSeat[];
  }>
> {
  const user = await getCurrentUser();
  if (!user) {
    const t = await getTranslations("serverErrors");
    return actionError(t("signedInRequired"));
  }
  return runAction("guests.listBringable", async () => ({
    accountName: user.name,
    // The reader's own: the rows found by it say which address they found.
    accountEmail: user.email,
    seats: await listBringableSeats(user.userId),
  }));
}

/**
 * Confirm: brings the ticked seats in, and says what became of each.
 *
 * Nothing is linked before this, and nothing here but what was ticked; see
 * `bringSeatsIntoAccount` for why a posted id can never reach a seat this
 * browser does not hold, or one the account's verified address does not
 * find at the moment of Confirm.
 */
export async function bringGroupsIntoAccountAction(
  groupIds: unknown,
): Promise<ActionResult<SeatClaimOutcome[]>> {
  const t = await getTranslations("serverErrors");
  const user = await getCurrentUser();
  if (!user) return actionError(t("signedInRequired"));

  const parsed = tickedSchema.safeParse(groupIds);
  if (!parsed.success) return actionError(t("malformedRequest"));

  return runAction("guests.bringIntoAccount", async () => {
    const outcomes = await bringSeatsIntoAccount(user.userId, parsed.data);
    for (const outcome of outcomes) {
      if (outcome.status === "claimed") {
        revalidatePath(`/groups/${outcome.groupId}`);
      }
    }
    revalidatePath("/dashboard");
    return outcomes;
  });
}

/**
 * "Not now": every seat stays on this device as a guest place, as before, and
 * Home stops showing the checklist first. Only the flag goes.
 */
export async function putOffBringingGroupsAction(): Promise<ActionResult> {
  return runAction("guests.putOffBringing", () => clearGuestOffer());
}
