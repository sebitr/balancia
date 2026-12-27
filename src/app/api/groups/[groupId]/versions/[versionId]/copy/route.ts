import { revalidatePath } from "next/cache";
import { answerInGroup } from "@/app/api/answer";
import {
  copyChoicesSchema,
  copyMadeAnswer,
  copyPreviewAnswer,
} from "@/app/api/versions";
import { trackRoute } from "@/lib/metrics/http";
import {
  copyVersion,
  previewVersionCopy,
} from "@/modules/snapshots/copy-request";

const ROUTE = "/api/groups/[groupId]/versions/[versionId]/copy";
type Context = RouteContext<"/api/groups/[groupId]/versions/[versionId]/copy">;

/** What a copy would bring back, and who would be asked into it. */
export async function GET(request: Request, context: Context) {
  return trackRoute(ROUTE, "GET", async () => {
    const ids = await context.params;
    return answerInGroup(
      request,
      { route: ROUTE, method: "GET", ids },
      async (access) =>
        copyPreviewAnswer(await previewVersionCopy(access, ids.versionId)),
    );
  });
}

/** Makes it: a new group, and the original is left as it is. */
export async function POST(request: Request, context: Context) {
  return trackRoute(ROUTE, "POST", async () => {
    const ids = await context.params;
    return answerInGroup(
      request,
      {
        route: ROUTE,
        method: "POST",
        ids,
        schema: copyChoicesSchema,
        status: 201,
      },
      async (access, choices) => {
        const made = await copyVersion(access, ids.versionId, choices);
        if (made.ok) {
          revalidatePath(`/groups/${ids.groupId}/activity`);
          revalidatePath(`/groups/${ids.groupId}`);
          revalidatePath("/dashboard");
        }
        return copyMadeAnswer(made);
      },
    );
  });
}
