import { z } from "zod";
import { answerBackup } from "@/app/api/backup/answer";
import { trackRoute } from "@/lib/metrics/http";
import { estimateReceipts } from "@/modules/backup/receipts";
import { groupIdsSchema } from "@/modules/backup/schemas";

const ROUTE = "/api/backup/receipts-estimate";
const schema = z.object({ excludedGroupIds: groupIdsSchema });

/**
 * What switching receipts on would send, for the groups as they are ticked. A
 * POST because five hundred ids do not fit in an address; it changes nothing.
 */
export async function POST(request: Request) {
  return trackRoute(ROUTE, "POST", () =>
    answerBackup(
      request,
      { route: ROUTE, method: "POST", schema },
      (user, { excludedGroupIds }) =>
        estimateReceipts(user.userId, { excluding: excludedGroupIds }),
    ),
  );
}
