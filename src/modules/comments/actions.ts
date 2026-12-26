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
import type { GroupAccess } from "@/lib/security/authorization";
import { REACTIONS } from "./reactions";
import {
  addComment,
  deleteComment,
  editComment,
  listComments,
  markCommentsSeen,
  restoreComment,
  setReaction,
} from "./service";
import { KEPT_LENGTH, type CommentView } from "./types";

/**
 * Writing about an entry. Every one of these answers with the comments as they
 * stand afterwards, so the page shows what the server kept, and what somebody
 * else wrote in the meantime along with it.
 *
 * Writing revalidates nothing: the comments are on one screen, which has just
 * been given them.
 */

const at = { groupId: z.uuid(), expenseId: z.uuid() };
const body = z.string().trim().min(1).max(KEPT_LENGTH);

const addSchema = z.object({
  ...at,
  id: z.uuid(),
  body,
  replyToId: z.uuid().optional(),
});
const editSchema = z.object({ ...at, commentId: z.uuid(), body });
const oneSchema = z.object({ ...at, commentId: z.uuid() });
const reactSchema = z.object({
  ...at,
  commentId: z.uuid(),
  emoji: z.enum(REACTIONS),
  on: z.boolean(),
});
const entrySchema = z.object(at);

async function change<
  T extends { readonly groupId: string; readonly expenseId: string },
>(
  name: string,
  schema: z.ZodType<T>,
  input: unknown,
  write: (access: GroupAccess, input: T) => Promise<void>,
): Promise<ActionResult<CommentView[]>> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const t = await getTranslations("serverErrors");
    return actionError(t("malformedRequest"));
  }
  return runAction(name, async () => {
    const access = await requireGroupAccess(parsed.data.groupId, {
      requireActive: true,
    });
    await write(access, parsed.data);
    return listComments(access, parsed.data.expenseId);
  });
}

export async function addCommentAction(input: z.input<typeof addSchema>) {
  return change("comments.add", addSchema, input, (access, data) =>
    addComment(access, data.expenseId, data),
  );
}

export async function editCommentAction(input: z.input<typeof editSchema>) {
  return change("comments.edit", editSchema, input, (access, data) =>
    editComment(access, data.commentId, data.body),
  );
}

export async function deleteCommentAction(input: z.input<typeof oneSchema>) {
  return change("comments.delete", oneSchema, input, (access, data) =>
    deleteComment(access, data.commentId),
  );
}

export async function restoreCommentAction(input: z.input<typeof oneSchema>) {
  return change("comments.restore", oneSchema, input, (access, data) =>
    restoreComment(access, data.commentId),
  );
}

export async function reactAction(input: z.input<typeof reactSchema>) {
  return change("comments.react", reactSchema, input, (access, data) =>
    setReaction(access, data.commentId, data),
  );
}

/** Said by the entry's page once its comments are on screen. */
export async function markCommentsSeenAction(
  input: z.input<typeof entrySchema>,
): Promise<ActionResult> {
  const parsed = entrySchema.safeParse(input);
  if (!parsed.success) {
    const t = await getTranslations("serverErrors");
    return actionError(t("malformedRequest"));
  }
  return runAction("comments.seen", async () => {
    const access = await requireGroupAccess(parsed.data.groupId);
    const seen = await markCommentsSeen(access, parsed.data.expenseId);
    // The bell over the page still counts them.
    if (seen > 0) revalidatePath("/notifications");
  });
}
