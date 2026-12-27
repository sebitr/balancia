import { describe, expect, it } from "vitest";
import { getPool } from "@/lib/db/client";
import { authorizeGroup } from "@/lib/security/authorization";
import { createExpense } from "@/modules/expenses/service";
import {
  createGroup,
  listGroupsForUser,
  listParticipants,
  setGroupArchived,
} from "@/modules/groups/service";
import { createSettlement } from "@/modules/settlements/service";
import { createTestUser, isoToday } from "../../../tests/helpers/factories";
import { loadHomeOverview, loadPositionsAmong } from "./overview";

/**
 * The home screen's read model, end to end against PostgreSQL.
 *
 * The parts worth exercising here are the ones derived rather than stored: who
 * the user owes, which bucket a group lands in, and whether the "nothing
 * outstanding" footnote can date itself. None of that is visible to a unit
 * test with hand-built positions.
 */

const BASE = {
  description: "",
  currencyMode: "separate" as const,
  timezone: "UTC",
};

/** Amélie pays, and the cost is split — so everyone else ends up owing her. */
async function groupWhereOwed(
  actor: Awaited<ReturnType<typeof createTestUser>>,
  name: string,
  others: string[],
  /** Minor units. */
  amount: string,
) {
  const created = await createGroup(actor, {
    ...BASE,
    name,
    ownerDisplayName: "Amélie",
    participantNames: others,
  });
  const access = await authorizeGroup(actor, created.id);
  const people = await listParticipants(created.id);

  await createExpense(access, {
    description: "Dinner",
    notes: "",
    category: "",
    amount,
    currency: "EUR",
    exchangeRate: "",
    expenseDate: isoToday(),
    payers: [{ participantId: created.participantId, amount }],
    splitMethod: "equal",
    splitEntries: people.map((person) => ({ participantId: person.id })),
  });

  return { created, people, access };
}

/** The mirror image: someone else pays, so Amélie owes them. */
async function groupWhereOwing(
  actor: Awaited<ReturnType<typeof createTestUser>>,
  name: string,
  others: string[],
  /** Minor units. */
  amount: string,
) {
  const created = await createGroup(actor, {
    ...BASE,
    name,
    ownerDisplayName: "Amélie",
    participantNames: others,
  });
  const access = await authorizeGroup(actor, created.id);
  const people = await listParticipants(created.id);
  const payer = people.find((person) => person.displayName === others[0]);

  await createExpense(access, {
    description: "Rent",
    notes: "",
    category: "",
    amount,
    currency: "EUR",
    exchangeRate: "",
    expenseDate: isoToday(),
    payers: [{ participantId: payer!.id, amount }],
    splitMethod: "equal",
    splitEntries: people.map((person) => ({ participantId: person.id })),
  });

  return { created, people, access };
}

