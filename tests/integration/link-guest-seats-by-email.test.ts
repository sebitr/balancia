import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import {
  groupMembers,
  guestInvitations,
  participants,
  users,
} from "@/lib/db/schema";
import {
  AuthorizationError,
  authorizeGroup,
  type UserActor,
} from "@/lib/security/authorization";
import {
  redeemInvitation,
  resolveGuestSession,
} from "@/lib/security/guest-session";
import { createExpense } from "@/modules/expenses/service";
import {
  createInvitation,
  listParticipants,
  removeParticipant,
} from "@/modules/groups/service";
import {
  listKnownPeople,
  requestLinkForSeat,
  withdrawSeatLinkRequest,
} from "@/modules/groups/known-people";
import {
  acceptSeatRequest,
  declineSeatRequest,
  listSeatRequests,
  undoDeclineSeatRequest,
} from "@/modules/join/requests";
import { createMember, JoinError } from "@/modules/join/service";
import {
  addTestParticipant,
  createTestGroup,
  createTestUser,
  isoToday,
} from "../helpers/factories";

/**
 * Linking older guest seats to an account: boards D1–D3 of
 * `docs/design/people-across-groups.md`, against a real PostgreSQL.
 *
 * D1 offers a guest seat whose stored address is the account's *verified*
 * address in the sign-in checklist; D2 lets a group's owner ask a picked
 * account to take a guest seat; D3 is that request, answered by the asked
 * account. The rules of §3 this file holds them to:
 *
 *  1. Nothing is linked before the account's own press — not by an address,
 *     not by an owner.
 *  2. A seat beside one the account already has in that group is never
 *     offered and never linked: that is a merge, and not this.
 *  6. No other person's account id reaches the browser, and D3 shows no
 *     money before Accept.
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
const { findSeatsByAddress, linkSeatsFoundByAddress } =
  await import("@/modules/guests/found-by-address");

beforeEach(() => {
  browser.jar.clear();
});

let unique = 0;
function address(): string {
  unique += 1;
  return `blaise-${Date.now()}-${unique}@example.test`;
}

/** A group owned by an account, holding a guest seat with an address on it. */
async function groupWithGuest(
  name: string,
  options: { seat?: string; email?: string | null } = {},
) {
  const owner = await createTestUser({ name: `${name} owner` });
  const group = await createTestGroup(owner, { name });
  const participantId = await addTestParticipant(
    group.groupId,
    options.seat ?? "Blaise",
  );
  if (options.email !== undefined) {
    await getDb()
      .update(participants)
      .set({ email: options.email })
      .where(eq(participants.id, participantId));
  }
  return { owner, group, participantId };
}

async function seatOwner(participantId: string) {
  const [row] = await getDb()
    .select({ userId: participants.userId })
    .from(participants)
    .where(eq(participants.id, participantId));
  return row?.userId ?? null;
}

async function unverify(userId: string) {
  await getDb()
    .update(users)
    .set({ emailVerifiedAt: null })
    .where(eq(users.id, userId));
}

async function join(user: UserActor, groupId: string): Promise<string> {
  const outcome = await createMember({
    groupId,
    userId: user.userId,
    displayName: user.name,
  });
  if (outcome.status === "taken") throw new Error("unexpected");
  return outcome.participantId;
}

