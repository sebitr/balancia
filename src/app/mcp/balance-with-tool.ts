import "server-only";
import type { McpServer } from "@modelcontextprotocol/server";
import { and, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { participants } from "@/lib/db/schema";
import type { UserActor } from "@/lib/security/authorization";
import type { Principal } from "@/modules/agent-access/principal";
import type {
  CurrencyBalances,
  RepaymentSuggestion,
} from "@/modules/balances/engine";
import { loadBalancesForGroups } from "@/modules/balances/service";
import { listGroupsForUser } from "@/modules/groups/service";
import { BALANCE_WITH_OUTPUT } from "./outputs";
import { meansSelf, nameFits, resolveGroup } from "./resolve";
import { balanceText, runTool, shown, ToolFailure } from "./support";

/**
 * `balancia_balance_with`: where the account stands with one person, in every
 * group the two share.
 *
 * ## The same person is the same account, never the same name
 *
 * A participant belongs to one group. What ties Ben-in-the-flat to Ben-on-the-
 * trip is `participants.userId`, the account behind both seats, and nothing
 * else (`docs/design/people-across-groups.md` §2). A name is whatever somebody
 * typed, and anybody with a join link picks their own — so a stranger can be
 * "Ben" in one of the account's groups, and matching on it would put their
 * debts beside Ben's. The words the person said are used only to find the
 * seat they mean, by the same ambiguity-averse rule as everywhere else
 * (`nameFits`, `pickPerson`'s): if they fit seats belonging to two accounts,
 * the call is refused with every candidate. Once a seat is found, its account
 * finds the others.
 *
 * A guest has no account, and so nothing that says two of their seats are one
 * person. They are left out, and every answer says so.
 *
 * No account id leaves this file: the seats are named by their member id in
 * each group, which the account can already read there (§3 rule 6).
 *
 * ## What is reported
 *
 * Per group and per currency, never added up across either (§3 rule 5): what
 * the group's settle-up plan has pass between the two — the number a person
 * means by "do I owe Ben" — and each one's own balance in the group, which is
 * with the group and not with each other. Settling stays inside each group.
 *
 * ## A pinned connection
 *
 * Sees its own group only. The groups are listed for that one id, so a seat in
 * any other is never read, cannot be found by id or by name, and is not
 * mentioned in a refusal.
 */

/** The most groups one call reads. */
export const READ_GROUPS = 50;

const GUESTS =
  "Only people with a Balancia account are matched across groups, by their account and never by name. Guests without an account are left out: nothing says two of their seats are the same person. balancia_get_group shows a guest's balance in their group.";

interface Seat {
  readonly id: string;
  readonly groupId: string;
  readonly name: string;
  /** Read to match seats, and never returned. */
  readonly userId: string | null;
}

export function registerBalanceWithTool(
  server: McpServer,
  principal: Principal,
) {
  server.registerTool(
    "balancia_balance_with",
    {
      title: "Where I stand with a person",
      description:
        "Where the connected account stands with one person in every group the two share, group by group and currency by currency: what each group's settle-up plan has pass between them, and each one's balance in the group. People are matched across groups by their Balancia account, never by name; guests without an account are left out. Pass the person by name or by a member id from any group. Figures are never added across groups or currencies.",
      inputSchema: z.object({
        person: z
          .string()
          .min(1)
          .max(100)
          .describe(
            'The person: a name as a group shows it (e.g. "Marta"), or their member id from balancia_get_group.',
          ),
        group: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe(
            "Look the name up in this group only, by name or id, when it could mean more than one person. Their balances are still read in every group you share.",
          ),
      }),
      outputSchema: BALANCE_WITH_OUTPUT,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    ({ person, group }) =>
      runTool("balancia_balance_with", principal, (actor) =>
        balanceWith(actor, person, group),
      ),
  );
}

async function balanceWith(
  actor: UserActor,
  reference: string,
  inGroup: string | undefined,
) {
  if (meansSelf(reference)) {
    throw new ToolFailure(
      "That is the connected account itself. Name somebody else.",
    );
  }

  const listed = (
    await listGroupsForUser(actor.userId, { groupId: actor.tokenGroupId })
  ).filter(
    (group) =>
      actor.tokenGroupId === undefined || group.id === actor.tokenGroupId,
  );
  const groups = listed.slice(0, READ_GROUPS);
  const lookIn = inGroup
    ? new Set([(await resolveGroup(actor, inGroup)).groupId])
    : new Set(groups.map((group) => group.id));

  const seats: Seat[] =
    groups.length === 0
      ? []
      : await getDb()
          .select({
            id: participants.id,
            groupId: participants.groupId,
            name: participants.displayName,
            userId: participants.userId,
          })
          .from(participants)
          .where(
            and(
              inArray(
                participants.groupId,
                groups.map((group) => group.id),
              ),
              isNull(participants.removedAt),
            ),
          );

  const { account: target, name } = findPerson(
    seats.filter((seat) => lookIn.has(seat.groupId)),
    reference,
    actor.userId,
    new Map(groups.map((group) => [group.id, group.name])),
  );

  // Every group in which both the account and that person have a seat now,
  // in the order Home lists them: live first, most recently active first.
  const shared = groups.flatMap((group) => {
    const theirs = seats.find(
      (seat) => seat.groupId === group.id && seat.userId === target,
    );
    return theirs && group.participantId
      ? [{ group, mine: group.participantId, theirs }]
      : [];
  });

  const balances = await loadBalancesForGroups(
    shared.map(({ group }) => ({
      id: group.id,
      currencyMode: group.currencyMode,
      baseCurrency: group.baseCurrency,
    })),
  );

  return {
    person: { name: shown(name) },
    groups: shared.map(({ group, mine, theirs }) => {
      const book = balances.get(group.id);
      return {
        group: { id: group.id, name: shown(group.name) },
        archived: group.archivedAt !== null,
        them: { memberId: theirs.id, name: theirs.name },
        you: { memberId: mine },
        currencies: book
          ? standing(
              book.currencies,
              book.suggestionsByCurrency,
              mine,
              theirs.id,
            )
          : [],
      };
    }),
    groupsNotRead: listed.length - groups.length,
    note: "betweenYou is what each group's settle-up plan has pass between the two of you: positive, they pay you; negative, you pay them. It is worked out from everybody's balances, so it can move when anybody in the group adds something. yourBalance and theirBalance are each one's position in that group: positive is owed money, negative owes it. Nothing here is added across groups or currencies; settle up inside each group.",
    guests: GUESTS,
  };
}

/**
 * The account behind the seat the words mean — or a refusal that says why
 * there is none, or which of several was meant.
 *
 * Returns the account id, which the caller uses to find the person's other
 * seats and never hands on, and the name of the seat the words found.
 */
export function findPerson(
  seats: readonly Seat[],
  reference: string,
  self: string,
  groupNames: ReadonlyMap<string, string>,
): { account: string; name: string } {
  const ref = reference.trim();
  const where = (seat: Seat) =>
    `"${shown(seat.name)}" in "${shown(groupNames.get(seat.groupId) ?? "")}" (${seat.id})`;

  const byId = z.uuid().safeParse(ref).success
    ? seats.filter((seat) => seat.id.toLowerCase() === ref.toLowerCase())
    : null;
  if (byId !== null && byId.length === 0) {
    throw new ToolFailure(
      `Nobody in your groups has the member id ${ref}. balancia_get_group lists a group's members with their ids.`,
    );
  }
  const candidates = byId ?? seats.filter((seat) => nameFits(seat.name, ref));

  const others = candidates.filter((seat) => seat.userId !== self);
  const accounts = new Set(
    others.flatMap((seat) => (seat.userId === null ? [] : [seat.userId])),
  );

  const guests = others.filter((seat) => seat.userId === null);

  // One account, and no guest the words could mean as well. A guest beside it
  // is a second candidate, not a seat of the same person: nothing says it is.
  if (accounts.size === 1 && guests.length === 0) {
    return { account: [...accounts][0]!, name: others[0]!.name };
  }
  if (accounts.size >= 1) {
    throw new ToolFailure(
      `"${shown(ref)}" could be more than one person: ${others.map(where).join("; ")}. Ask the person which they mean, then pass that member id.`,
      { quotesMembers: true },
    );
  }

  if (guests.length > 0) {
    throw new ToolFailure(
      `${guests.map(where).join("; ")} ${guests.length === 1 ? "is a guest" : "are guests"} without a Balancia account, so ${guests.length === 1 ? "they cannot be" : "none can be"} matched across groups. Use balancia_get_group for a guest's balance in their group.`,
      { quotesMembers: true },
    );
  }
  if (candidates.length > 0) {
    throw new ToolFailure(
      "That is the connected account itself. Name somebody else.",
    );
  }
  throw new ToolFailure(
    `Nobody in your groups is called "${shown(ref)}". balancia_get_group lists a group's members with their ids.`,
    { quotesMembers: true },
  );
}

/**
 * One group's figures for the two of them, a currency at a time: a currency
 * where neither has a balance and nothing passes between them is left out.
 */
export function standing(
  currencies: readonly CurrencyBalances[],
  plans: ReadonlyMap<string, readonly RepaymentSuggestion[]>,
  mine: string,
  theirs: string,
) {
  return currencies.flatMap((entry) => {
    const of = (id: string) =>
      entry.balances.find((row) => row.participantId === id)?.amount ?? 0n;
    const between = (plans.get(entry.currency) ?? []).reduce(
      (sum, transfer) =>
        transfer.fromParticipantId === theirs &&
        transfer.toParticipantId === mine
          ? sum + transfer.amount
          : transfer.fromParticipantId === mine &&
              transfer.toParticipantId === theirs
            ? sum - transfer.amount
            : sum,
      0n,
    );
    const yours = of(mine);
    const theirsBalance = of(theirs);
    if (between === 0n && yours === 0n && theirsBalance === 0n) return [];
    return [
      {
        currency: entry.currency,
        betweenYou: balanceText(between, entry.currency),
        yourBalance: balanceText(yours, entry.currency),
        theirBalance: balanceText(theirsBalance, entry.currency),
      },
    ];
  });
}
