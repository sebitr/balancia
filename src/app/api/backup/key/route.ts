import { z } from "zod";
import { answerBackup } from "@/app/api/backup/answer";
import { trackRoute } from "@/lib/metrics/http";
import { recipientSchema } from "@/modules/backup/schemas";
import { saveBackupKey } from "@/modules/backup/service";

const ROUTE = "/api/backup/key";
const schema = z.object({ recipient: recipientSchema });

/**
 * The public half of a recovery key made on the device. The private half is no
 * part of this request, and the service refuses one sent in its place.
 */
export async function PUT(request: Request) {
  return trackRoute(ROUTE, "PUT", () =>
    answerBackup(
      request,
      { route: ROUTE, method: "PUT", schema, changes: true },
      async (user, { recipient }) => {
        const { fingerprint } = await saveBackupKey(user.userId, recipient);
        return { fingerprint };
      },
    ),
  );
}
