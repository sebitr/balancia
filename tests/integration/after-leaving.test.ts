import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { serializeActivity } from "@/app/api/mobile";
import { getDb } from "@/lib/db/client";
import {
  activityEvents,
  agentClients,
  agentGrants,
  notifications,
} from "@/lib/db/schema";
import { listGroupActivity } from "@/modules/activity/service";
import { listConnections } from "@/modules/agent-access/grants";
import { createApiToken, listApiTokens } from "@/modules/api-tokens/service";
import {
  createExpense,
  getLatestEntryForUser,
  updateExpense,
} from "@/modules/expenses/service";
import { createMember } from "@/modules/join/service";
import { leaveGroup } from "@/modules/groups/service";
import {
  listQuietGroups,
  setGroupMuted,
} from "@/modules/notifications/service";
import {
  listPayoutAddressesOwed,
  listPayoutsOwed,
  replacePayoutMethods,
  savePayoutAddress,
} from "@/modules/payouts/service";
import { authorizeGroup } from "@/lib/security/authorization";
import {
  createTestGroup,
  createTestUser,
  isoToday,
} from "../helpers/factories";

/**
 * What still passes between a group and somebody who has left it.
 *
 * Leaving takes the membership away and keeps the place, account and all, so
 * that Restore can put it back and history keeps its names. So a query that
 * finds a person's groups through `participants.user_id` finds the ones they
 * have left as well, and goes on reading them: these are the ones that did.
 */

const IBAN = "CH9300762011623852957";

/** Ada's flat, where Ben shared a dinner that came to nothing, and left. */
async function setup() {
  const ada = await createTestUser({ name: "Ada" });
  const ben = await createTestUser({ name: "Ben" });
  const group = await createTestGroup(ada, { name: "Flat" });
  const joined = await createMember({
    groupId: group.groupId,
    userId: ben.userId,
    displayName: "Ben",
  });
  if (joined.status === "taken") throw new Error("unexpected");
  const benId = joined.participantId;
  const dinner = (description: string) => ({
    description,
    notes: "",
    category: "",
    amount: "3000",
    currency: "EUR",
    exchangeRate: "",
    expenseDate: isoToday(),
    payers: [{ participantId: benId, amount: "3000" }],
    splitMethod: "equal" as const,
    splitEntries: [{ participantId: benId }],
  });
  const expenseId = await createExpense(group.access, dinner("Dinner"));
  const leave = async () =>
    leaveGroup(await authorizeGroup(ben, group.groupId));
  return { ben, benId, group, expenseId, dinner, leave };
}

