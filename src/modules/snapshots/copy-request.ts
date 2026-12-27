import "server-only";
import type { GroupAccess, UserActor } from "@/lib/security/authorization";
import { consumeRateLimit, RateLimitedError } from "@/lib/security/rate-limit";
import {
  copyFromVersion,
  previewCopyFromVersion,
  type VersionCopyPreview,
} from "./copy";
import {
  copyFromDeletedVersion,
  previewCopyFromDeletedVersion,
} from "./deleted";

/**
 * A copy of an earlier version as a client asks for one and is answered: the
 * sheet on the web and the app's, for a live group and for a deleted one.
 *
 * A refusal is answered by its code, for the client to say in the reader's
 * language. Not in `actions.ts`, because every export of a `"use server"`
 * module is a callable endpoint and these take whoever is asking as given.
 */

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

export interface CopyRefused {
  readonly ok: false;
  readonly code: CopyRefusalCode;
}

export type CopyPreviewAnswer = CopyPreviewView | CopyRefused;

export type CopyAnswer =
  | { readonly ok: true; readonly groupId: string; readonly asked: number }
  | CopyRefused;

/** Who the reader is in the copy, and what it is called. */
export interface CopyChoices {
  readonly you: string;
  readonly name: string;
}

/** The numbers a client is shown, and the code of a refusal without its detail. */
function answerPreview(
  preview: VersionCopyPreview | CopyRefused,
): CopyPreviewAnswer {
  if (!preview.ok) return { ok: false, code: preview.code };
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
  };
}

/**
 * The same allowance as a copy from a backup: a handful an hour is a person
 * getting back what they lost, and more is not. One restorer, one limit.
 */
async function spendCopyAllowance(userId: string): Promise<void> {
  const limit = await consumeRateLimit("groupRestore", userId);
  if (!limit.allowed) throw new RateLimitedError(limit.retryAfterSeconds);
}

/** What a copy of this version would bring back, and who would be asked. */
export async function previewVersionCopy(
  access: GroupAccess,
  versionId: string,
): Promise<CopyPreviewAnswer> {
  return answerPreview(await previewCopyFromVersion(access, versionId));
}

/** Makes the copy, asks the members still in the group, and says where it is. */
export async function copyVersion(
  access: GroupAccess,
  versionId: string,
  choices: CopyChoices,
): Promise<CopyAnswer> {
  if (access.actor.kind === "user") {
    await spendCopyAllowance(access.actor.userId);
  }
  const made = await copyFromVersion(access, versionId, choices);
  return made.ok
    ? { ok: true, groupId: made.groupId, asked: made.asked }
    : { ok: false, code: made.code };
}

/**
 * What a new group made from a version of a group this account deleted would
 * bring back. `gone` for a deleted group that is not this account's, as for
 * one that is not there.
 */
export async function previewDeletedVersionCopy(
  user: UserActor,
  deletedGroupId: string,
  versionId: string,
): Promise<CopyPreviewAnswer> {
  return answerPreview(
    await previewCopyFromDeletedVersion(user, deletedGroupId, versionId),
  );
}

/** The new group, made from a deleted group's version. It asks nobody. */
export async function copyDeletedVersion(
  user: UserActor,
  deletedGroupId: string,
  versionId: string,
  choices: CopyChoices,
): Promise<CopyAnswer> {
  await spendCopyAllowance(user.userId);
  const made = await copyFromDeletedVersion(
    user,
    deletedGroupId,
    versionId,
    choices,
  );
  return made.ok
    ? { ok: true, groupId: made.groupId, asked: 0 }
    : { ok: false, code: made.code };
}
