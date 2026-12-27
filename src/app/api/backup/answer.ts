import "server-only";
import { revalidatePath } from "next/cache";
import { answerAsUser } from "@/app/api/answer";
import { noStore } from "@/app/api/mobile";
import type { UserActor } from "@/lib/security/authorization";
import { BackupError } from "@/modules/backup/errors";
import { BackupInputError } from "@/modules/backup/service";

type Question<T> = Parameters<typeof answerAsUser<T>>[1] & {
  /** For a request that changes something the settings screens show. */
  readonly changes?: boolean;
};

/**
 * One question about the reader's own backups.
 *
 * A refusal is a 422 with a code and no sentence, as the web's actions answer
 * (`modules/backup/actions.ts`): a full Dropbox or a mistyped password is an
 * ordinary outcome, and the screen has the words for it. `detail` is only what
 * Balancia can say itself, never what a storage server wrote.
 */
export async function answerBackup<T = undefined>(
  request: Request,
  { changes = false, ...question }: Question<T>,
  run: (user: UserActor, input: T) => Promise<unknown>,
): Promise<Response> {
  return answerAsUser<T>(request, question, async (user, input) => {
    try {
      const result = await run(user, input);
      if (changes) {
        revalidatePath("/settings");
        revalidatePath("/settings/backup");
      }
      return result;
    } catch (error) {
      if (error instanceof BackupError) {
        return refusal(error.code, error.detail);
      }
      if (error instanceof BackupInputError) return refusal(error.code);
      throw error;
    }
  });
}

export function refusal(code: string, detail = ""): Response {
  return noStore({ code, detail }, { status: 422 });
}
