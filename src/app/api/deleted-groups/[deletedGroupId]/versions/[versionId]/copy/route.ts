import { revalidatePath } from "next/cache";
import { answerAsUser } from "@/app/api/answer";
import {
  copyChoicesSchema,
  copyMadeAnswer,
  copyPreviewAnswer,
} from "@/app/api/versions";
import { trackRoute } from "@/lib/metrics/http";
import {
  copyDeletedVersion,
  previewDeletedVersionCopy,
} from "@/modules/snapshots/copy-request";

const ROUTE = "/api/deleted-groups/[deletedGroupId]/versions/[versionId]/copy";
type Context =
  RouteContext<"/api/deleted-groups/[deletedGroupId]/versions/[versionId]/copy">;

/** What a new group made from this day would bring back. */
export async function GET(request: Request, context: Context) {
  return trackRoute(ROUTE, "GET", async () => {
    const ids = await context.params;
    return answerAsUser(
      request,
      { route: ROUTE, method: "GET", ids },
      async (user) =>
        copyPreviewAnswer(
          await previewDeletedVersionCopy(
            user,
            ids.deletedGroupId,
            ids.versionId,
          ),
        ),
    );
  });
}

/** Makes it. Nobody is asked in, and the deleted group is held as before. */
export async function POST(request: Request, context: Context) {
  return trackRoute(ROUTE, "POST", async () => {
    const ids = await context.params;
    return answerAsUser(
      request,
      {
        route: ROUTE,
        method: "POST",
        ids,
        schema: copyChoicesSchema,
        status: 201,
      },
      async (user, choices) => {
        const made = await copyDeletedVersion(
          user,
          ids.deletedGroupId,
          ids.versionId,
          choices,
        );
        if (made.ok) revalidatePath("/dashboard");
        return copyMadeAnswer(made);
      },
    );
  });
}
