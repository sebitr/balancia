import "server-only";
import { z } from "zod";
import { labelledOutput } from "./support";

/**
 * What each tool answers, as a schema a client can read before it calls.
 *
 * Every successful result is sent twice: as `structuredContent`, which a client
 * that reads the `outputSchema` can take field by field, and as the same JSON in
 * a text block, for a client that reads only text — the model reads it either
 * way. Both are built in one place (`toolResult` in `support.ts`), so they never
 * disagree.
 *
 * These schemas are the contract, and the SDK holds every result to its
 * schema at run time: one that does not match is turned into an error rather
 * than sent. A field added to a tool's answer is a field added here, or the call
 * fails — `tests/integration/agent-access-isolation.test.ts` calls every tool
 * and checks the answer against the JSON Schema the client was shown.
 *
 * Every schema is made by `labelledOutput`, which adds `untrustedText`: the
 * label says what the result's text is, and a client that reads only
 * `structuredContent` must get it too.
 *
 * Ids are plain strings and amounts are text (`"63.90 EUR"`, `"-5.00 EUR"`),
 * as they are in the text block and in every argument.
 */

const id = z.string();
const money = z
  .string()
  .describe('A decimal in major units with its currency: "63.90 EUR".');
const balance = z
  .string()
  .describe(
    'Signed, with its currency: "+12.50 EUR" is owed to the person, "-5.00 EUR" is owed by them.',
  );
const isoDate = z.string().describe("YYYY-MM-DD.");

/**
 * A field that may be null, described.
 *
 * Described on the inner type because that is what keeps it portable: zod
 * writes a bare `z.string().nullable()` as `type: ["string", "null"]`, legal
 * JSON Schema that a client mapping tools onto a single-type dialect (the
 * OpenAPI subset some model providers take) refuses. With a description on
 * the string it writes `anyOf` with one type in each branch. The Inspector's
 * `--strict` check is what found it.
 */
function orNull(description: string) {
  return z.string().describe(description).nullable();
}

const category = orNull(
  'Its category, as "category" or "category.subcategory"; null when it has none.',
);

/** The group a result is about: `groupRef`. */
const groupRef = z.object({ id, name: z.string() });

const splitMethod = z.enum(["equal", "exact", "percentage", "shares"]);

const memberAmount = z.object({
  member: z.string(),
  memberId: id,
  amount: money,
});

const memberOwes = z.object({
  member: z.string(),
  memberId: id,
  owes: money,
});

const entryKind = z.enum(["expense", "repayment"]);

/** `describeExpense` in `write-tools.ts`: an expense as it now stands. */
const expenseSummary = z.union([
  z.object({
    id,
    description: z.string(),
    amount: money,
    date: isoDate,
    category,
    paidBy: z.array(memberAmount),
    splitMethod,
    sharedBy: z.array(memberOwes),
  }),
  // Gone between being written and being read back: deleted by somebody else
  // in that instant. The id is still the one written.
  z.object({ id }),
]);

export const LIST_GROUPS_OUTPUT = labelledOutput({
  groups: z.array(
    z.object({
      id,
      name: z.string(),
      status: z.enum(["owes", "owed", "settled", "archived"]),
      balances: z.array(balance),
      owesTo: orNull(
        'Who the account owes: a name, or "N people"; null when it owes nobody.',
      ),
      members: z.number().int().describe("How many people are in the group."),
      yourRole: z.enum(["owner", "member"]),
      baseCurrency: orNull("The group's currency; null when it has none."),
      lastActivity: z.string().describe("ISO 8601 time."),
    }),
  ),
  note: z.string(),
});

export const GET_GROUP_OUTPUT = labelledOutput({
  id,
  name: z.string(),
  archived: z.boolean(),
  timezone: z.string(),
  baseCurrency: orNull("The group's currency; null when it has none."),
  currencyMode: z.enum(["separate", "converted"]),
  you: z.object({
    memberId: orNull("The account's own member id in this group."),
    role: z.enum(["owner", "member", "guest"]),
  }),
  members: z.array(z.object({ id, name: z.string() })),
  expenses: z.number().int(),
  firstExpense: isoDate.nullable(),
  lastExpense: isoDate.nullable(),
  currencies: z.array(
    z.object({
      currency: z.string(),
      totalSpent: money,
      yourBalance: balance,
      balances: z.array(
        z.object({
          member: z.string(),
          memberId: id,
          balance,
          isYou: z.boolean(),
        }),
      ),
      repaymentsThatSettleIt: z.array(
        z.object({
          from: z.string(),
          fromId: id,
          to: z.string(),
          toId: id,
          amount: money,
        }),
      ),
    }),
  ),
  spending: z.array(
    z.object({
      period: z.enum([
        "thisMonth",
        "lastMonth",
        "sinceLastSettlement",
        "allTime",
      ]),
      currencies: z.array(
        z.object({
          currency: z.string(),
          groupSpent: money,
          youPaid: money,
          yourShare: money,
          byCategory: z.array(
            z.object({ category: z.string(), amount: money }),
          ),
        }),
      ),
    }),
  ),
  note: z.string(),
});

export const LIST_TRANSACTIONS_OUTPUT = labelledOutput({
  group: groupRef,
  transactions: z.array(
    z.object({
      kind: z.enum(["expense", "income", "repayment"]),
      id,
      date: isoDate,
      description: z.string(),
      amount: money,
      category,
      note: orNull(
        "A repayment's note, cut when it is long; null on an expense.",
      ),
      paidBy: z.array(z.string()),
      sharedWith: z.array(z.string()).nullable(),
      split: splitMethod.nullable(),
      paymentMethod: orNull("How a repayment was paid, when somebody said."),
      yourPosition: balance.nullable(),
      recurring: z.boolean(),
      receipts: z.number().int(),
    }),
  ),
  nextCursor: orNull(
    "Pass as `cursor` to read the next page; null on the last page.",
  ),
});

export const GET_EXPENSE_OUTPUT = labelledOutput({
  group: groupRef,
  id,
  kind: z.enum(["expense", "income"]),
  description: z.string(),
  amount: money,
  convertedAmount: money.nullable(),
  exchangeRate: orNull(
    "What one unit of the expense's currency was worth in the group's; null when not converted.",
  ),
  date: isoDate,
  category,
  notes: orNull("The expense's notes, in full."),
  paidBy: z.array(memberAmount),
  splitMethod,
  sharedBy: z.array(memberOwes),
  receipts: z.number().int(),
  recurring: z.boolean(),
});

export const ADD_EXPENSE_OUTPUT = labelledOutput({
  group: groupRef,
  created: expenseSummary,
  groupNotified: z.boolean(),
  undo: z.string(),
});

export const UPDATE_EXPENSE_OUTPUT = labelledOutput({
  group: groupRef,
  updated: expenseSummary,
  groupNotified: z.boolean(),
});

export const RECORD_REPAYMENT_OUTPUT = labelledOutput({
  group: groupRef,
  created: z.object({
    id,
    kind: z.literal("repayment"),
    from: z.string(),
    fromId: id,
    to: z.string(),
    toId: id,
    amount: money,
    date: isoDate,
    paymentMethod: orNull("How it was paid, when somebody said."),
  }),
  recipientNotified: z.boolean(),
  undo: z.string(),
});

export const DELETE_ENTRY_OUTPUT = labelledOutput({
  group: groupRef,
  deleted: z.object({ kind: entryKind, id }),
  undo: z.string(),
});

export const RESTORE_ENTRY_OUTPUT = labelledOutput({
  group: groupRef,
  restored: z.object({ kind: entryKind, id }),
});
