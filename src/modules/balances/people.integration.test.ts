import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { groupMembers, participants } from "@/lib/db/schema";
import { authorizeGroup, type UserActor } from "@/lib/security/authorization";
import { createExpense } from "@/modules/expenses/service";
import { setGroupArchived } from "@/modules/groups/service";
import {
  addTestParticipant,
  createTestGroup,
  createTestUser,
  isoToday,
  type TestGroup,
} from "../../../tests/helpers/factories";
import { loadHomeOverview } from "./overview";
import { loadPeople, loadPerson } from "./people";

/**
 * The people view against PostgreSQL.
 *
 * What a unit test cannot say: that a person is found only through a group the
 * reader is in, that the figures are the ones each group's own plan gives, and
 * that nothing which leaves here names an account.
 */

async function join(group: TestGroup, user: UserActor, name = user.name) {
  const db = getDb();
  const [seat] = await db
    .insert(participants)
    .values({
      groupId: group.groupId,
      displayName: name,
      email: user.email,
      userId: user.userId,
    })
    .returning({ id: participants.id });
  await db.insert(groupMembers).values({
    groupId: group.groupId,
    userId: user.userId,
    participantId: seat!.id,
    role: "member",
  });
  return seat!.id;
}

/** `payer` pays, and `owing` owes the whole of it. */
function lend(
  group: TestGroup,
  payer: string,
  owing: string,
  amount: string,
  currency = "CHF",
) {
  return createExpense(group.access, {
    description: "Dinner",
    notes: "",
    category: "",
    amount,
    currency,
    exchangeRate: "",
    expenseDate: isoToday(),
    payers: [{ participantId: payer, amount }],
    splitMethod: "equal",
    splitEntries: [{ participantId: owing }],
  });
}

/** Ada and Grace share a flat and a trip; only Ada knows Ben's club. */
async function seed() {
  const ada = await createTestUser({ name: "Ada" });
  const grace = await createTestUser({ name: "Grace" });
  const flat = await createTestGroup(ada, { name: "Flat" });
  const ski = await createTestGroup(ada, { name: "Ski" });
  const graceInFlat = await join(flat, grace);
  const graceInSki = await join(ski, grace, "Gracie");

  await lend(flat, flat.ownerParticipantId, graceInFlat, "4250");
  await lend(ski, graceInSki, ski.ownerParticipantId, "1000");
  return { ada, grace, flat, ski, graceInFlat, graceInSki };
}

describe("loadPeople", () => {
  it("gathers one account from every group, each way round", async () => {
    const { ada, grace, graceInSki } = await seed();

    const mine = await loadPeople(
      ada.userId,
      await loadHomeOverview(ada.userId),
    );
    expect(mine.needsYou).toHaveLength(1);
    expect(mine.needsYou[0]).toMatchObject({
      handle: graceInSki,
      name: "Gracie",
      guest: false,
      totals: [
        {
          currency: "CHF",
          owedToYou: { amount: 4250n },
          youOwe: { amount: 1000n },
        },
      ],
    });

    // The same two repayments, seen from the other end.
    const theirs = await loadPeople(
      grace.userId,
      await loadHomeOverview(grace.userId),
    );
    expect(theirs.needsYou[0]!.totals).toMatchObject([
      { owedToYou: { amount: 1000n }, youOwe: { amount: 4250n } },
    ]);
  });

  it("comes to the total Home shows above it", async () => {
    const { ada, flat } = await seed();
    const ben = await addTestParticipant(flat.groupId, "Ben");
    await lend(flat, flat.ownerParticipantId, ben, "700");

    const overview = await loadHomeOverview(ada.userId);
    const { needsYou, owesYou } = await loadPeople(ada.userId, overview);
    const sum = [...needsYou, ...owesYou]
      .flatMap((person) => person.totals)
      .reduce(
        (net, total) => net + total.owedToYou.amount - total.youOwe.amount,
        0n,
      );

    expect(sum).toBe(4250n - 1000n + 700n);
    expect(overview.currencyTotals).toMatchObject([
      { owedToYou: { amount: 4950n }, youOwe: { amount: 1000n } },
    ]);
  });

  it("hands over no account id", async () => {
    const { ada, grace } = await seed();
    const people = await loadPeople(
      ada.userId,
      await loadHomeOverview(ada.userId),
    );
    const sent = JSON.stringify(people, (_, value: unknown) =>
      typeof value === "bigint" ? value.toString() : value,
    );
    expect(sent).not.toContain(grace.userId);
    expect(sent).not.toContain(grace.email);
  });
});

describe("loadPerson", () => {
  it("opens on any of their places, and is the same person from each", async () => {
    const { ada, graceInFlat, graceInSki } = await seed();
    const one = await loadPerson(ada.userId, graceInFlat);
    const two = await loadPerson(ada.userId, graceInSki);

    expect(one).toEqual(two);
    expect(one!.places.map((place) => place.group.name)).toEqual([
      "Flat",
      "Ski",
    ]);
  });

  it("answers nothing for somebody the reader shares no group with", async () => {
    const { grace, ada } = await seed();
    const club = await createTestGroup(ada, { name: "Club" });
    const ben = await addTestParticipant(club.groupId, "Ben");

    expect(await loadPerson(ada.userId, ben)).not.toBeNull();
    expect(await loadPerson(grace.userId, ben)).toBeNull();
  });

  it("shows only the groups the two share", async () => {
    const { ada, grace, graceInFlat } = await seed();
    const elsewhere = await createTestGroup(grace, { name: "Grace's own" });
    await lend(
      elsewhere,
      elsewhere.ownerParticipantId,
      await addTestParticipant(elsewhere.groupId, "Ada"),
      "9900",
    );

    const person = await loadPerson(ada.userId, graceInFlat);
    expect(person!.places.map((place) => place.group.name)).toEqual([
      "Flat",
      "Ski",
    ]);
  });

  it("answers nothing for the reader's own place, or for no id at all", async () => {
    const { ada, flat } = await seed();
    expect(await loadPerson(ada.userId, flat.ownerParticipantId)).toBeNull();
    expect(await loadPerson(ada.userId, randomUUID())).toBeNull();
    expect(await loadPerson(ada.userId, "grace")).toBeNull();
    // An account id is not a way to name somebody.
    expect(await loadPerson(ada.userId, ada.userId)).toBeNull();
  });

  it("lists an archived group and claims nothing about it", async () => {
    const { ada, ski, graceInFlat } = await seed();
    await setGroupArchived(await authorizeGroup(ada, ski.groupId), true);

    const person = await loadPerson(ada.userId, graceInFlat);
    expect(person!.places.map((place) => place.group.name)).toEqual(["Flat"]);
    expect(person!.archived).toMatchObject([
      { group: { name: "Ski" }, amounts: [] },
    ]);
    expect(person!.totals).toMatchObject([{ youOwe: { amount: 0n } }]);
  });

  it("leaves out a place folded into another", async () => {
    const { ada, flat } = await seed();
    const kept = await addTestParticipant(flat.groupId, "Ben");
    const folded = await addTestParticipant(flat.groupId, "Benjamin");
    await getDb()
      .update(participants)
      .set({ mergedIntoId: kept, removedAt: new Date() })
      .where(eq(participants.id, folded));

    expect(await loadPerson(ada.userId, folded)).toBeNull();
  });
});
