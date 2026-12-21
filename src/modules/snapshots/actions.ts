"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  requireGroupAccess,
  runAction,
  type ActionResult,
} from "@/lib/actions";
import { getCurrentUser } from "@/lib/security/actor";
import { requireInstanceAdmin } from "@/lib/security/admin";
import { AuthenticationRequiredError } from "@/lib/security/authorization";
import { consumeRateLimit, RateLimitedError } from "@/lib/security/rate-limit";
import { copyFromVersion, previewCopyFromVersion } from "./copy";
import {
  copyFromDeletedVersion,
  previewCopyFromDeletedVersion,
} from "./deleted";
import { setGroupSnapshotsEnabled } from "./settings";

/**
 * The writes behind the earlier versions of a group (frames S2–S3), the
 * copies made from a deleted group's (T2), and the administrator's switch.
 *
 * Each resolves its caller itself — a Server Action is an endpoint whether or
 * not a button for it is drawn — and answers a refusal by its code, for the
 * screen to say in the reader's language. Nothing here reaches an assistant:
 * a copy makes a group and asks people into it, which is a person's decision
 * on the sheet where they can see what comes back (§4.4).
 */

const idSchema = z.guid();

/** The sheet's own refusals, as codes the screen words. */
export type CopyRefusalCode =
  | "gone"
  | "not-an-export"
  | "too-new"
  | "invalid"
  | "unknown-place"
  | "invalid-name"
  | "failed";

export interface CopyPreviewView {
  readonly ok: true;
  readonly groupName: string;
  readonly coversDay: string;
  readonly entryCount: number;
  readonly peopleCount: number;
  readonly receipts: { readonly total: number; readonly available: number };
  readonly recurring: number;
  readonly recurringSkipped: number;
  readonly you: { readonly id: string; readonly displayName: string } | null;
  readonly places: readonly {
    readonly id: string;
    readonly displayName: string;
  }[];
  readonly asked: readonly {
    readonly id: string;
    readonly displayName: string;
  }[];
}

export type CopyPreviewAnswer =
  CopyPreviewView | { readonly ok: false; readonly code: CopyRefusalCode };

/** What a copy of this version would bring back, and who would be asked. Writes nothing. */
export async function previewVersionCopyAction(
  groupId: string,
  versionId: string,
): Promise<ActionResult<CopyPreviewAnswer>> {
  return runAction("snapshots.previewCopy", async () => {
    if (!idSchema.safeParse(versionId).success) {
      return { ok: false, code: "gone" } as const;
    }
    const access = await requireGroupAccess(groupId);
    const preview = await previewCopyFromVersion(access, versionId);
    if (!preview.ok) return { ok: false, code: preview.code } as const;
    return {
      ok: true,
      groupName: preview.groupName,
      coversDay: preview.coversDay,
      entryCount: preview.entryCount,
      peopleCount: preview.peopleCount,
      receipts: preview.receipts,
      recurring: preview.recurring,
      recurringSkipped: preview.recurringSkipped,
      you: preview.you,
      places: preview.places,
      asked: preview.asked,
    } as const;
  });
}

export type CopyAnswer =
  | { readonly ok: true; readonly groupId: string; readonly asked: number }
  | { readonly ok: false; readonly code: CopyRefusalCode };

/** Makes the copy, asks the members still in the group, and says where it is. */
export async function copyVersionAction(
  groupId: string,
  versionId: string,
  answers: { you: string; name: string },
): Promise<ActionResult<CopyAnswer>> {
  const result = await runAction("snapshots.copy", async () => {
    if (!idSchema.safeParse(versionId).success) {
      return { ok: false, code: "gone" } as const;
    }
    const access = await requireGroupAccess(groupId);
    if (access.actor.kind === "user") {
      // The same allowance as a copy from a backup: a handful an hour is a
      // person getting back what they lost, and more is not.
      const limit = await consumeRateLimit("groupRestore", access.actor.userId);
      if (!limit.allowed) throw new RateLimitedError(limit.retryAfterSeconds);
    }
    const made = await copyFromVersion(access, versionId, {
      you: typeof answers?.you === "string" ? answers.you : "",
      name: typeof answers?.name === "string" ? answers.name : "",
    });
    if (!made.ok) return { ok: false, code: made.code } as const;
    return { ok: true, groupId: made.groupId, asked: made.asked } as const;
  });
  if (result.ok && result.data?.ok) {
    revalidatePath(`/groups/${groupId}/activity`);
    revalidatePath(`/groups/${groupId}`);
    revalidatePath("/dashboard");
  }
  return result;
}

/**
 * Frame T2's preview: what a new group made from a version of a group this
 * account deleted would bring back. Writes nothing. Answers `gone` for a
 * deleted group that is not this account's, as for one that is not there.
 */
export async function previewDeletedVersionCopyAction(
  deletedGroupId: string,
  versionId: string,
): Promise<ActionResult<CopyPreviewAnswer>> {
  return runAction("snapshots.previewDeletedCopy", async () => {
    if (
      !idSchema.safeParse(deletedGroupId).success ||
      !idSchema.safeParse(versionId).success
    ) {
      return { ok: false, code: "gone" } as const;
    }
    const user = await getCurrentUser();
    if (!user) throw new AuthenticationRequiredError();
    const preview = await previewCopyFromDeletedVersion(
      user,
      deletedGroupId,
      versionId,
    );
    if (!preview.ok) return { ok: false, code: preview.code } as const;
    return {
      ok: true,
      groupName: preview.groupName,
      coversDay: preview.coversDay,
      entryCount: preview.entryCount,
      peopleCount: preview.peopleCount,
      receipts: preview.receipts,
      recurring: preview.recurring,
      recurringSkipped: preview.recurringSkipped,
      you: preview.you,
      places: preview.places,
      asked: preview.asked,
    } as const;
  });
}

/** Frame T2's confirm: the new group, made from a deleted group's version. */
export async function copyDeletedVersionAction(
  deletedGroupId: string,
  versionId: string,
  answers: { you: string; name: string },
): Promise<ActionResult<CopyAnswer>> {
  const result = await runAction("snapshots.copyDeleted", async () => {
    if (
      !idSchema.safeParse(deletedGroupId).success ||
      !idSchema.safeParse(versionId).success
    ) {
      return { ok: false, code: "gone" } as const;
    }
    const user = await getCurrentUser();
    if (!user) throw new AuthenticationRequiredError();
    // The same allowance as every other copy: one restorer, one limit.
    const limit = await consumeRateLimit("groupRestore", user.userId);
    if (!limit.allowed) throw new RateLimitedError(limit.retryAfterSeconds);
    const made = await copyFromDeletedVersion(user, deletedGroupId, versionId, {
      you: typeof answers?.you === "string" ? answers.you : "",
      name: typeof answers?.name === "string" ? answers.name : "",
    });
    if (!made.ok) return { ok: false, code: made.code } as const;
    return { ok: true, groupId: made.groupId, asked: 0 } as const;
  });
  if (result.ok && result.data?.ok) revalidatePath("/dashboard");
  return result;
}

/** The administrator's switch. Silent on success, like every switch. */
export async function setGroupSnapshotsAction(
  enabled: boolean,
): Promise<ActionResult> {
  return runAction("snapshots.setEnabled", async () => {
    await requireInstanceAdmin();
    await setGroupSnapshotsEnabled(enabled === true);
    revalidatePath("/settings/admin");
  });
}