describe("somebody who has left a group", () => {
  it("is shown none of its entries as their latest", async () => {
    const { ben, group, expenseId, dinner, leave } = await setup();
    expect((await getLatestEntryForUser(ben.userId))?.description).toBe(
      "Dinner",
    );

    await leave();
    // Still on the old entry, which the group can go on correcting.
    await updateExpense(group.access, expenseId, dinner("Written since"));

    expect(await getLatestEntryForUser(ben.userId)).toBeNull();
  });

  it("is shown the latest entry of a group they are still in", async () => {
    const { ben, leave } = await setup();
    const own = await createTestGroup(ben, { name: "Ben's" });
    await createExpense(own.access, {
      description: "Older, and mine",
      notes: "",
      category: "",
      amount: "100",
      currency: "EUR",
      exchangeRate: "",
      expenseDate: isoToday(-9),
      payers: [{ participantId: own.ownerParticipantId, amount: "100" }],
      splitMethod: "equal",
      splitEntries: [{ participantId: own.ownerParticipantId }],
    });
    await leave();

    expect((await getLatestEntryForUser(ben.userId))?.description).toBe(
      "Older, and mine",
    );
  });

  it("no longer shows the group how to pay them", async () => {
    const { ben, benId, group, leave } = await setup();
    const save = async () => {
      await replacePayoutMethods({ userId: ben.userId }, [
        { method: "iban", detail: IBAN },
      ]);
      await savePayoutAddress(
        { userId: ben.userId },
        {
          street: "Bahnhofstrasse",
          buildingNumber: "12",
          postalCode: "3920",
          town: "Zermatt",
          country: "CH",
        },
      );
    };
    await save();
    expect((await listPayoutsOwed(group.groupId, [benId])).size).toBe(1);
    expect((await listPayoutAddressesOwed(group.groupId, [benId])).size).toBe(
      1,
    );

    await leave();

    expect((await listPayoutsOwed(group.groupId, [benId])).size).toBe(0);
    expect((await listPayoutAddressesOwed(group.groupId, [benId])).size).toBe(
      0,
    );
  });

  it("is not told what a group they had muted is called now", async () => {
    const { ben, group, leave } = await setup();
    await setGroupMuted(ben.userId, group.groupId, true);
    expect(await listQuietGroups(ben.userId)).toHaveLength(1);

    await leave();

    expect(await listQuietGroups(ben.userId)).toEqual([]);
  });

  it("is not told what the group a key or an assistant is for is called now", async () => {
    const { ben, group, leave } = await setup();
    await createApiToken(ben.userId, {
      name: "Script",
      scope: "read",
      groupId: group.groupId,
    });
    const [client] = await getDb()
      .insert(agentClients)
      .values({ name: "Assistant", redirectUris: ["https://a.test/back"] })
      .returning({ id: agentClients.id });
    await getDb()
      .insert(agentGrants)
      .values({
        userId: ben.userId,
        clientId: client.id,
        groupId: group.groupId,
        scope: "read",
        accessTokenHash: randomUUID(),
        accessExpiresAt: new Date(Date.now() + 60_000),
        refreshTokenHash: randomUUID(),
        refreshExpiresAt: new Date(Date.now() + 60_000),
      });
    const names = async () => [
      ...(await listApiTokens(ben.userId)).map((key) => key.groupName),
      ...(await listConnections(ben.userId)).map((one) => one.groupName),
    ];
    expect(await names()).toEqual(["Flat", "Flat"]);

    await leave();

    // Both still listed, so that both can still be revoked.
    expect(await names()).toEqual([null, null]);
  });
});

/** An account's name is not always the one a group knows its owner by. */
describe("what a group calls somebody", () => {
  it("is their name in it, in its notifications and its activity", async () => {
    const ada = await createTestUser({ name: "Ada" });
    const maxine = await createTestUser({ name: "Maxine Account" });
    const group = await createTestGroup(ada, { name: "Flat" });
    const joined = await createMember({
      groupId: group.groupId,
      userId: maxine.userId,
      displayName: "Mum",
    });
    if (joined.status === "taken") throw new Error("unexpected");
    await getDb().delete(activityEvents);

    await createExpense(await authorizeGroup(maxine, group.groupId), {
      description: "Dinner",
      notes: "",
      category: "",
      amount: "3000",
      currency: "EUR",
      exchangeRate: "",
      expenseDate: isoToday(),
      payers: [{ participantId: joined.participantId, amount: "3000" }],
      splitMethod: "equal",
      splitEntries: [
        { participantId: joined.participantId },
        { participantId: group.ownerParticipantId },
      ],
    });

    const lines = await listGroupActivity(group.groupId, { raw: true });
    expect(lines.map((line) => line.actorLabel)).toEqual(["Mum"]);
    const told = await getDb()
      .select({ by: notifications.actorLabel })
      .from(notifications)
      .where(eq(notifications.userId, ada.userId));
    expect(told).toEqual([{ by: "Mum" }]);
  });

  it("does not pass on the id of a copy made of it", () => {
    const line = {
      id: randomUUID(),
      entityType: "group",
      entityId: randomUUID(),
      metadata: null,
      actorLabel: "Ada",
      actorType: "user" as const,
      actorParticipantId: null,
      createdAt: new Date(),
    };
    expect(
      serializeActivity({ ...line, action: "group.copied" }).entityId,
    ).toBeNull();
    expect(
      serializeActivity({ ...line, action: "group.updated" }).entityId,
    ).toBe(line.entityId);
  });
});
