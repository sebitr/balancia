import { answerAsUser } from "@/app/api/answer";
import { trackRoute } from "@/lib/metrics/http";
import { knowsAdjustments, previewFor } from "@/modules/expenses/split-compat";
import { listWaitingMerges } from "@/modules/groups/merge";
import { describeWaitingMerge } from "@/modules/merge/waiting";

const ROUTE = "/api/merges";

/**
 * Every merge waiting for the reader's answer, with what it would move: the
 * cards the web draws above its inbox.
 */
export async function GET(request: Request) {
  return trackRoute(ROUTE, "GET", () =>
    answerAsUser(request, { route: ROUTE, method: "GET" }, async (user) => {
      const waiting = await listWaitingMerges(user.userId);
      const described = await Promise.all(
        waiting.map((merge) => describeWaitingMerge(user, merge)),
      );
      return {
        merges: described.map(({ merge, you, preview, refusal }) => ({
          ...merge,
          createdAt: merge.createdAt.toISOString(),
          you,
          preview: preview && previewFor(preview, knowsAdjustments(request)),
          refusal,
        })),
      };
    }),
  );
}
