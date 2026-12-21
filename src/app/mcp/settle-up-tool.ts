import "server-only";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { withTryLock } from "@/lib/db/try-lock";
import {
  requirePermission,
  type GroupAccess,
} from "@/lib/security/authorization";
import { telemetry } from "@/lib/telemetry";
import type { Principal } from "@/modules/agent-access/principal";
import type { RepaymentSuggestion } from "@/modules/balances/engine";
import { loadGroupBalances } from "@/modules/balances/service";
import { classifyRateSource } from "@/modules/currencies/rates";
import {
  currencyCodeSchema,
  isoDateSchema,
  settlementInputSchema,
} from "@/modules/expenses/schemas";
import { dispatchNotifications } from "@/modules/notifications/service";
import { todayIn } from "@/modules/recurring/schedule";
import {
  writeSettlement,
  type WrittenSettlement,
} from "@/modules/settlements/service";
import { QUOTED_TEXT_NOTE, quoted } from "./confirm";
import { SETTLE_UP_OUTPUT } from "./outputs";
import { resolveGroup, type Person } from "./resolve";
import { amountText, groupRef, runWriteTool, ToolFailure } from "./support";
import { lines, named } from "./write-tools";

/**
 * `balancia_settle_up`: record the repayments that settle a group, in one go.
 *
 * ## The plan is the server's, not the model's
 *
 * Nothing about who pays whom, or how much, is an argument. The repayments are
 * the group's own plan — the one `balancia_get_group` shows as
 * `repaymentsThatSettleIt` and the settle-up screen draws, both read from
 * `loadGroupBalances` — so a model that has been talked into something can
 * pick a group and a currency, and nothing else. It cannot add a payment, move
 * one or change a figure.
 *
 * ## Whose repayments
 *
 * By default only the ones the connected account is part of: what it paid and
 * what it was paid. `everyone: true` records the rest of the plan too. The
 * services let any member record a repayment between any two people — guest,
 * member and owner all hold `addSettlement`, and `createSettlement` checks
 * nothing narrower — so the wider choice is open wherever a repayment can be
 * recorded at all; what holds it back is that it says other people paid each
 * other, which the description and the question both put to the person.
 *
 * ## Asked once, written together
 *
 * One question lists every repayment, and the person's yes is for that list.
 * The confirmed call works the plan out again from scratch, as every confirmed
 * call resolves everything again (`confirm.ts`): if somebody has added an
 * expense in between, the plan is different, so its digest is, and the person
 * is asked about the new one.
 *
 * Then, under a lock on the group and the currency, the plan is read a third
 * time and must still be the one asked about — the gap between the question
 * and the lock is the gap two calls, or a call and a person at the screen, can
 * both fall into. All of it is written in one transaction through
 * `writeSettlement`, the same row, activity line and notification a single
 * repayment gets; the notifications go out once it has committed.
 *
 * ## No twin check, and one change of the allowance
 *
 * `balancia_record_repayment` refuses a repayment identical to one written in
 * the last ten minutes, because a retried call would pay a debt twice. Here the
 * plan is that check: what was written a moment ago is already in the
 * balances, so a retry finds less to settle, or nothing, rather than the same
 * list again — and two calls at once meet the lock.
 *
 * For the same reason a settle-up spends one change of the hour's allowance,
 * not one per repayment. The allowance exists so that a connection steered into
 * writing runs out before it floods a group with notifications; a settle-up
 * cannot be repeated into a flood, since once it is written there is nothing
 * left to settle until somebody adds something — which spends a change of its
 * own. Its size is bounded by the group: at most one fewer repayment than
 * there are people. The person said yes to the whole list once, and is shown
 * it whole.
 */

const GROUP = z
  .string()
  .min(1)
  .max(200)
  .describe(
    'The group: its name (e.g. "Lisbon trip") or its id from balancia_list_groups.',
  );

interface Plan {
  readonly currency: string;
  /** The repayments to record. */
  readonly chosen: readonly RepaymentSuggestion[];
  /** How many of the currency's plan were left out as not the account's. */
  readonly left: number;
  readonly people: readonly Person[];
}

