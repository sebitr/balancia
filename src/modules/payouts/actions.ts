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
import { getCurrentUser } from "@/lib/security/actor";
import {
  PayoutValidationError,
  replacePayoutMethods,
  savePayoutAddress,
  type PayoutMethodView,
} from "./service";
import { replaceSeatPayoutMethods, saveSeatPayoutAddress } from "./seat";

/**
 * Saving how somebody wants to be paid back.
 *
 * One action, taking the whole ordered list — the same shape the currency
 * favourites use, and for the same reason: the order is the owner's and cannot
 * be reconstructed from a single toggle.
 *
 * Unlike the favourites this one is *not* fire-and-forget. A starred currency
 * that fails to save costs somebody a tap on their next device; an IBAN that
 * fails to save costs them the money they were owed, and they will not find
 * out until it does not arrive. So the caller waits, and a rejected detail
 * comes back naming the method it belongs to.
 */

const methodsSchema = z
  .array(
    z.object({
      method: z.string().trim().min(2).max(40),
      detail: z.string().max(200).default(""),
    }),
  )
  .max(8);
const schema = z.object({ methods: methodsSchema });
const seatSchema = z.object({ groupId: z.uuid(), methods: methodsSchema });

export async function setPayoutMethodsAction(
  input: unknown,
): Promise<ActionResult<readonly PayoutMethodView[]>> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const t = await getTranslations("serverValidation");
    return actionError(t("checkForm"));
  }

  const user = await getCurrentUser();
  if (!user) {
    const t = await getTranslations("serverErrors");
    return actionError(t("signedInRequired"));
  }

  const result = await writeMethods("payouts.set", () =>
    replacePayoutMethods({ userId: user.userId }, parsed.data.methods),
  );
  if (result.ok) revalidatePath("/settings/payouts");
  return result;
}

/**
 * The same list for a guest, kept on their place in the group they name.
 *
 * Which place is never asked of the browser: it is the one its guest session
 * opens, and an account is refused (`modules/payouts/seat.ts`).
 */
export async function setSeatPayoutMethodsAction(
  input: unknown,
): Promise<ActionResult<readonly PayoutMethodView[]>> {
  const parsed = seatSchema.safeParse(input);
  if (!parsed.success) {
    const t = await getTranslations("serverValidation");
    return actionError(t("checkForm"));
  }

  const { groupId, methods } = parsed.data;
  const result = await writeMethods("payouts.setSeat", async () =>
    replaceSeatPayoutMethods(
      await requireGroupAccess(groupId, { requireActive: true }),
      methods,
    ),
  );
  if (result.ok) revalidatePath(`/groups/${groupId}`, "layout");
  return result;
}

/**
 * Runs a write of the list, saying which row a refused detail belongs to.
 *
 * The refusal is caught in here, inside the action funnel: `runAction` turns
 * everything thrown past it into the general "something went wrong".
 */
async function writeMethods(
  name: string,
  write: () => Promise<readonly PayoutMethodView[]>,
): Promise<ActionResult<readonly PayoutMethodView[]>> {
  let refused: PayoutValidationError | null = null;
  const result = await runAction(name, async () => {
    try {
      return await write();
    } catch (error) {
      if (!(error instanceof PayoutValidationError)) throw error;
      refused = error;
      return [];
    }
  });
  return refused ? actionError(await refusalOf(refused)) : result;
}

async function refusalOf(error: PayoutValidationError): Promise<string> {
  const t = await getTranslations("payouts.errors");
  const tMethods = await getTranslations("paymentMethods");
  // Named by the method rather than by the field: the sheet shows several
  // at once, and "That IBAN is not valid" does not say which row to look at
  // when two of them take an IBAN.
  const method = error.method as Parameters<typeof tMethods>[0];
  const label: string = tMethods.has(method) ? tMethods(method) : error.method;
  const key = error.reason as Parameters<typeof t.has>[0];
  const reason: string = t.has(key) ? t(key) : t("invalid");
  return `${label} — ${reason}`;
}

/**
 * The postal address a Swiss QR-bill cannot be built without.
 *
 * Its own action rather than a field on the one above, because it is answered
 * at a different moment and by a smaller group of people: only somebody whose
 * payout method is a Swiss IBAN is ever asked, and only they can clear it.
 *
 * Sending `null` removes it, which is the way somebody withdraws an address
 * they would rather not have in a code other people scan.
 */
const addressSchema = z
  .object({
    street: z.string().trim().max(70).nullable().default(null),
    buildingNumber: z.string().trim().max(16).nullable().default(null),
    postalCode: z.string().trim().min(1).max(16),
    town: z.string().trim().min(1).max(35),
    country: z
      .string()
      .trim()
      .regex(/^[A-Za-z]{2}$/)
      .transform((value) => value.toUpperCase()),
  })
  .nullable();
const seatAddressSchema = z.object({
  groupId: z.uuid(),
  address: addressSchema,
});

export async function setPayoutAddressAction(
  input: unknown,
): Promise<ActionResult> {
  const parsed = addressSchema.safeParse(input);
  if (!parsed.success) {
    const t = await getTranslations("payouts.errors");
    return actionError(t("address"));
  }

  const user = await getCurrentUser();
  if (!user) {
    const t = await getTranslations("serverErrors");
    return actionError(t("signedInRequired"));
  }

  const result = await runAction("payouts.setAddress", () =>
    savePayoutAddress({ userId: user.userId }, parsed.data),
  );
  if (result.ok) revalidatePath("/settings/payouts");
  return result;
}

/** A guest's address, kept on their place beside the list it belongs with. */
export async function setSeatPayoutAddressAction(
  input: unknown,
): Promise<ActionResult> {
  const parsed = seatAddressSchema.safeParse(input);
  if (!parsed.success) {
    const t = await getTranslations("payouts.errors");
    return actionError(t("address"));
  }

  const { groupId, address } = parsed.data;
  const result = await runAction("payouts.setSeatAddress", async () =>
    saveSeatPayoutAddress(
      await requireGroupAccess(groupId, { requireActive: true }),
      address,
    ),
  );
  if (result.ok) revalidatePath(`/groups/${groupId}`, "layout");
  return result;
}