describe("loadHomeOverview", () => {
  it("puts a group the user owes in under Needs you, largest debt first", async () => {
    const actor = await createTestUser({ name: "Amélie" });
    await groupWhereOwing(actor, "Small", ["Mika"], "2000");
    await groupWhereOwing(actor, "Large", ["Mika"], "20000");

    const overview = await loadHomeOverview(actor.userId);

    expect(overview.buckets.needsYou.map((p) => p.group.name)).toEqual([
      "Large",
      "Small",
    ]);
    expect(overview.buckets.youAreOwed).toHaveLength(0);
  });

  it("names the single person the user owes", async () => {
    const actor = await createTestUser({ name: "Amélie" });
    await groupWhereOwing(actor, "Flatshare", ["Mika"], "20000");

    const [position] = (await loadHomeOverview(actor.userId)).buckets.needsYou;

    expect(position.owedTo).toEqual({ kind: "single", name: "Mika" });
  });

  it("says whom the user settles with, signed from their side, and what the group spent", async () => {
    const actor = await createTestUser({ name: "Amélie" });
    const owing = await groupWhereOwing(actor, "Flatshare", ["Mika"], "20000");
    await groupWhereOwed(actor, "Dinner club", ["Ravi", "Jonas"], "9000");

    const overview = await loadHomeOverview(actor.userId);
    const [flat] = overview.buckets.needsYou;
    const [club] = overview.buckets.youAreOwed;

    const mika = owing.people.find((person) => person.displayName === "Mika");
    expect(flat?.settleWith).toEqual([
      {
        participantId: mika!.id,
        name: "Mika",
        amount: { amount: -10000n, currency: "EUR" },
      },
    ]);
    expect(flat?.expenseCount).toBe(1);
    expect(flat?.totalSpent).toEqual([{ amount: 20000n, currency: "EUR" }]);

    // Owed by two, each a positive figure, largest first.
    expect(club?.settleWith.map((party) => party.amount)).toEqual([
      { amount: 3000n, currency: "EUR" },
      { amount: 3000n, currency: "EUR" },
    ]);
    expect(club?.settleWith.map((party) => party.name).sort()).toEqual([
      "Jonas",
      "Ravi",
    ]);
  });

  /*
   * `simplifyDebts` exists to minimise transfers, so most multi-person groups
   * still leave the user with one person to pay — which is why the clarifier
   * names somebody far more often than it counts them. Reaching "several"
   * takes a debt no single creditor is owed enough to absorb: here Amélie owes
   * three people 1.00 each, and no pairing can merge them.
   */
  it("counts them instead when no single payment can clear the debt", async () => {
    const actor = await createTestUser({ name: "Amélie" });
    const created = await createGroup(actor, {
      ...BASE,
      name: "Office lunches",
      ownerDisplayName: "Amélie",
      participantNames: ["Mika", "Jonas", "Ravi"],
    });
    const access = await authorizeGroup(actor, created.id);
    const people = await listParticipants(created.id);

    for (const name of ["Mika", "Jonas", "Ravi"]) {
      const payer = people.find((person) => person.displayName === name);
      await createExpense(access, {
        description: `Lunch with ${name}`,
        notes: "",
        category: "",
        amount: "200",
        currency: "EUR",
        exchangeRate: "",
        expenseDate: isoToday(),
        payers: [{ participantId: payer!.id, amount: "200" }],
        splitMethod: "equal",
        // Shared with Amélie alone, so each lunch leaves its payer 1.00 up.
        splitEntries: [
          { participantId: created.participantId },
          { participantId: payer!.id },
        ],
      });
    }

    const overview = await loadHomeOverview(actor.userId);
    const position = overview.buckets.needsYou.find(
      (p) => p.group.id === created.id,
    );

    expect(position?.owedTo).toEqual({ kind: "several", count: 3 });
  });

  it("leaves a creditor without a counterparty to chase", async () => {
    const actor = await createTestUser({ name: "Amélie" });
    await groupWhereOwed(actor, "Lisbon", ["Mika"], "10000");

    const [position] = (await loadHomeOverview(actor.userId)).buckets
      .youAreOwed;

    expect(position.group.name).toBe("Lisbon");
    expect(position.owedTo).toBeNull();
  });

  it("reports square everywhere, and dates it, once the debt is settled", async () => {
    const actor = await createTestUser({ name: "Amélie" });
    const { created, people, access } = await groupWhereOwing(
      actor,
      "Chalet",
      ["Mika"],
      "10000",
    );
    const mika = people.find((person) => person.displayName === "Mika");

    await createSettlement(access, {
      fromParticipantId: created.participantId,
      toParticipantId: mika!.id,
      amount: "5000",
      currency: "EUR",
      exchangeRate: "",
      settledOn: isoToday(),
      notes: "",
    });

    const overview = await loadHomeOverview(actor.userId);

    expect(overview.buckets.needsYou).toHaveLength(0);
    expect(overview.buckets.youAreOwed).toHaveLength(0);
    expect(overview.buckets.settled.map((p) => p.group.name)).toEqual([
      "Chalet",
    ]);
    // Square, and square because things were recorded and paid back.
    expect(overview.buckets.settled[0]?.hasEntries).toBe(true);
    // The footnote can only say "last cleared … in Chalet" if this is here.
    expect(overview.lastCleared?.groupName).toBe("Chalet");
  });

  it("has nothing to date when the user has never settled anything", async () => {
    const actor = await createTestUser({ name: "Amélie" });
    await createGroup(actor, {
      ...BASE,
      name: "Brand new",
      ownerDisplayName: "Amélie",
    });

    const overview = await loadHomeOverview(actor.userId);

    expect(overview.buckets.settled).toHaveLength(1);
    // Nothing outstanding, and nothing recorded either: the home screen says
    // "No expenses yet" for this one rather than "Settled".
    expect(overview.buckets.settled[0]?.hasEntries).toBe(false);
    expect(overview.lastCleared).toBeNull();
  });

  /**
   * The home screen must not get more expensive per group.
   *
   * It used to: the balances were loaded one group at a time, five queries
   * each, so somebody in a dozen groups paid sixty-one round trips for a
   * screen that is dynamic and renders on every visit. Counting is the only
   * way to state that, because the result is identical either way — the bug
   * was never visible in an assertion about balances, only in the clock.
   */
  it("costs the same number of queries however many groups there are", async () => {
    const actor = await createTestUser({ name: "Amélie" });
    await groupWhereOwing(actor, "First", ["Mika"], "1000");

    const pool = getPool();
    const original = pool.query.bind(pool);
    let queries = 0;
    const counting = ((...args: Parameters<typeof original>) => {
      queries += 1;
      return original(...args);
    }) as typeof pool.query;

    pool.query = counting;
    try {
      await loadHomeOverview(actor.userId);
      const withOneGroup = queries;

      pool.query = original;
      await groupWhereOwing(actor, "Second", ["Jonas"], "2000");
      await groupWhereOwing(actor, "Third", ["Ravi"], "3000");
      await groupWhereOwed(actor, "Fourth", ["Sam"], "4000");

      queries = 0;
      pool.query = counting;
      await loadHomeOverview(actor.userId);
      const withFourGroups = queries;

      // Guards the guard: if the counter ever stopped seeing the queries —
      // a driver that pooled differently, a mock left in place — both numbers
      // would be zero and this test would pass while measuring nothing.
      expect(withOneGroup).toBeGreaterThan(0);
      expect(withFourGroups).toBe(withOneGroup);
    } finally {
      pool.query = original;
    }
  });

  /**
   * An archived group is listed, and its ledger is not read.
   *
   * Nothing shows its figures — the home list gives it a word where an amount
   * would go, the switcher leaves it out, the totals skip it — so summing its
   * whole history on every visit was work nobody saw. The batched reads cost
   * the same number of queries either way, so what is checked is whose rows
   * they asked for.
   */
  it("lists an archived group without reading its ledger", async () => {
    const actor = await createTestUser({ name: "Amélie" });
    await groupWhereOwing(actor, "Flatshare", ["Mika"], "1000");
    const archived = await groupWhereOwing(actor, "Lisbon", ["Jonas"], "5000");
    await setGroupArchived(archived.access, true);

    const pool = getPool();
    const original = pool.query;
    const ledgerParameters: unknown[] = [];
    pool.query = ((...args: Parameters<typeof original>) => {
      const [first, second] = args as unknown[];
      const text =
        typeof first === "string" ? first : (first as { text: string }).text;
      if (text.includes('"expense_payers"')) {
        ledgerParameters.push(
          ...(Array.isArray(second)
            ? second
            : ((first as { values?: unknown[] }).values ?? [])),
        );
      }
      return original.apply(pool, args);
    }) as typeof pool.query;

    let overview: Awaited<ReturnType<typeof loadHomeOverview>>;
    try {
      overview = await loadHomeOverview(actor.userId);
    } finally {
      pool.query = original;
    }

    // Guards the guard: the live group's ledger was read, and seen being read.
    expect(ledgerParameters).toContain(overview.buckets.needsYou[0]?.group.id);
    expect(ledgerParameters).not.toContain(archived.created.id);

    expect(overview.buckets.archived).toHaveLength(1);
    expect(overview.buckets.archived[0]).toMatchObject({
      group: { name: "Lisbon" },
      amounts: [],
      net: null,
      owedTo: null,
      // Unread, so unknown — never a claim that it is empty.
      hasEntries: null,
      settleWith: [],
      expenseCount: null,
      totalSpent: [],
    });
    expect(overview.buckets.needsYou.map((p) => p.group.name)).toEqual([
      "Flatshare",
    ]);
  });
});

