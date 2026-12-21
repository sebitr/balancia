import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import {
  groupMembers,
  groups,
  guestInvitations,
  notifications,
  participants,
} from "@/lib/db/schema";
import {
  AuthorizationError,
  authorizeGroup,
  type UserActor,
} from "@/lib/security/authorization";
import { createMember } from "@/modules/join/service";
import { JoinLinkRefused, redeemInvitationAs } from "@/modules/join/redeem";
import {
  acceptSeatRequest,
  declineSeatRequest,
  listSeatRequests,
  undoDeclineSeatRequest,
} from "@/modules/join/requests";
import { JoinError } from "@/modules/join/service";
import { addKnownPerson, listKnownPeople } from "./known-people";
import { createGroup, removeParticipant } from "./service";
import {
  addTestParticipant,
  createTestGroup,
  createTestUser,
} from "../../../tests/helpers/factories";

/**
 * Adding somebody the reader already knows, against a real PostgreSQL.
 *
 * Three rules from `docs/design/people-across-groups.md` §3 are what this file
 * is for, and each is a query or a predicate that a mock would wave through:
 *
 *  1. No seat is linked to an account without that account's own Accept.
 *  4. Suggestions are only account holders the reader shares an *active*
 *     group with now — no guests, nobody from a group either has left.
 *  6. No other person's account id reaches the browser.
 */

async function join(user: UserActor, groupId: string): Promise<string> {
  const outcome = await createMember({
    groupId,
    userId: user.userId,
    displayName: user.name,
  });
  if (outcome.status === "taken") throw new Error("unexpected");
  return outcome.participantId;
}

async function seat(participantId: string) {
  const [row] = await getDb()
    .select({ userId: participants.userId, removedAt: participants.removedAt })
    .from(participants)
    .where(eq(participants.id, participantId))
    .limit(1);
  return row!;
}

async function inbox(userId: string) {
  return getDb()
    .select({ type: notifications.type, entityId: notifications.entityId })
    .from(notifications)
    .where(eq(notifications.userId, userId));
}

/** Ada's world: a flat she shares with Blaise, Grace and a guest. */
async function world() {
  const ada = await createTestUser({ name: "Ada" });
  const blaise = await createTestUser({ name: "Blaise" });
  const grace = await createTestUser({ name: "Grace" });
  const flat = await createTestGroup(ada, { name: "Flat" });
  const blaiseInFlat = await join(blaise, flat.groupId);
  await join(grace, flat.groupId);
  const benGuest = await addTestParticipant(flat.groupId, "Ben");
  const ski = await createTestGroup(ada, { name: "Ski trip" });
  return { ada, blaise, grace, flat, blaiseInFlat, benGuest, ski };
}

describe("who is offered (§3 rule 4)", () => {
  it("offers account holders from the reader's active groups, and nobody else", async () => {
    const { ada, ski } = await world();

    // Dora is in a group Ada has left.
    const dora = await createTestUser({ name: "Dora" });
    const old = await createTestGroup(ada, { name: "Old flat" });
    await join(dora, old.groupId);
    await getDb()
      .update(participants)
      .set({ removedAt: new Date() })
      .where(eq(participants.id, old.ownerParticipantId));

    // Eve left the group she shared with Ada.
    const eve = await createTestUser({ name: "Eve" });
    const book = await createTestGroup(ada, { name: "Book club" });
    const eveSeat = await join(eve, book.groupId);
    await getDb()
      .update(participants)
      .set({ removedAt: new Date() })
      .where(eq(participants.id, eveSeat));

    // Fay shares only an archived group with Ada.
    const fay = await createTestUser({ name: "Fay" });
    const closed = await createTestGroup(ada, { name: "Closed" });
    await join(fay, closed.groupId);
    await getDb()
      .update(groups)
      .set({ archivedAt: new Date() })
      .where(eq(groups.id, closed.groupId));

    // Hal is on the server and shares nothing with Ada.
    const hal = await createTestUser({ name: "Hal" });
    await createTestGroup(hal, { name: "Hal's" });

    const offered = await listKnownPeople(ada.userId, {
      forGroupId: ski.groupId,
    });

    expect(offered.map((person) => person.name)).toEqual(["Blaise", "Grace"]);
    expect(offered[0]!.groups).toEqual(["Flat"]);
  });

  it("leaves out whoever the group already has, or has already asked", async () => {
    const { ada, grace, ski, flat } = await world();
    await join(grace, ski.groupId);

    const first = await listKnownPeople(ada.userId, {
      forGroupId: ski.groupId,
    });
    expect(first.map((person) => person.name)).toEqual(["Blaise"]);

    await addKnownPerson(ski.access, first[0]!.handle);
    const after = await listKnownPeople(ada.userId, {
      forGroupId: ski.groupId,
    });
    expect(after).toEqual([]);

    // Not the reader themselves, in any group.
    const anywhere = await listKnownPeople(ada.userId);
    expect(anywhere.map((person) => person.name)).not.toContain("Ada");
    expect(flat.groupId).toBeTruthy();
  });
});

