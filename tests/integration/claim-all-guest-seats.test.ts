import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { groupMembers, guestSessions, participants } from "@/lib/db/schema";
import { parseGuestCookie } from "@/lib/security/guest-device";
import {
  GUEST_COOKIE_NAME,
  redeemInvitation,
} from "@/lib/security/guest-session";
import { createExpense } from "@/modules/expenses/service";
import { createInvitation, revokeInvitation } from "@/modules/groups/service";
import {
  addTestParticipant,
  createTestGroup,
  createTestUser,
  isoToday,
} from "../helpers/factories";

/**
 * Bringing a device's guest seats into an account, from one checklist.
 *
 * Boards B1–B4 of the people-across-groups design, and the rules of its §3
 * that they touch: nothing is linked before Confirm; holding the link is the
 * proof, so only a seat this device's cookie holds can be claimed, whatever
 * the browser posts; a seat in a group the account is already in is never
 * merged into it; and nobody else's account id reaches the browser.
 */

/** One browser's cookie jar, standing in for `next/headers`. */
const browser = vi.hoisted(() => {
  const jar = new Map<string, string>();
  return {
    jar,
    store: {
      get: (name: string) =>
        jar.has(name) ? { name, value: jar.get(name)! } : undefined,
      set: (name: string, value: string, options?: { maxAge?: number }) => {
        if (value === "" || options?.maxAge === 0) jar.delete(name);
        else jar.set(name, value);
      },
      delete: (name: string) => {
        jar.delete(name);
      },
    },
  };
});

vi.mock("next/headers", () => ({
  cookies: async () => browser.store,
  headers: async () =>
    new Headers({ "user-agent": "vitest", "accept-language": "en" }),
}));

const { keepGuestSession } = await import("@/modules/guests/device");
const { offerGuestSeats } = await import("@/modules/auth/session-handoff");
const { readGuestOffer } = await import("@/modules/auth/cookies");
const { bringSeatsIntoAccount, listBringableSeats } =
  await import("@/modules/guests/bring");

beforeEach(() => {
  browser.jar.clear();
});

/** A group owned by an account, with one seat that has a personal link. */
async function groupWithLink(name: string, seat = "Ben") {
  const owner = await createTestUser({ name: `${name} owner` });
  const group = await createTestGroup(owner, { name });
  const participantId = await addTestParticipant(group.groupId, seat);
  const invitation = await createInvitation(group.access, { participantId });
  return { owner, group, participantId, invitation };
}

/** Redeems a link and keeps the session on this device, as every way in does. */
async function holdLink(token: string) {
  const redeemed = await redeemInvitation(token);
  await keepGuestSession(redeemed);
  return redeemed;
}

function heldTokens(): string[] {
  return parseGuestCookie(browser.jar.get(GUEST_COOKIE_NAME));
}

async function seatOwner(participantId: string) {
  const [row] = await getDb()
    .select({ userId: participants.userId })
    .from(participants)
    .where(eq(participants.id, participantId));
  return row?.userId ?? null;
}

async function membershipsOf(userId: string) {
  const rows = await getDb()
    .select({ groupId: groupMembers.groupId })
    .from(groupMembers)
    .where(eq(groupMembers.userId, userId));
  return rows.map((row) => row.groupId);
}

/** An expense the owner paid and split with the guest's seat. */
async function splitWithGuest(
  fixture: Awaited<ReturnType<typeof groupWithLink>>,
  amount: string,
  currency: string,
) {
  await createExpense(fixture.group.access, {
    description: `Paid in ${currency}`,
    notes: "",
    category: "",
    amount,
    currency,
    exchangeRate: "",
    expenseDate: isoToday(),
    payers: [{ participantId: fixture.group.ownerParticipantId, amount }],
    splitMethod: "equal",
    splitEntries: [
      { participantId: fixture.group.ownerParticipantId },
      { participantId: fixture.participantId },
    ],
  });
}