describe("loadPositionsAmong", () => {
  /*
   * The command palette reads only the groups whose name matches, and shows
   * them as the sidebar does. That is only honest if each position is the one
   * the whole overview computes — so it is compared with it here, figure for
   * figure, conversion and creditor included.
   */
  it("gives each group the position the whole overview gives it", async () => {
    const actor = await createTestUser({ name: "Amélie" });
    const owing = await groupWhereOwing(actor, "Flatshare", ["Mika"], "20000");
    await groupWhereOwed(actor, "Lisbon", ["Mika", "Jonas"], "9000");

    const overview = await loadHomeOverview(actor.userId, {
      preferredCurrency: "EUR",
    });
    const all = await listGroupsForUser(actor.userId);
    const among = await loadPositionsAmong(
      all.filter((group) => group.id === owing.created.id),
      { preferredCurrency: "EUR" },
    );

    expect(among).toEqual(
      overview.buckets.needsYou.filter(
        (position) => position.group.id === owing.created.id,
      ),
    );
    expect(among?.[0]?.owedTo).toEqual({ kind: "single", name: "Mika" });
  });

  it("declines without a stated currency, which depends on every group", async () => {
    const actor = await createTestUser({ name: "Amélie" });
    await groupWhereOwing(actor, "Flatshare", ["Mika"], "20000");
    const all = await listGroupsForUser(actor.userId);

    expect(await loadPositionsAmong(all, { preferredCurrency: null })).toBe(
      null,
    );
  });
});

