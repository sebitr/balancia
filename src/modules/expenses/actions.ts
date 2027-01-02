"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getTranslations } from "next-intl/server";
import {
  actionError,
  requireGroupAccess,
  runAction,
  type ActionResult,
} from "@/lib/actions";
import { isIdempotencyKey } from "@/lib/idempotency";
import { expenseInputSchema, settlementInputSchema } from "./schemas";
import {
  createExpense,
  deleteExpense,
  restoreExpense,
  updateExpense,
} from "./service";
import {
  convertExpenseToSettlement,
  convertSettlementToExpense,
  undoConversion,
} from "./convert";
import {
  createSettlement,
  deleteSettlement,
  restoreSettlement,
  updateSettlement,
} from "@/modules/settlements/service";

/**
 * Server Actions for expenses and settlements.
 *
 * The client sends JSON (amounts as minor-unit strings) rather than raw
 * FormData because a split carries nested arrays; zod parses it before any
 * service sees it.
 */

function revalidateGroup(groupId: string): void {
  revalidatePath(`/groups/${groupId}`);
  revalidatePath(`/groups/${groupId}/expenses`);
  revalidatePath(`/groups/${groupId}/settle`);
}

/**
 * `clientKey` is the same idempotency key the offline outbox would replay
 * under, minted by the form before it decides which way to send.
 *
 * It matters most on the path that looks like it needs it least. A save that
 * goes out over a live connection can still lose its answer — the tunnel, the
 * lift, the tab closed a second too early — and the form cannot tell that from
 * a request that never arrived. Carrying the key on both paths means it does
 * not have to: it queues the entry under the key it already used, and if the
 * write did land, the replay finds it and adds nothing.
 *
 * The key is checked with the rule the API holds its header to, and refused
 * rather than dropped — see `isIdempotencyKey`.
 */
export async function createExpenseAction(
  groupId: string,
  payload: unknown,
  clientKey?: string,
): Promise<ActionResult<{ expenseId: string }>> {
  if (clientKey !== undefined && !isIdempotencyKey(clientKey)) {
    const t = await getTranslations("serverErrors");
    return actionError(t("malformedRequest"));
  }
  const parsed = expenseInputSchema.safeParse(payload);
  if (!parsed.success) {
    return actionError(parsed.error.issues[0]?.message ?? "Check the expense.");
  }

  const result = await runAction("expenses.create", async () => {
    const access = await requireGroupAccess(groupId, { requireActive: true });
    const expenseId = await createExpense(access, parsed.data, { clientKey });
    return { expenseId };
  });

  if (result.ok) revalidateGroup(groupId);
  return result;
}

/**
 * `version` is the one the edit form was opened on. Somebody else saving the
 * expense in the meantime refuses this edit with the code `editConflict`, and
 * nothing is written — see `EditConflictError`.
 *
 * A refusal like that still revalidates. The group behind the form has changed
 * whether or not this edit landed, and the re-render that revalidating ships
 * with the answer is what hands the form the entry as it now stands, ready for
 * the reader to reload.
 */
export async function updateExpenseAction(
  groupId: string,
  expenseId: string,
  payload: unknown,
  version?: string,
  clientKey?: string,
): Promise<ActionResult> {
  // The key an edit that gets no answer is queued under, as in
  // `createExpenseAction`; see `updateExpense` for what it does on arrival.
  if (clientKey !== undefined && !isIdempotencyKey(clientKey)) {
    const t = await getTranslations("serverErrors");
    return actionError(t("malformedRequest"));
  }
  const parsed = expenseInputSchema.safeParse(payload);
  if (!parsed.success) {
    return actionError(parsed.error.issues[0]?.message ?? "Check the expense.");
  }

  const result = await runAction("expenses.update", async () => {
    const access = await requireGroupAccess(groupId, { requireActive: true });
    await updateExpense(access, expenseId, parsed.data, {
      expectedVersion: version,
      clientKey,
    });
  });

  if (result.ok || result.code === "editConflict") {
    revalidateGroup(groupId);
    revalidatePath(`/groups/${groupId}/expenses/${expenseId}`);
  }
  return result;
}

export async function deleteExpenseAction(
  groupId: string,
  expenseId: string,
): Promise<ActionResult> {
  const result = await runAction("expenses.delete", async () => {
    const access = await requireGroupAccess(groupId, { requireActive: true });
    await deleteExpense(access, expenseId);
  });

  if (result.ok) revalidateGroup(groupId);
  return result;
}

/**
 * Undo for a deletion, offered by the toast the deletion raises — and, for as
 * long as the entry stays deleted, by the group's Activity screen.
 *
 * It revalidates the entry's own screen as well as the group's, because the
 * reader may already be looking at the detail page of what they just put back.
 */
export async function restoreExpenseAction(
  groupId: string,
  expenseId: string,
): Promise<ActionResult> {
  const result = await runAction("expenses.restore", async () => {
    const access = await requireGroupAccess(groupId, { requireActive: true });
    await restoreExpense(access, expenseId);
  });

  if (result.ok) {
    revalidateGroup(groupId);
    revalidatePath(`/groups/${groupId}/expenses/${expenseId}`);
  }
  return result;
}

/**
 * `clientKey` as in `createExpenseAction`. The form holds one key until a save
 * lands, so pressing again after an answer that never came back replays the
 * first attempt rather than paying twice — as does the outbox, where a
 * repayment with no answer goes under that same key. It is checked, and
 * refused, by the same rule.
 */
