import "server-only";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  compareKeysDesc,
  decodeCursor,
  type ListCursor,
} from "@/lib/db/keyset";
import {
  authorizeGroup,
  AuthorizationError,
  type GroupAccess,
  type UserActor,
} from "@/lib/security/authorization";
import type { Principal } from "@/modules/agent-access/principal";
import { isoDateSchema } from "@/modules/expenses/schemas";
import { loadTransactionPage } from "@/modules/expenses/transactions";
import { parseTransactionFilter } from "@/modules/expenses/transaction-filter";
import { listGroupsForUser } from "@/modules/groups/service";
import {
  filterParams,
  NO_FILTER,
  type EntryKind,
  type ListFilter,
  type RowView,
} from "@/components/expenses/list-filter";
import { SEARCH_TRANSACTIONS_OUTPUT } from "./outputs";
import { resolveGroup } from "./resolve";
import {
  amountText,
  balanceText,
  decimalText,
  excerpt,
  groupRef,
  runTool,
  ToolFailure,
} from "./support";

/**
 * `balancia_search_transactions`: one search over every group the account can
 * see, newest first, each row naming its group.
 *
 * Nothing here decides what matches. Each group is searched by the reader the
 * transactions list and `balancia_list_transactions` use — `loadTransactionPage`
 * with a filter `parseTransactionFilter` has read — so text, dates, amounts,
 * categories and kinds mean exactly what they mean there, and are held to the
 * same bounds. What this file adds is the merge, and the limits on how much one
 * call may read.
 *
 * ## The merge
 *
 * Every row of every group has a key, (date, creation instant, id), and the id
 * is unique across groups, so the key orders all of them as one list. A page
 * asks each group for a page of its own below the same cursor, puts the rows
 * together by key, keeps the first `limit`, and hands out the key of the last
 * one kept as the next cursor. The rows not kept are not lost: they all sort
 * below that cursor, so the next call asks for them again — the over-fetch
 * `loadTransactionPage` already makes between its two tables, one level up.
 * No per-group cursor is carried, which is the version of this that goes wrong.
 *
 * ## Bounds
 *
 * At most `limit` rows from each of at most `SEARCHED_GROUPS` groups per call:
 * the account's groups in the order Home lists them, live ones first and the
 * most recently active first. A group past that bound is counted, not read,
 * and the answer says how many there were so the assistant can name one.
 *
 * ## A pinned connection
 *
 * Reads its own group and no other. The groups are listed for that one id
 * (`listGroupsForUser`'s own filter), so the others are never even read, and
 * each is authorized again — `authorizeGroup` refuses a pinned credential any
 * other group before it queries anything.
 */

/** The most groups one call reads. */
export const SEARCHED_GROUPS = 20;

/** The most rows one call returns. */
const MAX_LIMIT = 50;