describe("loadHomeOverview, limited to one group", () => {
  it("gives that group the position the full load gives it, and reads no other ledger", async () => {
    const actor = await createTestUser({ name: "Amélie" });
    const owing = await groupWhereOwing(actor, "Flatshare", ["Mika"], "4000");
    await groupWhereOwed(actor, "Trip", ["Jonas"], "9000");
    const archived = await groupWhereOwing(actor, "Old", ["Ravi"], "500");
    await setGroupArchived(archived.access, true);

    const full = await loadHomeOverview(actor.userId);

    const pool = getPool();
    const original = pool.query;
    const ledgerParameters: unknown[] = [];
    pool.query = ((...args: Parameters<typeof original>) => {
      const [first, second] = args as unknown[];
      const text =
        typeof first === "string" ? first : (first as { text: string }).text;
      if (text.includes('"expense_payers"')) {
        ledgerParameters.push(
          ...(Array.isArray(second)
            ? second
            : ((first as { values?: unknown[] }).values ?? [])),
        );
      }
      return original.apply(pool, args);
    }) as typeof pool.query;

    let pinned: Awaited<ReturnType<typeof loadHomeOverview>>;
    try {
      pinned = await loadHomeOverview(actor.userId, {
        onlyGroupId: owing.created.id,
      });
    } finally {
      pool.query = original;
    }

    // Guards the guard: the pinned group's ledger was read, and seen read.
    // Once for the payers and once for the shares, in the one statement.
    expect(new Set(ledgerParameters)).toEqual(new Set([owing.created.id]));

    const fullPosition = full.buckets.needsYou.find(
      (p) => p.group.id === owing.created.id,
    );
    expect(pinned.buckets.needsYou).toHaveLength(1);
    expect(pinned.buckets.needsYou[0]).toEqual(fullPosition);
    expect(pinned.buckets.youAreOwed).toHaveLength(0);
    expect(pinned.buckets.settled).toHaveLength(0);
    expect(pinned.buckets.archived).toHaveLength(0);
    expect(pinned.groupCount).toBe(1);
  });

  it("still lists the pinned group as archived, unread, when it is one", async () => {
    const actor = await createTestUser({ name: "Amélie" });
    await groupWhereOwing(actor, "Flatshare", ["Mika"], "4000");
    const archived = await groupWhereOwing(actor, "Old", ["Ravi"], "500");
    await setGroupArchived(archived.access, true);

    const pinned = await loadHomeOverview(actor.userId, {
      onlyGroupId: archived.created.id,
    });

    expect(pinned.buckets.archived.map((p) => p.group.id)).toEqual([
      archived.created.id,
    ]);
    expect(pinned.buckets.needsYou).toHaveLength(0);
  });

  it("returns nothing for a group the user is not in", async () => {
    const actor = await createTestUser({ name: "Amélie" });
    const stranger = await createTestUser({ name: "Zed" });
    const theirs = await groupWhereOwing(stranger, "Theirs", ["Mika"], "100");
    await groupWhereOwing(actor, "Mine", ["Mika"], "4000");

    const pinned = await loadHomeOverview(actor.userId, {
      onlyGroupId: theirs.created.id,
    });

    expect(pinned.groupCount).toBe(0);
    expect(pinned.buckets.needsYou).toHaveLength(0);
  });
});