export async function createSettlementAction(
  groupId: string,
  payload: unknown,
  clientKey?: string,
): Promise<ActionResult<{ settlementId: string }>> {
  if (clientKey !== undefined && !isIdempotencyKey(clientKey)) {
    const t = await getTranslations("serverErrors");
    return actionError(t("malformedRequest"));
  }
  const parsed = settlementInputSchema.safeParse(payload);
  if (!parsed.success) {
    return actionError(
      parsed.error.issues[0]?.message ?? "Check the settlement.",
    );
  }

  const result = await runAction("settlements.create", async () => {
    const access = await requireGroupAccess(groupId, { requireActive: true });
    const settlementId = await createSettlement(access, parsed.data, {
      clientKey,
    });
    return { settlementId };
  });

  if (result.ok) revalidateGroup(groupId);
  return result;
}

/** The same precondition as `updateExpenseAction`, for a repayment. */
export async function updateSettlementAction(
  groupId: string,
  settlementId: string,
  payload: unknown,
  version?: string,
): Promise<ActionResult> {
  const parsed = settlementInputSchema.safeParse(payload);
  if (!parsed.success) {
    return actionError(
      parsed.error.issues[0]?.message ?? "Check the settlement.",
    );
  }

  const result = await runAction("settlements.update", async () => {
    const access = await requireGroupAccess(groupId, { requireActive: true });
    await updateSettlement(access, settlementId, parsed.data, {
      expectedVersion: version,
    });
  });

  if (result.ok || result.code === "editConflict") revalidateGroup(groupId);
  return result;
}

/**
 * Changing an entry's type across the two tables it can live in: one
 * transaction, idempotent under the form's `clientKey`. See `convert.ts`.
 * The key is held to `createExpenseAction`'s rule, and `version` is the same
 * precondition as `updateExpenseAction`'s.
 */
export async function convertExpenseToSettlementAction(
  groupId: string,
  expenseId: string,
  payload: unknown,
  clientKey?: string,
  version?: string,
): Promise<ActionResult<{ settlementId: string }>> {
  if (clientKey !== undefined && !isIdempotencyKey(clientKey)) {
    const t = await getTranslations("serverErrors");
    return actionError(t("malformedRequest"));
  }
  const parsed = settlementInputSchema.safeParse(payload);
  if (!parsed.success) {
    return actionError(
      parsed.error.issues[0]?.message ?? "Check the settlement.",
    );
  }

  const result = await runAction("expenses.convertToSettlement", async () => {
    const access = await requireGroupAccess(groupId, { requireActive: true });
    const settlementId = await convertExpenseToSettlement(
      access,
      expenseId,
      parsed.data,
      { clientKey, expectedVersion: version },
    );
    return { settlementId };
  });

  if (result.ok || result.code === "editConflict") {
    revalidateGroup(groupId);
    revalidatePath(`/groups/${groupId}/expenses/${expenseId}`);
  }
  return result;
}

/** The same move in reverse: a repayment that was really a purchase. */
export async function convertSettlementToExpenseAction(
  groupId: string,
  settlementId: string,
  payload: unknown,
  clientKey?: string,
  version?: string,
): Promise<ActionResult<{ expenseId: string }>> {
  if (clientKey !== undefined && !isIdempotencyKey(clientKey)) {
    const t = await getTranslations("serverErrors");
    return actionError(t("malformedRequest"));
  }
  const parsed = expenseInputSchema.safeParse(payload);
  if (!parsed.success) {
    return actionError(parsed.error.issues[0]?.message ?? "Check the expense.");
  }

  const result = await runAction("settlements.convertToExpense", async () => {
    const access = await requireGroupAccess(groupId, { requireActive: true });
    const expenseId = await convertSettlementToExpense(
      access,
      settlementId,
      parsed.data,
      { clientKey, expectedVersion: version },
    );
    return { expenseId };
  });

  if (result.ok || result.code === "editConflict") {
    revalidateGroup(groupId);
    revalidatePath(`/groups/${groupId}/settlements/${settlementId}`);
  }
  return result;
}

export async function deleteSettlementAction(
  groupId: string,
  settlementId: string,
): Promise<ActionResult> {
  const result = await runAction("settlements.delete", async () => {
    const access = await requireGroupAccess(groupId, { requireActive: true });
    await deleteSettlement(access, settlementId);
  });

  if (result.ok) revalidateGroup(groupId);
  return result;
}

const originalSchema = z.object({
  kind: z.enum(["expense", "settlement"]),
  id: z.uuid(),
});

/**
 * Takes a change of type back, from its line in Activity; see
 * `undoConversion`. `original` is the entry as it was before the change.
 */
export async function undoConversionAction(
  groupId: string,
  original: { kind: "expense" | "settlement"; id: string },
): Promise<ActionResult> {
  const parsed = originalSchema.safeParse(original);
  if (!parsed.success) {
    const t = await getTranslations("serverErrors");
    return actionError(t("malformedRequest"));
  }

  const result = await runAction("expenses.undoConversion", async () => {
    const access = await requireGroupAccess(groupId, { requireActive: true });
    await undoConversion(access, parsed.data);
  });

  if (result.ok) revalidateGroup(groupId);
  return result;
}

/** Undo for a deletion — see `restoreExpenseAction`. */
export async function restoreSettlementAction(
  groupId: string,
  settlementId: string,
): Promise<ActionResult> {
  const result = await runAction("settlements.restore", async () => {
    const access = await requireGroupAccess(groupId, { requireActive: true });
    await restoreSettlement(access, settlementId);
  });

  if (result.ok) {
    revalidateGroup(groupId);
    revalidatePath(`/groups/${groupId}/settlements/${settlementId}`);
  }
  return result;
}