describe("what reaches the browser (§3 rule 6)", () => {
  it("carries no account id, only a handle the server resolves", async () => {
    const { ada, blaise, grace, ski } = await world();

    const offered = await listKnownPeople(ada.userId, {
      forGroupId: ski.groupId,
    });
    const wire = JSON.stringify(offered);

    for (const user of [ada, blaise, grace]) {
      expect(wire).not.toContain(user.userId);
    }
  });

  it("refuses a handle for somebody the reader shares no group with", async () => {
    const { ski, blaiseInFlat } = await world();
    const stranger = await createTestUser({ name: "Stranger" });
    const theirs = await createTestGroup(stranger);
    const strangerAccess = await authorizeGroup(stranger, theirs.groupId);

    // Blaise's seat id, lifted from Ada's group, in a stranger's hands.
    await expect(
      addKnownPerson(strangerAccess, blaiseInFlat),
    ).rejects.toMatchObject({ code: "personNotKnown" });
    expect(ski.groupId).toBeTruthy();
  });

  it("refuses a guest's seat, and a handle kept after leaving the group", async () => {
    const { ada, flat, ski, benGuest, blaiseInFlat } = await world();

    await expect(addKnownPerson(ski.access, benGuest)).rejects.toBeInstanceOf(
      AuthorizationError,
    );

    // Ada leaves the flat: Blaise's handle stops meaning anybody to her.
    await getDb()
      .update(participants)
      .set({ removedAt: new Date() })
      .where(eq(participants.id, flat.ownerParticipantId));
    await expect(
      addKnownPerson(ski.access, blaiseInFlat),
    ).rejects.toMatchObject({ code: "personNotKnown" });
    expect(ada.userId).toBeTruthy();
  });

  it("is the owner's door: a member cannot send a request", async () => {
    const { blaise, flat, grace } = await world();
    const memberAccess = await authorizeGroup(blaise, flat.groupId);
    const graceAnywhere = await listKnownPeople(blaise.userId);
    const handle = graceAnywhere.find((p) => p.name === "Grace")!.handle;

    await expect(addKnownPerson(memberAccess, handle)).rejects.toMatchObject({
      code: "noPermission",
    });
    expect(grace.userId).toBeTruthy();
  });
});