export function registerSettleUpTool(server: McpServer, principal: Principal) {
  server.registerTool(
    "balancia_settle_up",
    {
      title: "Settle up a group",
      description:
        "Records, in one go, the repayments that settle a group in one currency — the plan balancia_get_group shows as repaymentsThatSettleIt. By default only the repayments the connected account is part of (what it paid and what it was paid); everyone: true records the whole plan, which says other members paid each other. Use it only when the person says those payments were actually made. Each person paid is notified, as for any repayment. Who pays whom and how much come from the group's balances, never from you.",
      inputSchema: z.object({
        group: GROUP,
        currency: z
          .string()
          .trim()
          .length(3)
          .optional()
          .describe(
            "ISO 4217 code, e.g. EUR. Needed when the group has something to settle in more than one currency.",
          ),
        everyone: z
          .boolean()
          .optional()
          .describe(
            "Also record the repayments between other members. Default false: only the account's own.",
          ),
        date: isoDateSchema
          .optional()
          .describe(
            "The day they were paid, YYYY-MM-DD. Defaults to today in the group's timezone.",
          ),
        paymentMethod: z
          .string()
          .max(60)
          .optional()
          .describe('How they were paid, e.g. "bank transfer", "cash".'),
      }),
      outputSchema: SETTLE_UP_OUTPUT,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    (input, ctx) =>
      runWriteTool(
        "balancia_settle_up",
        principal,
        ctx,
        async (actor, confirm) => {
          const access = await resolveGroup(actor, input.group, {
            requireActive: true,
          });
          requirePermission(access, "addSettlement");
          const everyone = input.everyone ?? false;
          if (!everyone && access.participantId === null) {
            throw new ToolFailure(
              "The connected account has no seat in this group, so none of its repayments are its own. Nothing was changed.",
            );
          }
          const date = input.date ?? todayIn(access.group.timezone);
          const paymentMethod = input.paymentMethod?.trim() ?? "";

          const plan = await planOf(access, input.currency, everyone);
          const change = {
            groupId: access.groupId,
            currency: plan.currency,
            everyone,
            date,
            paymentMethod,
            transfers: transfersOf(plan),
          };

          await confirm({
            change,
            message: () => settleQuestion(access, plan, date, paymentMethod),
          });

          const attempt = await withTryLock(
            JSON.stringify(["mcp-settle-up", access.groupId, plan.currency]),
            async () => {
              const now = await planOf(access, plan.currency, everyone);
              if (
                JSON.stringify(transfersOf(now)) !==
                JSON.stringify(change.transfers)
              ) {
                throw new ToolFailure(
                  "The group's balances changed while this was being confirmed, so these are no longer the repayments that settle it. Nothing was recorded. Call again, and the person will be asked about the new ones.",
                );
              }
              return record(access, plan, date, paymentMethod);
            },
          );
          if (!attempt.ran) {
            throw new ToolFailure(
              "This group is being settled up in that currency right now. Nothing was recorded by this call. Look at balancia_get_group before trying again.",
            );
          }

          const name = (id: string) =>
            plan.people.find((person) => person.id === id)?.name ?? "someone";
          return {
            group: groupRef(access),
            currency: plan.currency,
            recorded: plan.chosen.map((transfer, index) => ({
              id: attempt.value[index]!.settlementId,
              from: name(transfer.fromParticipantId),
              fromId: transfer.fromParticipantId,
              to: name(transfer.toParticipantId),
              toId: transfer.toParticipantId,
              amount: amountText(transfer.amount, transfer.currency),
              date,
            })),
            left: plan.left,
            recipientsNotified: true,
            undo: 'balancia_delete_entry with kind "repayment" and each id, one at a time',
          };
        },
      ),
  );
}

/**
 * The repayments to record: the group's plan in one currency, narrowed to the
 * account's own unless everyone's were asked for.
 *
 * Refuses, saying why, when there is nothing to record — the currency is
 * square, or nothing left in it is the account's — and when the currency is
 * not one a repayment can settle here.
 */
async function planOf(
  access: GroupAccess,
  requested: string | undefined,
  everyone: boolean,
): Promise<Plan> {
  const balances = await loadGroupBalances(access);
  const open = [...balances.suggestionsByCurrency.entries()]
    .filter(([, transfers]) => transfers.length > 0)
    .map(([currency]) => currency);

  let currency: string;
  if (requested !== undefined) {
    currency = currencyCodeSchema.parse(requested.toUpperCase());
  } else if (open.length === 1) {
    currency = open[0]!;
  } else if (open.length === 0) {
    throw new ToolFailure(
      "This group is settled up: nobody owes anybody anything. Nothing was changed.",
    );
  } else {
    throw new ToolFailure(
      `This group has something to settle in more than one currency: ${open.join(", ")}. Say which, with currency. Nothing was changed.`,
    );
  }

  // A group that converts keeps its books in its base currency, and records a
  // repayment in another one by converting it into the base. A balance left in
  // another currency is one an import wrote without a rate; a repayment in that
  // currency would be converted and settle the base instead — so it is not
  // offered here.
  const base = access.group.baseCurrency;
  if (access.group.currencyMode === "converted" && base && currency !== base) {
    throw new ToolFailure(
      `This group keeps its books in ${base}. What is left in ${currency} cannot be settled from here; record those repayments in the app. Nothing was changed.`,
    );
  }

  const all = balances.suggestionsByCurrency.get(currency) ?? [];
  const self = access.participantId;
  const chosen = everyone
    ? all
    : all.filter(
        (transfer) =>
          transfer.fromParticipantId === self ||
          transfer.toParticipantId === self,
      );

  if (chosen.length === 0) {
    throw new ToolFailure(
      all.length === 0
        ? `Nothing is owed in ${currency} in this group. Nothing was changed.`
        : `None of the ${all.length} repayments left in ${currency} involve the connected account. Nothing was changed. Pass everyone: true only if the person says those other members have paid each other.`,
    );
  }

  return {
    currency,
    chosen,
    left: all.length - chosen.length,
    people: [...balances.participantNames.entries()].map(([id, name]) => ({
      id,
      name,
    })),
  };
}

/** What the person confirms, and what is checked again under the lock. */
function transfersOf(plan: Plan) {
  return plan.chosen.map((transfer) => ({
    from: transfer.fromParticipantId,
    to: transfer.toParticipantId,
    amount: transfer.amount.toString(),
  }));
}

function settleQuestion(
  access: GroupAccess,
  plan: Plan,
  date: string,
  paymentMethod: string,
): string {
  const who = named(access, plan.people);
  const count = plan.chosen.length;
  return lines(
    `Record ${count === 1 ? "this repayment" : `these ${count} repayments`} in ${quoted(access.group.name)}, as paid on ${date}?`,
    ...plan.chosen.map(
      (transfer) =>
        `${who(transfer.fromParticipantId)} paid ${who(transfer.toParticipantId)} ${amountText(transfer.amount, transfer.currency)}`,
    ),
    paymentMethod ? `How: ${quoted(paymentMethod)}` : null,
    plan.left > 0
      ? `${plan.left} other ${plan.left === 1 ? "repayment" : "repayments"} between other members ${plan.left === 1 ? "is" : "are"} left as ${plan.left === 1 ? "it is" : "they are"}.`
      : null,
    "Each person paid is notified.",
    QUOTED_TEXT_NOTE,
  );
}

/**
 * Writes every repayment of the plan in one transaction, then tells the people
 * paid — the same row, activity line and notification `createSettlement` makes
 * for one, so a settle-up reads in Activity as the repayments it is.
 */
async function record(
  access: GroupAccess,
  plan: Plan,
  date: string,
  paymentMethod: string,
): Promise<WrittenSettlement[]> {
  const inputs = plan.chosen.map((transfer) =>
    settlementInputSchema.parse({
      fromParticipantId: transfer.fromParticipantId,
      toParticipantId: transfer.toParticipantId,
      amount: transfer.amount.toString(),
      currency: transfer.currency,
      settledOn: date,
      paymentMethod,
      notes: "",
    }),
  );
  // The plan's currency is the one the books are kept in, so no rate is
  // involved; asked all the same, as `createSettlement` asks.
  const rateSource = await classifyRateSource({
    mode: access.group.currencyMode,
    baseCurrency: access.group.baseCurrency,
    currency: plan.currency,
    on: date,
  });

  const written = await getDb().transaction(async (tx) => {
    const out: WrittenSettlement[] = [];
    for (const input of inputs) {
      out.push(await writeSettlement(tx, access, input, { rateSource }));
    }
    return out;
  });

  await dispatchNotifications(written.flatMap((one) => one.notificationIds));
  for (const one of written) {
    await telemetry.settlementCreated({ multiCurrency: one.converted });
  }
  return written;
}
