import {
  computeBalances,
  simplifyDebts,
  type BalanceInputExpense,
  type BalanceInputSettlement,
} from "@/modules/balances/engine";
import { resolveSplit } from "@/modules/expenses/split";

/**
 * The figures the homepage's two scenes show, worked out by the product.
 *
 * The hero plays an assistant recording a dinner and the ledger answering,
 * and the section under it shows twelve debts becoming three repayments. Both
 * are illustrations, and an illustration of an expense tracker that does not
 * add up is worse than none — the chat this replaces had its two amounts
 * typed in by hand, in three languages. So nothing here is a literal but the
 * four bills: every share, balance and repayment comes out of the same
 * `resolveSplit`, `computeBalances` and `simplifyDebts` a real group uses, and
 * `assistant-scenes.test.ts` holds the copy's fixed words ("twelve", "three")
 * to what they return.
 */

export type PersonId = "sam" | "mina" | "theo" | "ada";

/** In the order a group lists them, which is the order a spare cent goes in. */
export const PERSON_IDS: readonly PersonId[] = ["sam", "mina", "theo", "ada"];

/** Whose assistant it is. */
export const YOU: PersonId = "sam";

export const PERSON_INITIALS: Record<PersonId, string> = {
  sam: "SM",
  mina: "MI",
  theo: "TH",
  ada: "AD",
};

export const CURRENCY = "EUR";

export type EntryId = "villa" | "groceries" | "taxi" | "dinner" | "repayment";

export interface SceneEntry {
  readonly id: EntryId;
  readonly kind: "expense" | "repayment";
  readonly payer: PersonId;
  /** Who a repayment went to. */
  readonly to?: PersonId;
  readonly amount: bigint;
}

export interface Transfer {
  readonly from: PersonId;
  readonly to: PersonId;
  readonly amount: bigint;
}

export interface LedgerState {
  /** Newest first, as a group's list is. */
  readonly entries: readonly SceneEntry[];
  /** Expenses only: a repayment moves money, it does not spend any. */
  readonly spent: bigint;
  readonly balances: Record<PersonId, bigint>;
  readonly transfers: readonly Transfer[];
}

/** What the assistant is asked, in the order the stage plays it. */
export const SCENE_IDS = ["ask", "add", "fix", "repay"] as const;
export type SceneId = (typeof SCENE_IDS)[number];

/** The tool each request reaches, by the name `/mcp` gives it. */
export const SCENE_TOOLS: Record<SceneId, string> = {
  ask: "balancia_get_group",
  add: "balancia_add_expense",
  fix: "balancia_update_expense",
  repay: "balancia_record_repayment",
};

const BASE: readonly SceneEntry[] = [
  { id: "taxi", kind: "expense", payer: "theo", amount: 2_800n },
  { id: "groceries", kind: "expense", payer: "ada", amount: 6_340n },
  { id: "villa", kind: "expense", payer: "mina", amount: 42_000n },
];

/** The dinner as first said, and as corrected a moment later. */
export const DINNER_FIRST = 6_390n;
export const DINNER_FIXED = 6_840n;

function equalShares(amount: bigint) {
  return resolveSplit(amount, {
    method: "equal",
    entries: PERSON_IDS.map((participantId) => ({ participantId })),
  }).allocations;
}

/** What each person's share of an equal four-way split comes to. */
export function sharesOf(amount: bigint): Record<PersonId, bigint> {
  return Object.fromEntries(
    equalShares(amount).map((share) => [share.participantId, share.amount]),
  ) as Record<PersonId, bigint>;
}

function ledger(entries: readonly SceneEntry[]): LedgerState {
  const expenses: BalanceInputExpense[] = entries
    .filter((entry) => entry.kind === "expense")
    .map((entry) => ({
      id: entry.id,
      currency: CURRENCY,
      payers: [{ participantId: entry.payer, amount: entry.amount }],
      shares: equalShares(entry.amount),
    }));
  const settlements: BalanceInputSettlement[] = entries
    .filter((entry) => entry.kind === "repayment" && entry.to)
    .map((entry) => ({
      id: entry.id,
      currency: CURRENCY,
      fromParticipantId: entry.payer,
      toParticipantId: entry.to as PersonId,
      amount: entry.amount,
    }));

  const computed =
    computeBalances({ participantIds: PERSON_IDS, expenses, settlements })[0]
      ?.balances ?? [];
  const balances = Object.fromEntries(
    PERSON_IDS.map((id) => [
      id,
      computed.find((balance) => balance.participantId === id)?.amount ?? 0n,
    ]),
  ) as Record<PersonId, bigint>;

  return {
    entries,
    spent: expenses.reduce(
      (sum, expense) => sum + expense.payers[0].amount,
      0n,
    ),
    balances,
    transfers: simplifyDebts(computed).map((transfer) => ({
      from: transfer.fromParticipantId as PersonId,
      to: transfer.toParticipantId as PersonId,
      amount: transfer.amount,
    })),
  };
}

function dinner(amount: bigint): SceneEntry {
  return { id: "dinner", kind: "expense", payer: YOU, amount };
}

/**
 * The group before anything is said, then after each request.
 *
 * Five states for four requests: asking changes nothing, so the first two
 * are equal, and a scene's "before" is always the state at its own index.
 */
export function ledgerStates(): readonly LedgerState[] {
  const before = ledger(BASE);
  const added = ledger([dinner(DINNER_FIRST), ...BASE]);
  const fixed = ledger([dinner(DINNER_FIXED), ...BASE]);

  // "What I owe" is whatever the group says it is at that moment, to whoever
  // it says it is owed to — read off the plan rather than assumed.
  const mine = fixed.transfers.find((transfer) => transfer.from === YOU);
  const repaid = mine
    ? ledger([
        {
          id: "repayment",
          kind: "repayment",
          payer: YOU,
          to: mine.to,
          amount: mine.amount,
        },
        dinner(DINNER_FIXED),
        ...BASE,
      ])
    : fixed;

  return [before, before, added, fixed, repaid];
}

export interface Iou {
  readonly from: PersonId;
  readonly to: PersonId;
  readonly amount: bigint;
}

/**
 * Every debt the four bills create before anything is netted — one from each
 * person to whoever paid, per bill — and the repayments that replace them.
 */
export function untangle(): {
  readonly bills: number;
  readonly ious: readonly Iou[];
  readonly transfers: readonly Transfer[];
  readonly iouTotal: bigint;
  readonly transferTotal: bigint;
} {
  const entries = [...BASE].reverse().concat(dinner(DINNER_FIXED));
  const ious = entries.flatMap((entry) =>
    equalShares(entry.amount)
      .filter((share) => share.participantId !== entry.payer)
      .map((share) => ({
        from: share.participantId as PersonId,
        to: entry.payer,
        amount: share.amount,
      })),
  );
  const { transfers } = ledger(entries);
  const total = (amounts: readonly { amount: bigint }[]) =>
    amounts.reduce((sum, item) => sum + item.amount, 0n);

  return {
    bills: entries.length,
    ious,
    transfers,
    iouTotal: total(ious),
    transferTotal: total(transfers),
  };
}

/** Euros as the reader's language writes them: €63.90, or 63,90 €. */
export function formatEuros(amount: bigint, locale: string): string {
  return new Intl.NumberFormat(locale === "en" ? "en-IE" : locale, {
    style: "currency",
    currency: CURRENCY,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(amount) / 100);
}
