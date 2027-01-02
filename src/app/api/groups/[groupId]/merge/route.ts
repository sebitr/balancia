import { revalidatePath } from "next/cache";
import { answerInGroup } from "@/app/api/answer";
import { trackRoute } from "@/lib/metrics/http";
import { requirePermission } from "@/lib/security/authorization";
import { knowsAdjustments, previewFor } from "@/modules/expenses/split-compat";
import { previewMerge, startMergeAsOwner } from "@/modules/groups/merge";
import { mergedGroupPaths } from "@/modules/merge/paths";
import { mergeStartSchema } from "@/modules/merge/schemas";

const ROUTE = "/api/groups/[groupId]/merge";
type Context = RouteContext<"/api/groups/[groupId]/merge">;

/**
 * What merging two places would move, before anything does: `?place=&with=`,
 * two of the group's participants in either order. An owner's to ask, as the
 * web's page is.
 */
export async function GET(request: Request, context: Context) {
  return trackRoute(ROUTE, "GET", async () => {
    const query = new URL(request.url).searchParams;
    const ids = {
      ...(await context.params),
      place: query.get("place") ?? "",
      with: query.get("with") ?? "",
    };
    return answerInGroup(
      request,
      { route: ROUTE, method: "GET", ids },
      async (access) => {
        requirePermission(access, "removeParticipants");
        const preview = await previewMerge(access, {
          placeId: ids.place,
          otherId: ids.with,
        });
        return { preview: previewFor(preview, knowsAdjustments(request)) };
      },
    );
  });
}

/** Merges them, or asks the account whose place it is. */
export async function POST(request: Request, context: Context) {
  return trackRoute(ROUTE, "POST", async () => {
    const ids = await context.params;
    return answerInGroup(
      request,
      {
        route: ROUTE,
        method: "POST",
        ids,
        requireActive: true,
        schema: mergeStartSchema,
      },
      async (access, { placeId, otherId, name }) => {
        const outcome = await startMergeAsOwner(access, {
          placeId,
          otherId,
          keptName: name,
        });
        mergedGroupPaths(ids.groupId).forEach((path) => revalidatePath(path));
        return outcome;
      },
    );
  });
}