describe("signing in on a device holding guest seats", () => {
  it("links nothing, and offers the checklist instead", async () => {
    const flat = await groupWithLink("Flat");
    const ski = await groupWithLink("Ski trip");
    await holdLink(flat.invitation.token);
    await holdLink(ski.invitation.token);
    const ben = await createTestUser({ name: "Ben Martin" });

    expect(await offerGuestSeats(ben.userId)).toBe(2);

    expect(await seatOwner(flat.participantId)).toBeNull();
    expect(await seatOwner(ski.participantId)).toBeNull();
    expect(await membershipsOf(ben.userId)).toEqual([]);
    // Both stay on the device, as guest seats, until the reader says.
    expect(heldTokens()).toHaveLength(2);
    expect(await readGuestOffer()).toBe(true);
  });

  it("offers nothing on a device that holds no live seat", async () => {
    const flat = await groupWithLink("Flat");
    await holdLink(flat.invitation.token);
    await revokeInvitation(flat.group.access, flat.participantId);
    const ben = await createTestUser({ name: "Ben" });

    expect(await offerGuestSeats(ben.userId)).toBe(0);
    expect(await readGuestOffer()).toBe(false);
  });
});

describe("the checklist", () => {
  it("shows every seat the device holds, with its balance per currency and its expenses", async () => {
    const flat = await groupWithLink("Flat", "Ben");
    const ski = await groupWithLink("Ski trip", "Ben M.");
    await splitWithGuest(ski, "23600", "EUR");
    await splitWithGuest(ski, "7200", "CHF");
    await holdLink(flat.invitation.token);
    await holdLink(ski.invitation.token);
    const ben = await createTestUser({ name: "Ben Martin" });

    const rows = await listBringableSeats(ben.userId);

    expect(rows.map((row) => row.groupId)).toEqual([
      ski.group.groupId,
      flat.group.groupId,
    ]);
    expect(rows[0]).toMatchObject({
      name: "Ski trip",
      seatName: "Ben M.",
      expenseCount: 2,
      alreadyAs: null,
    });
    // One line per currency, never added together.
    expect(
      [...rows[0]!.positions].sort((a, b) =>
        a.currency.localeCompare(b.currency),
      ),
    ).toEqual([
      { currency: "CHF", minorUnits: "-3600" },
      { currency: "EUR", minorUnits: "-11800" },
    ]);
    expect(rows[1]).toMatchObject({
      name: "Flat",
      seatName: "Ben",
      expenseCount: 0,
      positions: [],
      alreadyAs: null,
    });
    // Reading the list is not a claim.
    expect(await seatOwner(ski.participantId)).toBeNull();
  });

  it("shows a group the account is already in, with the name it has there, and nobody's account id", async () => {
    const flat = await groupWithLink("Flat", "Ben M.");
    const ben = await createTestUser({ name: "Ben Martin" });
    // Ben already has a seat of his own in the flat.
    const own = await addTestParticipant(flat.group.groupId, "Ben Martin");
    await getDb()
      .update(participants)
      .set({ userId: ben.userId })
      .where(eq(participants.id, own));
    await holdLink(flat.invitation.token);

    const rows = await listBringableSeats(ben.userId);

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      seatName: "Ben M.",
      alreadyAs: "Ben Martin",
    });
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual([
        "alreadyAs",
        "expenseCount",
        "found",
        "groupId",
        "icon",
        "iconColor",
        "name",
        "positions",
        "seatName",
      ]);
    }
    const sent = JSON.stringify(rows);
    for (const userId of [flat.owner.userId, ben.userId]) {
      expect(sent).not.toContain(userId);
    }
  });
});