describe("D1: a guest seat carrying the account's verified address", () => {
  it("is offered in the checklist, found by address, with its balance, and nothing is linked", async () => {
    const email = address();
    const blaise = await createTestUser({ name: "Blaise D.", email });
    // Typed by somebody else, however they typed it.
    const flat = await groupWithGuest("Flat", {
      email: `  ${email.toUpperCase()} `,
    });
    await createExpense(flat.group.access, {
      description: "Groceries",
      notes: "",
      category: "",
      amount: "3640",
      currency: "CHF",
      exchangeRate: "",
      expenseDate: isoToday(),
      payers: [
        { participantId: flat.group.ownerParticipantId, amount: "3640" },
      ],
      splitMethod: "equal",
      splitEntries: [
        { participantId: flat.group.ownerParticipantId },
        { participantId: flat.participantId },
      ],
    });

    expect(await offerGuestSeats(blaise.userId)).toBe(1);
    expect(await readGuestOffer()).toBe(true);

    const rows = await listBringableSeats(blaise.userId);
    expect(rows).toEqual([
      expect.objectContaining({
        groupId: flat.group.groupId,
        name: "Flat",
        seatName: "Blaise",
        found: "address",
        alreadyAs: null,
        expenseCount: 1,
        positions: [{ currency: "CHF", minorUnits: "-1820" }],
      }),
    ]);
    // Neither the seat id nor anybody's account id is in what the browser gets.
    const sent = JSON.stringify(rows);
    expect(sent).not.toContain(flat.participantId);
    expect(sent).not.toContain(flat.owner.userId);
    expect(sent).not.toContain(blaise.userId);

    expect(await seatOwner(flat.participantId)).toBeNull();
  });

  it("links the ticked place on Confirm, and retires its personal link and every guest session", async () => {
    const email = address();
    const blaise = await createTestUser({ name: "Blaise", email });
    const flat = await groupWithGuest("Flat", { email });
    const ski = await groupWithGuest("Ski trip", { email });
    const link = await createInvitation(flat.group.access, {
      participantId: flat.participantId,
    });
    // The guest opened their link somewhere — not on this browser.
    const elsewhere = await redeemInvitation(link.token);

    const outcomes = await bringSeatsIntoAccount(blaise.userId, [
      flat.group.groupId,
    ]);

    expect(outcomes).toEqual([
      { status: "claimed", groupId: flat.group.groupId },
    ]);
    expect(await seatOwner(flat.participantId)).toBe(blaise.userId);
    // Left unticked, left alone.
    expect(await seatOwner(ski.participantId)).toBeNull();
    const [membership] = await getDb()
      .select({ role: groupMembers.role })
      .from(groupMembers)
      .where(
        and(
          eq(groupMembers.groupId, flat.group.groupId),
          eq(groupMembers.userId, blaise.userId),
        ),
      );
    expect(membership?.role).toBe("member");
    expect(await resolveGuestSession(elsewhere.token)).toBeNull();
    const live = await getDb()
      .select({ id: guestInvitations.id })
      .from(guestInvitations)
      .where(
        and(
          eq(guestInvitations.participantId, flat.participantId),
          isNull(guestInvitations.revokedAt),
        ),
      );
    expect(live).toEqual([]);
  });

  it("is never offered, nor linkable, on an unverified address", async () => {
    const email = address();
    const blaise = await createTestUser({ name: "Blaise", email });
    await unverify(blaise.userId);
    const flat = await groupWithGuest("Flat", { email });

    expect(await offerGuestSeats(blaise.userId)).toBe(0);
    expect(await readGuestOffer()).toBe(false);
    expect(await listBringableSeats(blaise.userId)).toEqual([]);

    const outcomes = await bringSeatsIntoAccount(blaise.userId, [
      flat.group.groupId,
    ]);
    expect(outcomes).toEqual([{ status: "gone", groupId: flat.group.groupId }]);
    expect(await seatOwner(flat.participantId)).toBeNull();
  });

  it("asks again at Confirm: an address unverified or changed since the list links nothing", async () => {
    const email = address();
    const blaise = await createTestUser({ name: "Blaise", email });
    const flat = await groupWithGuest("Flat", { email });
    const ski = await groupWithGuest("Ski trip", { email });
    expect(await findSeatsByAddress(blaise.userId)).toHaveLength(2);

    await unverify(blaise.userId);
    expect(
      await linkSeatsFoundByAddress(blaise.userId, [flat.group.groupId]),
    ).toEqual([{ status: "gone", groupId: flat.group.groupId }]);

    await getDb()
      .update(users)
      .set({ emailVerifiedAt: new Date(), email: address() })
      .where(eq(users.id, blaise.userId));
    expect(
      await linkSeatsFoundByAddress(blaise.userId, [ski.group.groupId]),
    ).toEqual([{ status: "gone", groupId: ski.group.groupId }]);

    expect(await seatOwner(flat.participantId)).toBeNull();
    expect(await seatOwner(ski.participantId)).toBeNull();
  });

  it("never offers a different address, a removed seat, or a seat already on an account", async () => {
    const email = address();
    const blaise = await createTestUser({ name: "Blaise", email });
    await groupWithGuest("Other address", { email: address() });
    const removed = await groupWithGuest("Removed", { email });
    await removeParticipant(removed.group.access, removed.participantId);
    const taken = await groupWithGuest("Taken", { email });
    const someoneElse = await createTestUser({ name: "Someone else" });
    await getDb()
      .update(participants)
      .set({ userId: someoneElse.userId })
      .where(eq(participants.id, taken.participantId));

    expect(await listBringableSeats(blaise.userId)).toEqual([]);
    const outcomes = await bringSeatsIntoAccount(blaise.userId, [
      removed.group.groupId,
      taken.group.groupId,
    ]);
    expect(outcomes.map((outcome) => outcome.status)).toEqual(["gone", "gone"]);
    expect(await seatOwner(removed.participantId)).toBeNull();
    expect(await seatOwner(taken.participantId)).toBe(someoneElse.userId);
  });

  it("never offers nor links a seat beside the account's own place in that group", async () => {
    const email = address();
    const blaise = await createTestUser({ name: "Blaise", email });
    const flat = await groupWithGuest("Flat", { email });
    await join(blaise, flat.group.groupId);

    expect(await listBringableSeats(blaise.userId)).toEqual([]);
    expect(
      await bringSeatsIntoAccount(blaise.userId, [flat.group.groupId]),
    ).toEqual([{ status: "conflict", groupId: flat.group.groupId }]);
    expect(await seatOwner(flat.participantId)).toBeNull();
  });

  it("offers neither of two seats carrying the same address in one group", async () => {
    const email = address();
    const blaise = await createTestUser({ name: "Blaise", email });
    const flat = await groupWithGuest("Flat", { email });
    const second = await addTestParticipant(flat.group.groupId, "B.");
    await getDb()
      .update(participants)
      .set({ email })
      .where(eq(participants.id, second));

    expect(await listBringableSeats(blaise.userId)).toEqual([]);
    expect(
      await bringSeatsIntoAccount(blaise.userId, [flat.group.groupId]),
    ).toEqual([{ status: "gone", groupId: flat.group.groupId }]);
  });

  it("leaves the device's own seat as the one row for its group", async () => {
    const email = address();
    const blaise = await createTestUser({ name: "Blaise", email });
    const flat = await groupWithGuest("Flat", { seat: "Ben" });
    const other = await addTestParticipant(flat.group.groupId, "Blaise");
    await getDb()
      .update(participants)
      .set({ email })
      .where(eq(participants.id, other));
    const link = await createInvitation(flat.group.access, {
      participantId: flat.participantId,
    });
    await keepGuestSession(await redeemInvitation(link.token));

    const rows = await listBringableSeats(blaise.userId);
    expect(rows).toEqual([
      expect.objectContaining({ groupId: flat.group.groupId, found: "device" }),
    ]);

    await bringSeatsIntoAccount(blaise.userId, [flat.group.groupId]);
    // The link proves the device's seat; the other stays a name.
    expect(await seatOwner(flat.participantId)).toBe(blaise.userId);
    expect(await seatOwner(other)).toBeNull();
  });
});

