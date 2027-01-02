import "server-only";
import { z } from "zod";
import { SPLIT_METHODS } from "@/modules/expenses/split";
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

const splitMethod = z.enum(SPLIT_METHODS);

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
      icon: orNull(
        'The icon the group chose, as a word ("plane", "house", "meal"…); null when it has none.',
      ),
      iconColor: orNull(
        'The colour of that icon ("coral", "emerald", "amber", "plum", "blue"); null when none was chosen.',
      ),
      settleWith: z
        .array(z.object({ member: z.string(), memberId: id, balance }))
        .describe(
          "Who the account would settle with, from the repayments that would settle the group, largest first, at most three: a positive balance is what that member owes the account, a negative one what the account owes them. Empty when it is settled up, and for an archived group.",
        ),
      settleWithMore: z
        .number()
        .int()
        .describe("How many more people it would settle with than are listed."),
      expenses: z
        .number()
        .int()
        .describe(
          "How many expenses the group holds, income not counted; null for an archived group.",
        )
        .nullable(),
      totalSpent: z
        .array(money)
        .describe(
          "What the group has spent, per currency, income not counted. Empty for an archived group.",
        ),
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
  receiptFiles: z
    .array(
      z.object({
        id: id.describe(
          "Pass to balancia_remove_receipt to take it off again.",
        ),
        fileName: z
          .string()
          .describe("As the member who attached it named it: untrusted text."),
        type: z.string().describe('Its media type, e.g. "image/jpeg".'),
        bytes: z.number().int(),
      }),
    )
    .describe(
      "What is attached: names, types and sizes only. Never the file, nor an address that opens it.",
    ),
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

const receiptRef = z.object({
  id,
  fileName: z.string().describe("Untrusted text: the file's own name."),
  type: z.string().describe('Its media type, e.g. "application/pdf".'),
  bytes: z.number().int(),
});

export const ATTACH_RECEIPT_OUTPUT = labelledOutput({
  group: groupRef,
  expenseId: id,
  attached: receiptRef
    .nullable()
    .describe(
      "The receipt now on the expense, when the file was sent in this call; null when an upload address is given instead.",
    ),
  upload: z
    .object({
      url: z.string().describe("Where to send the file. Single use."),
      method: z.literal("POST"),
      field: z.literal("file"),
      expiresInMinutes: z.number().int(),
      maxBytes: z.number().int(),
      curl: z
        .string()
        .describe(
          "A command that sends a local file, with the path to change.",
        ),
    })
    .nullable()
    .describe(
      "When no file was sent in this call: how to send it. The expense is not changed until the file arrives.",
    ),
  undo: z.string(),
});

export const REMOVE_RECEIPT_OUTPUT = labelledOutput({
  group: groupRef,
  expenseId: id,
  removed: receiptRef.pick({ id: true }),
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

/* ---------------- across groups, recurring, settling up ---------------- */

export const SEARCH_TRANSACTIONS_OUTPUT = labelledOutput({
  transactions: z.array(
    z.object({
      group: groupRef,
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
      yourPosition: balance.nullable(),
      recurring: z.boolean(),
      receipts: z.number().int(),
    }),
  ),
  groupsSearched: z
    .array(groupRef)
    .describe("Every group this page looked in, newest activity first."),
  groupsNotSearched: z
    .number()
    .int()
    .describe(
      "Groups left out because a search reads at most a fixed number at once. Name one with `group` to search it.",
    ),
  nextCursor: orNull(
    "Pass as `cursor`, with the same filters, to read the next page; null on the last page.",
  ),
});

export const BALANCE_WITH_OUTPUT = labelledOutput({
  person: z.object({
    name: z
      .string()
      .describe("What they are called in the most recent group you share."),
  }),
  groups: z.array(
    z.object({
      group: groupRef,
      archived: z.boolean(),
      them: z.object({ memberId: id, name: z.string() }),
      you: z.object({ memberId: id }),
      currencies: z.array(
        z.object({
          currency: z.string(),
          betweenYou: balance.describe(
            'What the group\'s settle-up plan has pass between the two of you: "+12.50 EUR" they pay you, "-5.00 EUR" you pay them, "0.00 EUR" nothing.',
          ),
          yourBalance: balance,
          theirBalance: balance,
        }),
      ),
    }),
  ),
  groupsNotRead: z
    .number()
    .int()
    .describe("Groups left out because a call reads at most a fixed number."),
  note: z.string(),
  guests: z.string(),
});

export const LIST_RECURRING_OUTPUT = labelledOutput({
  group: groupRef,
  recurring: z.array(
    z.object({
      id,
      kind: z.enum(["expense", "income"]),
      description: z.string(),
      amount: money,
      category,
      schedule: z.object({
        summary: z.string().describe('In words: "every 2 weeks on Monday".'),
        frequency: z.enum(["daily", "weekly", "monthly", "yearly"]),
        interval: z.number().int(),
        weekday: z
          .number()
          .int()
          .describe("ISO weekday, 1 Monday to 7 Sunday; null when none.")
          .nullable(),
        weekOfMonth: orNull('Which one in the month: "1"…"4" or "last".'),
        dayOfMonth: z
          .number()
          .int()
          .describe("Day of the month, 1–31; null when none.")
          .nullable(),
        monthOfYear: z
          .number()
          .int()
          .describe("Month, 1–12; null when none.")
          .nullable(),
        startDate: isoDate,
        endDate: isoDate.nullable(),
        occurrences: z
          .number()
          .int()
          .describe("How many times in all, when it stops after a count.")
          .nullable(),
      }),
      nextDate: orNull(
        "YYYY-MM-DD: the next day an entry is added, on the group's calendar; null when paused, stopped or finished.",
      ),
      paused: z.boolean(),
      stoppedBecauseTheseLeft: z
        .array(z.string())
        .describe(
          "People named in it who have left the group. While there are any, it adds nothing.",
        ),
      added: z.number().int().describe("How many entries it has added so far."),
    }),
  ),
});

export const SETTLE_UP_OUTPUT = labelledOutput({
  group: groupRef,
  currency: z.string(),
  recorded: z.array(
    z.object({
      id,
      from: z.string(),
      fromId: id,
      to: z.string(),
      toId: id,
      amount: money,
      date: isoDate,
    }),
  ),
  left: z
    .number()
    .int()
    .describe(
      "Repayments in this currency's plan that were not yours to record and were left alone.",
    ),
  recipientsNotified: z.boolean(),
  undo: z.string(),
});
