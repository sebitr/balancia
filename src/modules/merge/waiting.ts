import "server-only";
import { getTranslations } from "next-intl/server";
import { describeError } from "@/lib/server-errors";
import { authorizeGroup, type UserActor } from "@/lib/security/authorization";
import {
  MergeError,
  previewMerge,
  type MergePreview,
  type WaitingMerge,
} from "@/modules/groups/merge";

/** A merge waiting for the reader, with what they need to answer it. */
export interface MergeToAnswer {
  readonly merge: WaitingMerge;
  /** The reader's own place in the group. */
  readonly you: string | null;
  readonly preview: MergePreview | null;
  /**
   * Why there is no preview, in the reader's language: a place gone since it
   * was asked, say. The question can still be answered with Keep both.
   */
  readonly refusal: string | null;
}

export async function describeWaitingMerge(
  user: UserActor,
  merge: WaitingMerge,
): Promise<MergeToAnswer> {
  let you: string | null = null;
  try {
    const access = await authorizeGroup(user, merge.groupId);
    you = access.participantId;
    const preview = await previewMerge(access, {
      placeId: merge.keptId,
      otherId: merge.mergedId,
    });
    return { merge, you, preview, refusal: null };
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    const refusal =
      error instanceof MergeError
        ? await describeError(error)
        : (await getTranslations("mergePlaces"))("failed");
    return { merge, you, preview: null, refusal };
  }
}