/** An owner, a guest seat with a live link, and an account they share a group with. */
async function d2World() {
  const ada = await createTestUser({ name: "Ada" });
  const ben = await createTestUser({ name: "Ben Martin" });
  const flat = await createTestGroup(ada, { name: "Flat" });
  const guest = await addTestParticipant(flat.groupId, "Ben");
  const link = await createInvitation(flat.access, { participantId: guest });
  const guestSession = await redeemInvitation(link.token);
  const birthday = await createTestGroup(ada, { name: "Birthday dinner" });
  await join(ben, birthday.groupId);
  const [handle] = (
    await listKnownPeople(ada.userId, { forGroupId: flat.groupId })
  ).map((person) => person.handle);
  return { ada, ben, flat, guest, guestSession, birthday, handle: handle! };
}

async function liveRequest(participantId: string) {
  const [row] = await getDb()
    .select({ id: guestInvitations.id })
    .from(guestInvitations)
    .where(
      and(
        eq(guestInvitations.participantId, participantId),
        isNull(guestInvitations.revokedAt),
        eq(guestInvitations.existingSeat, true),
      ),
    );
  return row?.id ?? null;
}

describe("D2: an owner asks an account to take a guest seat", () => {
  it("sends a request, links nothing, and leaves the guest's link working", async () => {
    const world = await d2World();

    const request = await requestLinkForSeat(world.flat.access, {
      participantId: world.guest,
      handle: world.handle,
    });

    expect(request).toEqual({
      invitationId: expect.any(String),
      askedName: "Ben Martin",
    });
    expect(JSON.stringify(request)).not.toContain(world.ben.userId);
    expect(await seatOwner(world.guest)).toBeNull();
    expect(await resolveGuestSession(world.guestSession.token)).not.toBeNull();

    // One row for the seat on the People screen, showing both facts.
    const rows = (await listParticipants(world.flat.groupId)).filter(
      (row) => row.id === world.guest,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      hasActiveInvitation: true,
      awaitingAnswer: true,
    });
  });

  it("is refused to a member, however they ask", async () => {
    const world = await d2World();
    const grace = await createTestUser({ name: "Grace" });
    await join(grace, world.flat.groupId);
    const access = await authorizeGroup(grace, world.flat.groupId);

    await expect(
      requestLinkForSeat(access, {
        participantId: world.guest,
        handle: world.handle,
      }),
    ).rejects.toBeInstanceOf(AuthorizationError);
    expect(await liveRequest(world.guest)).toBeNull();
  });

  it("refuses an account already in the group, a seat with an account, and a second request", async () => {
    const world = await d2World();
    const grace = await createTestUser({ name: "Grace" });
    await join(grace, world.birthday.groupId);
    const graceSeatInFlat = await join(grace, world.flat.groupId);
    const graceHandle = (await listKnownPeople(world.ada.userId)).find(
      (person) => person.name === "Grace",
    )!.handle;

    // Grace is in Flat already: asking her to take Ben's place is a merge.
    expect(
      (
        await listKnownPeople(world.ada.userId, {
          forGroupId: world.flat.groupId,
        })
      ).map((person) => person.name),
    ).toEqual(["Ben Martin"]);
    await expect(
      requestLinkForSeat(world.flat.access, {
        participantId: world.guest,
        handle: graceHandle,
      }),
    ).rejects.toMatchObject({ code: "personAlreadyInGroup" });

    await expect(
      requestLinkForSeat(world.flat.access, {
        participantId: graceSeatInFlat,
        handle: world.handle,
      }),
    ).rejects.toMatchObject({ code: "participantHasAccount" });

    await requestLinkForSeat(world.flat.access, {
      participantId: world.guest,
      handle: world.handle,
    });
    const blaise = await createTestUser({ name: "Blaise" });
    await join(blaise, world.birthday.groupId);
    const blaiseHandle = (await listKnownPeople(world.ada.userId)).find(
      (person) => person.name === "Blaise",
    )!.handle;
    await expect(
      requestLinkForSeat(world.flat.access, {
        participantId: world.guest,
        handle: blaiseHandle,
      }),
    ).rejects.toMatchObject({ code: "seatAlreadyAsked" });
  });

  it("withdraws only the request: the guest keeps their link", async () => {
    const world = await d2World();
    await requestLinkForSeat(world.flat.access, {
      participantId: world.guest,
      handle: world.handle,
    });

    expect(await withdrawSeatLinkRequest(world.flat.access, world.guest)).toBe(
      true,
    );
    expect(await liveRequest(world.guest)).toBeNull();
    expect(await resolveGuestSession(world.guestSession.token)).not.toBeNull();
    expect(await listSeatRequests(world.ben.userId)).toEqual([]);
  });
});