describe("confirming the checklist", () => {
  it("brings in the ticked seats, and leaves the others on the device unlinked", async () => {
    const flat = await groupWithLink("Flat");
    const ski = await groupWithLink("Ski trip");
    const birthday = await groupWithLink("Birthday dinner", "Ben M.");
    await holdLink(flat.invitation.token);
    await holdLink(ski.invitation.token);
    await holdLink(birthday.invitation.token);
    const ben = await createTestUser({ name: "Ben Martin" });
    await offerGuestSeats(ben.userId);

    const outcomes = await bringSeatsIntoAccount(ben.userId, [
      ski.group.groupId,
      birthday.group.groupId,
    ]);

    expect(outcomes).toEqual([
      { status: "claimed", groupId: ski.group.groupId },
      { status: "claimed", groupId: birthday.group.groupId },
    ]);
    expect(await seatOwner(ski.participantId)).toBe(ben.userId);
    expect(await seatOwner(birthday.participantId)).toBe(ben.userId);
    expect((await membershipsOf(ben.userId)).sort()).toEqual(
      [ski.group.groupId, birthday.group.groupId].sort(),
    );
    // The flat was not ticked: still a guest seat, still on this device.
    expect(await seatOwner(flat.participantId)).toBeNull();
    const left = await listBringableSeats(ben.userId);
    expect(left.map((row) => row.groupId)).toEqual([flat.group.groupId]);
    expect(heldTokens()).toHaveLength(1);
    // Answered: the offer is not made again.
    expect(await readGuestOffer()).toBe(false);
  });

  it("cannot claim a seat in a group this device holds no session for", async () => {
    const flat = await groupWithLink("Flat");
    const strangers = await groupWithLink("Somebody else's group");
    await holdLink(flat.invitation.token);
    const ben = await createTestUser({ name: "Ben Martin" });

    // Ids a browser could post: another group's, the stranger's seat, junk.
    const outcomes = await bringSeatsIntoAccount(ben.userId, [
      strangers.group.groupId,
      strangers.participantId,
      "not-an-id",
    ]);

    expect(outcomes.every((outcome) => outcome.status === "gone")).toBe(true);
    expect(await seatOwner(strangers.participantId)).toBeNull();
    expect(await seatOwner(flat.participantId)).toBeNull();
    expect(await membershipsOf(ben.userId)).toEqual([]);
  });

  it("cannot claim a seat whose session was revoked or has expired", async () => {
    const flat = await groupWithLink("Flat");
    const ski = await groupWithLink("Ski trip");
    const revoked = await holdLink(flat.invitation.token);
    const expired = await holdLink(ski.invitation.token);
    await getDb()
      .update(guestSessions)
      .set({ revokedAt: new Date() })
      .where(eq(guestSessions.id, revoked.context.sessionId));
    await getDb()
      .update(guestSessions)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(guestSessions.id, expired.context.sessionId));
    const ben = await createTestUser({ name: "Ben Martin" });

    const outcomes = await bringSeatsIntoAccount(ben.userId, [
      flat.group.groupId,
      ski.group.groupId,
    ]);

    expect(outcomes).toEqual([
      { status: "gone", groupId: flat.group.groupId },
      { status: "gone", groupId: ski.group.groupId },
    ]);
    expect(await seatOwner(flat.participantId)).toBeNull();
    expect(await seatOwner(ski.participantId)).toBeNull();
    // A dead session buys nobody anything, so the device lets go of it.
    expect(heldTokens()).toEqual([]);
  });

  it("never merges a seat into a group the account is already in", async () => {
    const flat = await groupWithLink("Flat", "Ben M.");
    const ski = await groupWithLink("Ski trip");
    const ben = await createTestUser({ name: "Ben Martin" });
    const own = await addTestParticipant(flat.group.groupId, "Ben Martin");
    await getDb()
      .update(participants)
      .set({ userId: ben.userId })
      .where(eq(participants.id, own));
    await holdLink(flat.invitation.token);
    await holdLink(ski.invitation.token);

    const outcomes = await bringSeatsIntoAccount(ben.userId, [
      flat.group.groupId,
      ski.group.groupId,
    ]);

    expect(outcomes).toEqual([
      { status: "conflict", groupId: flat.group.groupId },
      { status: "claimed", groupId: ski.group.groupId },
    ]);
    // The guest seat is still nobody's, and Ben's own seat is as it was.
    expect(await seatOwner(flat.participantId)).toBeNull();
    expect(await seatOwner(own)).toBe(ben.userId);
    const flatMembers = await getDb()
      .select({ participantId: groupMembers.participantId })
      .from(groupMembers)
      .where(
        and(
          eq(groupMembers.groupId, flat.group.groupId),
          eq(groupMembers.userId, ben.userId),
        ),
      );
    expect(flatMembers).toEqual([]);
    // Its guest place stays on this device, still opening the flat.
    const left = await listBringableSeats(ben.userId);
    expect(left.map((row) => row.groupId)).toEqual([flat.group.groupId]);
  });

  it("claims each seat once, however often its group is posted", async () => {
    const flat = await groupWithLink("Flat");
    await holdLink(flat.invitation.token);
    const ben = await createTestUser({ name: "Ben Martin" });

    const outcomes = await bringSeatsIntoAccount(ben.userId, [
      flat.group.groupId,
      flat.group.groupId,
    ]);

    expect(outcomes).toEqual([
      { status: "claimed", groupId: flat.group.groupId },
    ]);
    expect(await membershipsOf(ben.userId)).toEqual([flat.group.groupId]);
  });
});
