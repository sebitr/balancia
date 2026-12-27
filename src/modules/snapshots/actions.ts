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
import {
  copyDeletedVersion,
  copyVersion,
  previewDeletedVersionCopy,
  previewVersionCopy,
  type CopyAnswer,
  type CopyChoices,
  type CopyPreviewAnswer,
} from "./copy-request";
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

/** What the sheet sent, with anything that is not text read as nothing. */
function choicesOf(answers: { you: string; name: string }): CopyChoices {
  return {
    you: typeof answers?.you === "string" ? answers.you : "",
    name: typeof answers?.name === "string" ? answers.name : "",
  };
}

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
    return previewVersionCopy(access, versionId);
  });
}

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
    return copyVersion(access, versionId, choicesOf(answers));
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
    return previewDeletedVersionCopy(user, deletedGroupId, versionId);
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
    return copyDeletedVersion(
      user,
      deletedGroupId,
      versionId,
      choicesOf(answers),
    );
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
