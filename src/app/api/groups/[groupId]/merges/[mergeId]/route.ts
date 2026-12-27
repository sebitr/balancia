import type { z } from "zod";
import { revalidatePath } from "next/cache";
import { answerAsUser } from "@/app/api/answer";
import { trackRoute } from "@/lib/metrics/http";
import { authorizeGroup, type UserActor } from "@/lib/security/authorization";
import {
  acceptMerge,
  confirmMerge,
  declineMerge,
  undoDeclineMerge,
  undoMerge,
} from "@/modules/groups/merge";
import { mergedGroupPaths } from "@/modules/merge/paths";
import { mergeAnswerSchema } from "@/modules/merge/schemas";

const ROUTE = "/api/groups/[groupId]/merges/[mergeId]";

/**
 * One answer to a merge: `confirm` is an owner's, `accept` the account
 * holder's, `decline` ("Keep both") either's, and each of the last two can be
 * taken back. Whose it is to give is read from the merge, not from the path.
 */
export async function POST(
  request: Request,
  context: RouteContext<"/api/groups/[groupId]/merges/[mergeId]">,
) {
  return trackRoute(ROUTE, "POST", async () => {
    const ids = await context.params;
    return answerAsUser(
      request,
      { route: ROUTE, method: "POST", ids, schema: mergeAnswerSchema },
      (user, input) => respond(user, ids, input),
    );
  });
}

async function respond(
  user: UserActor,
  { groupId, mergeId }: { groupId: string; mergeId: string },
  { answer, name }: z.infer<typeof mergeAnswerSchema>,
) {
  switch (answer) {
    case "confirm": {
      const access = await authorizeGroup(user, groupId, {
        requireActive: true,
      });
      const outcome = await confirmMerge(access, mergeId);
      mergedGroupPaths(groupId).forEach((path) => revalidatePath(path));
      return outcome;
    }
    case "accept": {
      const outcome = await acceptMerge(user, mergeId, { keptName: name });
      mergedGroupPaths(groupId).forEach((path) => revalidatePath(path));
      return outcome;
    }
    case "decline":
      await declineMerge(user, mergeId);
      revalidatePath("/notifications");
      return { ok: true };
    case "undoDecline":
      await undoDeclineMerge(user, mergeId);
      revalidatePath("/notifications");
      return { ok: true };
    case "undo": {
      const undone = await undoMerge(user, mergeId);
      mergedGroupPaths(undone.groupId).forEach((path) => revalidatePath(path));
      return { ok: true };
    }
  }
}
