import { revalidatePath } from "next/cache";
import { answerAsUser } from "@/app/api/answer";
import { noStore } from "@/app/api/mobile";
import { trackRoute } from "@/lib/metrics/http";
import { describeError, describeIssue } from "@/lib/server-errors";
import {
  ownPasswordSchema,
  saveOwnPassword,
} from "@/modules/auth/own-password";
import { AuthError } from "@/modules/auth/service";

const ROUTE = "/api/profile/password";

/**
 * Changes the account's password, or sets its first when no `currentPassword`
 * is sent. This session stays; every other one ends.
 *
 * A wrong current password is a 422 with its code and not the 401 an AuthError
 * usually is: the reader is signed in, and a client that takes a 401 to mean
 * otherwise would sign them out over a typing mistake.
 */
export async function PUT(request: Request) {
  return trackRoute(ROUTE, "PUT", () =>
    answerAsUser(
      request,
      {
        route: ROUTE,
        method: "PUT",
        schema: ownPasswordSchema,
        describeIssue,
      },
      async (user, input) => {
        try {
          await saveOwnPassword(user.userId, input);
        } catch (error) {
          if (!(error instanceof AuthError)) throw error;
          return noStore(
            { error: await describeError(error), code: error.code },
            { status: 422 },
          );
        }
        revalidatePath("/settings/security");
        return { ok: true };
      },
    ),
  );
}
