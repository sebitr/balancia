"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import {
  actionError,
  requireGroupAccess,
  runAction,
  type ActionResult,
} from "@/lib/actions";
import { getCurrentUser } from "@/lib/security/actor";
import { AuthenticationRequiredError } from "@/lib/security/authorization";
import { resolveGuestSessions } from "@/lib/security/guest-session";
import { readGuestTokens, writeGuestSessions } from "@/modules/auth/cookies";
import {
  acceptMerge,
  confirmMerge,
  declineMerge,
  startMergeAsOwner,
  startMergeFromDevice,
  undoDeclineMerge,
  undoMerge,
  type MergeOutcome,
} from "@/modules/groups/merge";

/**
 * The screens' way into `merge.ts`, §10 of
 * `docs/design/people-across-groups.md`, board F.
 *
 * What the browser may name is ids it already holds — the group, the merge,
 * the two places an owner picked on People — and the name that stays, which
 * the server only ever honours when it is one of the two places' own names.
 * What it never names is the guest place "This is also me" folds in: that is
 * read from this browser's own guest cookie, here on the server, and the
 * account is the session's. A refusal is a `MergeError`, which `runAction`
 * turns into the board's words through `SAFE_ERRORS`.
 */

const id = z.uuid();
const keptName = z.string().trim().min(1).max(200).optional();

async function malformed<T>(): Promise<ActionResult<T>> {
  const t = await getTranslations("serverErrors");
  return actionError(t("malformedRequest"));
}

async function signedIn() {
  const user = await getCurrentUser();
  if (!user) throw new AuthenticationRequiredError();
  return user;
}

function revalidateGroup(groupId: string) {
  revalidatePath(`/groups/${groupId}`);
  revalidatePath(`/groups/${groupId}/members`);
  revalidatePath(`/groups/${groupId}/activity`);
  revalidatePath("/notifications");
  revalidatePath("/dashboard");
}

/**
 * F1 from the device: "This is also me" on the B2 row, after the preview.
 * The guest place is the one this browser's cookie holds for the group.
 */
export async function startMergeFromDeviceAction(
  groupId: string,
  name?: string,
): Promise<ActionResult<MergeOutcome>> {
  const group = id.safeParse(groupId);
  const kept = keptName.safeParse(name);
  if (!group.success || !kept.success) return malformed();
  const result = await runAction("merge.startFromDevice", async () => {
    const user = await signedIn();
    const tokens = await readGuestTokens();
    const outcome = await startMergeFromDevice(user, tokens, {
      groupId: group.data,
      keptName: kept.data,
    });
    // A finished merge retired the folded place's link and its sessions; the
    // cookie keeps only what still opens something, as Bring does.
    if (outcome.status === "done") {
      await writeGuestSessions(await resolveGuestSessions(tokens));
    }
    return outcome;
  });
  if (result.ok) revalidateGroup(group.data);
  return result;
}

/** F1 from People: an owner's "Merge with…", after the preview. */
export async function startMergeAsOwnerAction(
  groupId: string,
  placeId: string,
  otherId: string,
  name?: string,
): Promise<ActionResult<MergeOutcome>> {
  const group = id.safeParse(groupId);
  const place = id.safeParse(placeId);
  const other = id.safeParse(otherId);
  const kept = keptName.safeParse(name);
  if (!group.success || !place.success || !other.success || !kept.success)
    return malformed();
  const result = await runAction("merge.startAsOwner", async () => {
    const access = await requireGroupAccess(group.data, {
      requireActive: true,
    });
    return startMergeAsOwner(access, {
      placeId: place.data,
      otherId: other.data,
      keptName: kept.data,
    });
  });
  if (result.ok) revalidateGroup(group.data);
  return result;
}

/** F3, an owner's Merge them on a merge with a conflict. */
export async function confirmMergeAction(
  groupId: string,
  mergeId: string,
): Promise<ActionResult<MergeOutcome>> {
  const group = id.safeParse(groupId);
  const merge = id.safeParse(mergeId);
  if (!group.success || !merge.success) return malformed();
  const result = await runAction("merge.confirm", async () => {
    const access = await requireGroupAccess(group.data, {
      requireActive: true,
    });
    return confirmMerge(access, merge.data);
  });
  if (result.ok) revalidateGroup(group.data);
  return result;
}

/** F3, the account holder's Accept on a merge an owner started. */
export async function acceptMergeAction(
  groupId: string,
  mergeId: string,
  name?: string,
): Promise<ActionResult<MergeOutcome>> {
  const group = id.safeParse(groupId);
  const merge = id.safeParse(mergeId);
  const kept = keptName.safeParse(name);
  if (!group.success || !merge.success || !kept.success) return malformed();
  const result = await runAction("merge.accept", async () => {
    const user = await signedIn();
    return acceptMerge(user, merge.data, { keptName: kept.data });
  });
  if (result.ok) revalidateGroup(group.data);
  return result;
}

/** F3, Keep both: nothing moves. */
export async function declineMergeAction(
  groupId: string,
  mergeId: string,
): Promise<ActionResult> {
  const group = id.safeParse(groupId);
  const merge = id.safeParse(mergeId);
  if (!group.success || !merge.success) return malformed();
  const result = await runAction("merge.decline", async () => {
    await declineMerge(await signedIn(), merge.data);
  });
  if (result.ok) revalidatePath("/notifications");
  return result;
}

/** The Undo on Keep both's toast: the question is asked again. */
export async function undoDeclineMergeAction(
  mergeId: string,
): Promise<ActionResult> {
  const merge = id.safeParse(mergeId);
  if (!merge.success) return malformed();
  const result = await runAction("merge.undoDecline", async () => {
    await undoDeclineMerge(await signedIn(), merge.data);
  });
  if (result.ok) revalidatePath("/notifications");
  return result;
}

/**
 * F4's toast and F5's activity line: Undo, for the two who agreed.
 *
 * The merge is all it takes. Which group that is in is read from the merge,
 * for the check that the reader is in it and for the pages drawn again.
 */
export async function undoMergeAction(mergeId: string): Promise<ActionResult> {
  const merge = id.safeParse(mergeId);
  if (!merge.success) return malformed();
  return runAction("merge.undo", async () => {
    const { groupId } = await undoMerge(await signedIn(), merge.data);
    revalidateGroup(groupId);
  });
}