export function registerSearchTool(server: McpServer, principal: Principal) {
  server.registerTool(
    "balancia_search_transactions",
    {
      title: "Search transactions in all my groups",
      description:
        "Searches the expenses, income and repayments of every group the connected account is in at once, newest first, and says which group each row is from. Filter by text, date range, amount range, category and kind; `involvingMe` keeps only what the account paid, shares or was paid. Returns at most `limit` rows plus a `nextCursor` to continue. Use it for 'what did I spend on taxis this year' or 'where did that 120 euro dinner go'. For one group, its payers or its people, use balancia_list_transactions.",
      inputSchema: z.object({
        query: z
          .string()
          .max(200)
          .optional()
          .describe(
            "Text to find in descriptions, repayment notes or dates (substring, case-insensitive, accents matter).",
          ),
        kinds: z
          .array(z.enum(["expense", "income", "repayment"]))
          .max(3)
          .optional()
          .describe("Only these kinds of entry. Default: all."),
        category: z
          .string()
          .max(64)
          .optional()
          .describe(
            "Only this category, as shown on entries (e.g. groceries, restaurants, transport).",
          ),
        from: isoDateSchema
          .optional()
          .describe("Earliest date, YYYY-MM-DD, inclusive."),
        to: isoDateSchema
          .optional()
          .describe("Latest date, YYYY-MM-DD, inclusive."),
        minAmount: decimalText
          .optional()
          .describe(
            'Smallest amount in major units, in each entry\'s own currency, e.g. "20".',
          ),
        maxAmount: decimalText
          .optional()
          .describe('Largest amount in major units, e.g. "100".'),
        involvingMe: z
          .boolean()
          .optional()
          .describe(
            "Only entries the connected account paid, shares, or is either end of. Default false.",
          ),
        group: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe(
            "Search only this group, by name or id. Default: every group.",
          ),
        includeArchived: z
          .boolean()
          .optional()
          .describe("Also search archived groups. Default false."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_LIMIT)
          .optional()
          .describe(`Rows to return, 1–${MAX_LIMIT}. Default 20.`),
        cursor: z
          .string()
          .max(512)
          .optional()
          .describe(
            "The `nextCursor` of the previous call, with the same filters, to read the next page.",
          ),
      }),
      outputSchema: SEARCH_TRANSACTIONS_OUTPUT,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (input) =>
      runTool("balancia_search_transactions", principal, async (actor) => {
        const kinds: EntryKind[] = (input.kinds ?? []).map((kind) =>
          kind === "income"
            ? "revenue"
            : kind === "repayment"
              ? "settlement"
              : kind,
        );
        const dated = input.from !== undefined || input.to !== undefined;
        const requested: ListFilter = {
          ...NO_FILTER,
          query: input.query ?? "",
          kinds,
          categories: input.category ? [input.category] : [],
          when: dated ? "custom" : "any",
          from: input.from ?? "",
          to: input.to ?? "",
          min: input.minAmount ?? "",
          max: input.maxAmount ?? "",
          sort: "newest",
        };
        // Read once here, with nobody in it, so a filter that is wrong is
        // refused before any group is read rather than skipped in each.
        if (parseTransactionFilter(filterParams(requested)) === null) {
          throw new ToolFailure("That combination of filters is not valid.");
        }

        const { searched, notSearched } = await groupsToSearch(actor, input);
        const limit = input.limit ?? 20;
        const cursor = decodeCursor(input.cursor ?? null);

        const pages = await Promise.all(
          searched.map(async (access) => {
            const filter = filterFor(access, requested, input.involvingMe);
            if (filter === null) return null;
            const page = await loadTransactionPage(access, {
              filter,
              cursor,
              limit,
              withKeys: true,
            });
            return {
              group: access,
              rows: page.rows,
              keys: page.keys ?? [],
              more: page.cursor !== null,
            };
          }),
        );

        const merged = mergeNewestFirst(
          pages.filter((page) => page !== null),
          limit,
        );

        return {
          transactions: merged.taken.map(({ group, row }) =>
            describeRow(group, row),
          ),
          groupsSearched: searched.map(groupRef),
          groupsNotSearched: notSearched,
          nextCursor: merged.nextCursor,
        };
      }),
  );
}

/**
 * The groups one call reads, authorized, and how many it left out.
 *
 * Named, it is that group alone, found the way every other tool finds one. Not
 * named, it is the account's groups — the pinned one only, for a pinned
 * credential — up to the bound. A group that refuses (a membership that ended
 * a moment ago) is not searched, as the Home search skips one.
 */
async function groupsToSearch(
  actor: UserActor,
  input: { group?: string | undefined; includeArchived?: boolean | undefined },
): Promise<{ searched: GroupAccess[]; notSearched: number }> {
  if (input.group !== undefined) {
    return {
      searched: [await resolveGroup(actor, input.group)],
      notSearched: 0,
    };
  }

  const listed = (
    await listGroupsForUser(actor.userId, { groupId: actor.tokenGroupId })
  ).filter(
    (group) =>
      (actor.tokenGroupId === undefined || group.id === actor.tokenGroupId) &&
      (input.includeArchived || group.archivedAt === null),
  );
  const chosen = listed.slice(0, SEARCHED_GROUPS);
  const authorized = await Promise.all(
    chosen.map(async (group) => {
      try {
        return await authorizeGroup(actor, group.id);
      } catch (error) {
        if (error instanceof AuthorizationError) return null;
        throw error;
      }
    }),
  );
  return {
    searched: authorized.filter((access) => access !== null),
    notSearched: listed.length - chosen.length,
  };
}

/**
 * The filter for one group: the shared one, plus the account's own seat when
 * only what involves it is wanted. Null for a group where it has no seat and
 * so nothing can involve it.
 */
function filterFor(
  access: GroupAccess,
  requested: ListFilter,
  involvingMe: boolean | undefined,
): ListFilter | null {
  if (involvingMe && access.participantId === null) return null;
  const filter = parseTransactionFilter(
    filterParams({
      ...requested,
      people: involvingMe ? [access.participantId!] : [],
    }),
  );
  if (filter === null) {
    throw new ToolFailure("That combination of filters is not valid.");
  }
  return filter;
}

/** One group's page, as the merge reads it. */
export interface GroupPage<Group, Row> {
  readonly group: Group;
  readonly rows: readonly Row[];
  /** Each row's cursor, in the order of `rows`. */
  readonly keys: readonly string[];
  /** Whether the group has rows past this page. */
  readonly more: boolean;
}

/**
 * Several groups' pages as one page, newest first.
 *
 * Pure, and the whole of what makes paging across groups correct: the rows
 * kept are the `limit` greatest keys of all of them, and the cursor is the key
 * of the last kept, so the next call — every group read again below it —
 * starts exactly where this one stopped. There is more when any group said so,
 * or when the merge itself left rows over.
 */
export function mergeNewestFirst<Group, Row>(
  pages: readonly GroupPage<Group, Row>[],
  limit: number,
): {
  taken: { group: Group; row: Row }[];
  nextCursor: string | null;
} {
  const all: { group: Group; row: Row; key: ListCursor; raw: string }[] = [];
  for (const page of pages) {
    page.rows.forEach((row, index) => {
      const raw = page.keys[index];
      const key = decodeCursor(raw);
      // `loadTransactionPage` writes a key for every row it was asked to; a
      // row without one cannot be placed, and is never handed out unplaced.
      if (raw === undefined || key === null) {
        throw new Error("A transaction row came back without its key.");
      }
      all.push({ group: page.group, row, key, raw });
    });
  }
  all.sort((a, b) => compareKeysDesc(a.key, b.key));

  const taken = all.slice(0, limit);
  const more = all.length > taken.length || pages.some((page) => page.more);
  const last = taken.at(-1);
  return {
    taken: taken.map(({ group, row }) => ({ group, row })),
    nextCursor: more && last ? last.raw : null,
  };
}

/** A row as this tool answers it: `balancia_list_transactions`'s, plus its group. */
function describeRow(access: GroupAccess, row: RowView) {
  return {
    group: groupRef(access),
    kind:
      row.kind === "settlement"
        ? ("repayment" as const)
        : row.revenue
          ? ("income" as const)
          : ("expense" as const),
    id: row.id,
    date: row.date,
    description: row.title,
    amount: amountText(BigInt(row.amount), row.currency),
    category: row.category
      ? row.subcategory
        ? `${row.category}.${row.subcategory}`
        : row.category
      : null,
    // Cut, as the one-group list cuts it: a long note on each of fifty rows is
    // a lot of a stranger's text in front of a model at once.
    note: excerpt(row.note),
    paidBy: row.payerNames,
    yourPosition:
      row.position === null
        ? null
        : balanceText(BigInt(row.position), row.currency),
    recurring: row.recurring,
    receipts: row.receipts,
  };
}
