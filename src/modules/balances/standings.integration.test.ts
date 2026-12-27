import { describe, expect, it } from "vitest";
import { getDb, getPool } from "@/lib/db/client";
import {
  expensePayers,
  expenseShares,
  expenses,
  settlements,
} from "@/lib/db/schema";
import {
  addTestParticipant,
  createTestGroup,
  createTestUser,
  isoToday,
} from "../../../tests/helpers/factories";
import { loadBalancesForGroups, loadGroupBalances } from "./service";

/**
 * The balances of many groups, which PostgreSQL adds up, against the balances
 * of one, which the engine adds up entry by entry.
 *
 * They are two routes to one number, and Home shows the first while the group
 * shows the second. So the second is the oracle for the first here, over
 * ledgers with everything in them that the summing could get wrong: currencies
 * mixed in one group, a conversion on some entries and not on others, income,
 * an uneven split, a deleted entry, a repayment.
 */

/** Small and seeded, so a failure is the same failure on the next run. */
function randomly(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state * 48271) % 2147483647;
    return state % below;
  };
}

/** Cuts an amount into as many parts as there are people, unevenly. */
function cut(total: bigint, people: string[], pick: (below: number) => number) {
  let left = total;
  return people.map((participantId, index) => {
    const part =
      index === people.length - 1 ? left : (left * BigInt(pick(100))) / 100n;
    left -= part;
    return { participantId, part };
  });
}

type Setup = Awaited<ReturnType<typeof createTestGroup>>;

async function fill(
  group: Setup,
  people: string[],
  entries: number,
  pick: (below: number) => number,
): Promise<void> {
  const db = getDb();
  const converts = group.access.group.currencyMode === "converted";
  for (let index = 0; index < entries; index += 1) {
    const currency = ["EUR", "USD", "JPY", "KWD"][pick(4)]!;
    const amount = BigInt(100 + pick(100_000));
    // An import writes a foreign row with no conversion, and the engine then
    // leaves it in its own currency; both kinds have to come out right.
    const converted =
      converts && currency !== "EUR" && pick(3) > 0
        ? (amount * 3n) / 4n + 1n
        : null;
    const [entry] = await db
      .insert(expenses)
      .values({
        groupId: group.groupId,
        description: `Entry ${index}`,
        amount,
        currency,
        ...(converted === null
          ? {}
          : {
              convertedAmount: converted,
              convertedCurrency: "EUR",
              exchangeRate: "0.75",
              exchangeRateSource: "manual" as const,
              exchangeRateAt: new Date(),
            }),
        direction: pick(4) === 0 ? "in" : "out",
        splitMethod: "exact",
        expenseDate: isoToday(),
        createdByActorType: "user",
        deletedAt: pick(6) === 0 ? new Date() : null,
      })
      .returning({ id: expenses.id });

    for (const table of [expensePayers, expenseShares]) {
      const parts = cut(amount, people, pick);
      const convertedParts =
        converted === null ? null : cut(converted, people, pick);
      await db.insert(table).values(
        parts.map(({ participantId, part }, place) => ({
          expenseId: entry!.id,
          participantId,
          amount: part,
          convertedAmount: convertedParts?.[place]?.part ?? null,
        })),
      );
    }
  }
  await db.insert(settlements).values({
    groupId: group.groupId,
    fromParticipantId: people[0]!,
    toParticipantId: people[1]!,
    amount: 777n,
    currency: "EUR",
    settledOn: isoToday(),
    createdByActorType: "user",
  });
}

async function groupOf(
  actor: Awaited<ReturnType<typeof createTestUser>>,
  currencyMode: "separate" | "converted",
  entries: number,
  seed: number,
) {
  const group = await createTestGroup(actor, { currencyMode });
  const people = [group.ownerParticipantId];
  for (const name of ["Ben", "Chloé"]) {
    people.push(await addTestParticipant(group.groupId, name));
  }
  await fill(group, people, entries, randomly(seed));
  return group;
}

const factsOf = (group: Setup) => ({
  id: group.groupId,
  currencyMode: group.access.group.currencyMode,
  baseCurrency: group.access.group.baseCurrency,
});

/** Everything `pool.query` handed back while `body` ran. */
async function rowsReadBy(body: () => Promise<unknown>): Promise<number> {
  const pool = getPool();
  const original = pool.query;
  let rows = 0;
  pool.query = (async (...args: unknown[]) => {
    const result = await (
      original as unknown as (...a: unknown[]) => Promise<{ rows: unknown[] }>
    ).apply(pool, args);
    rows += result.rows.length;
    return result;
  }) as unknown as typeof pool.query;
  try {
    await body();
  } finally {
    pool.query = original;
  }
  return rows;
}

describe("loadBalancesForGroups", () => {
  it("says of each group what reading its every entry says", async () => {
    const actor = await createTestUser({ name: "Amélie" });
    const all = [
      await groupOf(actor, "separate", 25, 11),
      await groupOf(actor, "converted", 25, 23),
      await groupOf(actor, "converted", 25, 47),
      // Nobody has written anything in this one.
      await createTestGroup(actor),
    ];

    const many = await loadBalancesForGroups(all.map(factsOf));

    for (const group of all) {
      const one = await loadGroupBalances(group.access);
      const standings = many.get(group.groupId);
      expect(standings?.currencies).toEqual(one.currencies);
      expect(standings?.suggestionsByCurrency).toEqual(
        one.suggestionsByCurrency,
      );
      expect(standings?.totalSpend).toEqual(one.totalSpend);
      expect(standings?.participantNames).toEqual(one.participantNames);
      expect(standings?.expenseCount).toBe(
        one.spendingFacts.filter((fact) => fact.direction === "out").length,
      );
    }

    // Guards the guard: the ledgers had something in them to get wrong.
    const converted = await loadGroupBalances(all[1]!.access);
    expect(converted.currencies.length).toBeGreaterThan(1);
    expect(converted.spendingFacts.length).toBeLessThan(25);
  });

  it("reads no more rows for a longer history", async () => {
    const actor = await createTestUser({ name: "Amélie" });
    const group = await groupOf(actor, "separate", 40, 5);
    const read = () => loadBalancesForGroups([factsOf(group)]);

    const before = await rowsReadBy(read);
    const people = [...(await read()).get(group.groupId)!.participantNames];
    await fill(
      group,
      people.map(([id]) => id),
      40,
      randomly(5),
    );
    const after = await rowsReadBy(read);

    expect(before).toBeGreaterThan(0);
    // The one more repayment `fill` writes; repayments are read as rows.
    expect(after).toBe(before + 1);
  });

  it("refuses a group whose payers and shares do not add up", async () => {
    const actor = await createTestUser({ name: "Amélie" });
    const group = await groupOf(actor, "separate", 3, 9);
    const [entry] = await getDb()
      .insert(expenses)
      .values({
        groupId: group.groupId,
        description: "Half an edit",
        amount: 1000n,
        currency: "EUR",
        splitMethod: "exact",
        expenseDate: isoToday(),
        createdByActorType: "user",
      })
      .returning({ id: expenses.id });
    await getDb().insert(expensePayers).values({
      expenseId: entry!.id,
      participantId: group.ownerParticipantId,
      amount: 1000n,
    });

    await expect(loadBalancesForGroups([factsOf(group)])).rejects.toThrow(
      /unbalanced/,
    );
  });
});