describe("D3: the asked account answers", () => {
  it("sees the group, who asked and the place's name, and no balance", async () => {
    const world = await d2World();
    await requestLinkForSeat(world.flat.access, {
      participantId: world.guest,
      handle: world.handle,
    });

    const [request] = await listSeatRequests(world.ben.userId);
    expect(request).toMatchObject({
      groupName: "Flat",
      seatName: "Ben",
      inviterName: "Ada",
      existingSeat: true,
    });
    // `copyOf` is a group's name and a day, set only on a request into a
    // copy made from an earlier version: no id and no money in it.
    expect(request!.copyOf).toBeNull();
    expect(Object.keys(request!).sort()).toEqual(
      [
        "copyOf",
        "createdAt",
        "existingSeat",
        "groupName",
        "id",
        "inviterHue",
        "inviterName",
        "seatName",
      ].sort(),
    );
    const sent = JSON.stringify(request);
    expect(sent).not.toContain(world.ada.userId);
    expect(sent).not.toContain(world.ben.userId);
    expect(sent).not.toContain(world.guest);
  });

  it("refuses a forged or replayed request id, and an id meant for another account", async () => {
    const world = await d2World();
    const { invitationId } = await requestLinkForSeat(world.flat.access, {
      participantId: world.guest,
      handle: world.handle,
    });
    const intruder = await createTestUser({ name: "Intruder" });

    await expect(
      acceptSeatRequest({ invitationId, userId: intruder.userId }),
    ).rejects.toBeInstanceOf(JoinError);
    await expect(
      acceptSeatRequest({
        invitationId: "00000000-0000-4000-8000-000000000000",
        userId: world.ben.userId,
      }),
    ).rejects.toBeInstanceOf(JoinError);
    expect(await seatOwner(world.guest)).toBeNull();

    await acceptSeatRequest({ invitationId, userId: world.ben.userId });
    // Replayed after it was answered: a second press lands where the first
    // did (as `known-people.integration.test.ts` keeps it) and takes nothing
    // more — and by anybody else it is still refused.
    await expect(
      acceptSeatRequest({ invitationId, userId: world.ben.userId }),
    ).resolves.toMatchObject({ groupId: world.flat.groupId });
    await expect(
      acceptSeatRequest({ invitationId, userId: intruder.userId }),
    ).rejects.toBeInstanceOf(JoinError);
    const benSeats = await getDb()
      .select({ id: participants.id })
      .from(participants)
      .where(
        and(
          eq(participants.groupId, world.flat.groupId),
          eq(participants.userId, world.ben.userId),
        ),
      );
    expect(benSeats).toEqual([{ id: world.guest }]);
  });

  it("Accept links the seat and retires the guest's link and sessions", async () => {
    const world = await d2World();
    const { invitationId } = await requestLinkForSeat(world.flat.access, {
      participantId: world.guest,
      handle: world.handle,
    });

    const accepted = await acceptSeatRequest({
      invitationId,
      userId: world.ben.userId,
    });

    expect(accepted.groupId).toBe(world.flat.groupId);
    expect(await seatOwner(world.guest)).toBe(world.ben.userId);
    expect(await resolveGuestSession(world.guestSession.token)).toBeNull();
    const live = await getDb()
      .select({ id: guestInvitations.id })
      .from(guestInvitations)
      .where(
        and(
          eq(guestInvitations.participantId, world.guest),
          isNull(guestInvitations.revokedAt),
        ),
      );
    expect(live).toEqual([]);
  });

  it("Not me leaves the guest's link working, and can be taken back", async () => {
    const world = await d2World();
    const { invitationId } = await requestLinkForSeat(world.flat.access, {
      participantId: world.guest,
      handle: world.handle,
    });

    await declineSeatRequest({ invitationId, userId: world.ben.userId });
    expect(await seatOwner(world.guest)).toBeNull();
    expect(await resolveGuestSession(world.guestSession.token)).not.toBeNull();

    await undoDeclineSeatRequest({ invitationId, userId: world.ben.userId });
    expect(await liveRequest(world.guest)).toBe(invitationId);
  });

  it("is neither offered nor accepted once the account has a place in that group", async () => {
    const world = await d2World();
    const { invitationId } = await requestLinkForSeat(world.flat.access, {
      participantId: world.guest,
      handle: world.handle,
    });
    await join(world.ben, world.flat.groupId);

    expect(await listSeatRequests(world.ben.userId)).toEqual([]);
    await expect(
      acceptSeatRequest({ invitationId, userId: world.ben.userId }),
    ).rejects.toBeInstanceOf(JoinError);
    expect(await seatOwner(world.guest)).toBeNull();
  });
});
