"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  requireGroupAccess,
  runAction,
  type ActionResult,
} from "@/lib/actions";
import { AuthorizationError } from "@/lib/security/authorization";
import { removeExpenseReceipt } from "./service";

const uuid = z.uuid();

/**
 * Server Actions for receipts already on an expense.
 *
 * Uploading is not here: it goes over `POST /api/.../receipts` so the form can
 * send a file as it is chosen, and so the offline queue and the mobile API
 * share one path.
 */

/**
 * Takes one receipt off the expense the reader is looking at.
 *
 * `requireActive` as for every other write: an archived group is read-only,
 * and a receipt is part of what it keeps. Authorization is the service's —
 * the same `authorizeGroup` the download route runs, then the permission to
 * edit the entry — and the receipt is looked up under this expense, so an id
 * taken from another entry does not resolve.
 *
 * The entry's own screen is revalidated as well as the group's: it is the one
 * the reader is on, and it is listing a file that is no longer there.
 */
export async function removeReceiptAction(
  groupId: string,
  expenseId: string,
  attachmentId: string,
): Promise<ActionResult> {
  const result = await runAction("attachments.remove", async () => {
    // Before any query: PostgreSQL throws on a malformed UUID, which would
    // answer "something went wrong" for what is only a receipt that is not there.
    if (
      !uuid.safeParse(expenseId).success ||
      !uuid.safeParse(attachmentId).success
    ) {
      throw new AuthorizationError(
        "That receipt is not part of this expense.",
        "notInGroup",
      );
    }
    const access = await requireGroupAccess(groupId, { requireActive: true });
    await removeExpenseReceipt(access, expenseId, attachmentId);
  });

  if (result.ok) {
    revalidatePath(`/groups/${groupId}/expenses/${expenseId}`);
    revalidatePath(`/groups/${groupId}/activity`);
  }
  return result;
}
