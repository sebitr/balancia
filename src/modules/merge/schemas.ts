import { z } from "zod";

/** The name that stays, which the server honours only when it is one of the two. */
export const keptNameSchema = z.string().trim().min(1).max(200).optional();

/** An owner's "Merge with…", as a client sends it. */
export const mergeStartSchema = z.object({
  placeId: z.uuid(),
  otherId: z.uuid(),
  name: keptNameSchema,
});

/** Every answer there is to a merge, waiting or done. */
export const mergeAnswerSchema = z.object({
  answer: z.enum(["confirm", "accept", "decline", "undoDecline", "undo"]),
  name: keptNameSchema,
});