describe("the seat is theirs only on their own Accept (§3 rule 1)", () => {
  async function picked() {
    const w = await world();
    const [blaise] = await listKnownPeople(w.ada.userId, {
      forGroupId: w.ski.groupId,
    });
    const added = await addKnownPerson(w.ski.access, blaise!.handle);
    return { ...w, added };
  }

  it("makes a seat with no account on it, and asks that account", async () => {
    const { blaise, grace, ada, added } = await picked();

    expect(added.displayName).toBe("Blaise");
    expect((await seat(added.participantId)).userId).toBeNull();

    const [invitation] = await getDb()
      .select({ invitedUserId: guestInvitations.invitedUserId })
      .from(guestInvitations)
      .where(eq(guestInvitations.id, added.invitationId));
    expect(invitation!.invitedUserId).toBe(blaise.userId);

    expect(await inbox(blaise.userId)).toEqual([
      { type: "invitation.received", entityId: added.invitationId },
    ]);
    expect(await inbox(grace.userId)).toEqual([]);
    expect(await inbox(ada.userId)).toEqual([]);

    const requests = await listSeatRequests(blaise.userId);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      id: added.invitationId,
      groupName: "Ski trip",
      seatName: "Blaise",
      inviterName: "Ada",
    });
    // No balance or money of any kind before Accept (§8, answer 7).
    // `copyOf` is a group's name and a day, set only on a request into a
    // copy made from an earlier version: no id and no money in it.
    expect(requests[0]!.copyOf).toBeNull();
    expect(Object.keys(requests[0]!).sort()).toEqual(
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
  });

  it("cannot be accepted by any other account", async () => {
    const { grace, ada, added } = await picked();

    for (const user of [grace, ada]) {
      await expect(
        acceptSeatRequest({
          invitationId: added.invitationId,
          userId: user.userId,
        }),
      ).rejects.toBeInstanceOf(JoinError);
      await expect(
        declineSeatRequest({
          invitationId: added.invitationId,
          userId: user.userId,
        }),
      ).rejects.toBeInstanceOf(JoinError);
    }
    expect((await seat(added.participantId)).userId).toBeNull();
    expect(await listSeatRequests(grace.userId)).toEqual([]);
  });

  it("is not opened by a token, for anybody", async () => {
    const { grace, added } = await picked();
    // Nobody holds its token; a guessed one is a typo like any other.
    await expect(
      redeemInvitationAs({ token: "x".repeat(43), userId: grace.userId }),
    ).rejects.toBeInstanceOf(JoinLinkRefused);
    expect((await seat(added.participantId)).userId).toBeNull();
  });

  it("links the seat on Accept, and the request leaves the inbox", async () => {
    const { blaise, ski, added } = await picked();

    const accepted = await acceptSeatRequest({
      invitationId: added.invitationId,
      userId: blaise.userId,
    });

    expect(accepted).toEqual({
      groupId: ski.groupId,
      groupName: "Ski trip",
      entryCount: 0,
    });
    expect((await seat(added.participantId)).userId).toBe(blaise.userId);
    const [membership] = await getDb()
      .select({ role: groupMembers.role })
      .from(groupMembers)
      .where(
        and(
          eq(groupMembers.groupId, ski.groupId),
          eq(groupMembers.userId, blaise.userId),
        ),
      );
    expect(membership?.role).toBe("member");
    expect(await inbox(blaise.userId)).toEqual([]);
    expect(await listSeatRequests(blaise.userId)).toEqual([]);

    // A second press lands where the first did.
    await expect(
      acceptSeatRequest({
        invitationId: added.invitationId,
        userId: blaise.userId,
      }),
    ).resolves.toMatchObject({ groupId: ski.groupId });
  });

  it("leaves a plain name on Not me, tells the inviter, and can be taken back", async () => {
    const { ada, blaise, added } = await picked();

    const declined = await declineSeatRequest({
      invitationId: added.invitationId,
      userId: blaise.userId,
    });
    expect(declined).toEqual({ groupName: "Ski trip", inviterName: "Ada" });

    expect(await seat(added.participantId)).toEqual({
      userId: null,
      removedAt: null,
    });
    expect(await listSeatRequests(blaise.userId)).toEqual([]);
    expect(await inbox(blaise.userId)).toEqual([]);
    expect(await inbox(ada.userId)).toEqual([
      { type: "invitation.declined", entityId: added.invitationId },
    ]);
    await expect(
      acceptSeatRequest({
        invitationId: added.invitationId,
        userId: blaise.userId,
      }),
    ).rejects.toBeInstanceOf(JoinError);

    // Undo, while the toast is up.
    await undoDeclineSeatRequest({
      invitationId: added.invitationId,
      userId: blaise.userId,
    });
    expect(await inbox(ada.userId)).toEqual([]);
    expect(await listSeatRequests(blaise.userId)).toHaveLength(1);
    await acceptSeatRequest({
      invitationId: added.invitationId,
      userId: blaise.userId,
    });
    expect((await seat(added.participantId)).userId).toBe(blaise.userId);
  });

  it("drops a request whose seat was removed, badge and all", async () => {
    const { blaise, ski, added } = await picked();

    await removeParticipant(ski.access, added.participantId);

    expect(await inbox(blaise.userId)).toEqual([]);
    expect(await listSeatRequests(blaise.userId)).toEqual([]);
    await expect(
      acceptSeatRequest({
        invitationId: added.invitationId,
        userId: blaise.userId,
      }),
    ).rejects.toBeInstanceOf(JoinError);
  });
});

describe("a new group's first people (board C6)", () => {
  it("asks the picked accounts and links nobody", async () => {
    const { ada, blaise } = await world();
    const [offered] = await listKnownPeople(ada.userId);

    const created = await createGroup(ada, {
      name: "Climbing weekend",
      currencyMode: "separate",
      timezone: "UTC",
      ownerDisplayName: "Ada",
      participantNames: ["Cyril"],
      knownPeople: [offered!.handle],
    });

    const seats = await getDb()
      .select({ name: participants.displayName, userId: participants.userId })
      .from(participants)
      .where(eq(participants.groupId, created.id))
      .orderBy(participants.createdAt);
    expect(seats).toEqual([
      { name: "Ada", userId: ada.userId },
      { name: "Cyril", userId: null },
      { name: "Blaise", userId: null },
    ]);
    const requests = await listSeatRequests(blaise.userId);
    expect(requests.map((request) => request.groupName)).toEqual([
      "Climbing weekend",
    ]);
  });
});
