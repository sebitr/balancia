import { answerBackup } from "@/app/api/backup/answer";
import { invalidInput } from "@/app/api/mobile";
import { trackRoute } from "@/lib/metrics/http";
import { previewCount } from "@/modules/backup/requests";
import { keepLastSchema } from "@/modules/backup/schemas";

const ROUTE = "/api/backup/destinations/[id]/retention";

/** `?keep=N`: how many backups going back to a count of N would delete. */
export async function GET(
  request: Request,
  context: RouteContext<"/api/backup/destinations/[id]/retention">,
) {
  return trackRoute(ROUTE, "GET", async () => {
    const ids = await context.params;
    return answerBackup(
      request,
      { route: ROUTE, method: "GET", ids },
      async (user) => {
        const asked = new URL(request.url).searchParams.get("keep");
        const keep = keepLastSchema.safeParse(Number(asked ?? Number.NaN));
        if (!keep.success) return invalidInput(keep.error);
        return previewCount(user.userId, ids.id, keep.data);
      },
    );
  });
}
