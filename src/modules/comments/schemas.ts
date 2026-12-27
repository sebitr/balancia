import { z } from "zod";
import { REACTIONS } from "./reactions";
import { KEPT_LENGTH } from "./types";

/**
 * What writing about an entry sends, for the Server Actions and the mobile
 * routes alike. Which entry and which comment are added by each of the two:
 * an action is given them, a route has them in its path.
 */

const body = z
  .string()
  .trim()
  .min(1, "Write something first.")
  .max(KEPT_LENGTH, "This comment is too long.");

export const newCommentSchema = z.object({
  /** Made by the sender, so that sending again adds nothing. */
  id: z.uuid(),
  body,
  replyToId: z.uuid().optional(),
});

export const commentEditSchema = z.object({ body });

export const reactionSchema = z.object({
  emoji: z.enum(REACTIONS, "Unknown reaction."),
  on: z.boolean(),
});
