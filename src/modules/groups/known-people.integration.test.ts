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
import { authorizeGroup, type UserActor } from "@/lib/security/authorization";
import { createMember } from "@/modules/join/service";
import { JoinLinkRefused, redeemInvitationAs } from "@/modules/join/redeem";
import {
  acceptSeatRequest,
  declineSeatRequest,
  listSeatRequests,
  undoDeclineSeatRequest,
} from "@/modules/join/requests";
import { JoinError } from "@/modules/join/service";
import {
  addKnownPerson,
  listKnownPeople,
  requestLinkForSeat,
} from "./known-people";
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
 *  4. Suggestions are only people the reader shares an *active* group with
 *     now, guests included — nobody from a group either has left.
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
  it("offers people from the reader's active groups, and nobody else", async () => {
    const { ada, ski, flat } = await world();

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
    const hals = await createTestGroup(hal, { name: "Hal's" });

    // And so are guests: Gus left the flat, Ivy is in a group Ada is not in,
    // Jo in one she has left and Kim in one that is closed.
    const gus = await addTestParticipant(flat.groupId, "Gus");
    await getDb()
      .update(participants)
      .set({ removedAt: new Date() })
      .where(eq(participants.id, gus));
    await addTestParticipant(hals.groupId, "Ivy");
    await addTestParticipant(old.groupId, "Jo");
    await addTestParticipant(closed.groupId, "Kim");

    const offered = await listKnownPeople(ada.userId, {
      forGroupId: ski.groupId,
    });

    expect(offered.map(({ name, guest }) => ({ name, guest }))).toEqual([
      { name: "Ben", guest: true },
      { name: "Blaise", guest: false },
      { name: "Grace", guest: false },
    ]);
    expect(offered[1]!.groups).toEqual(["Flat"]);
  });

  it("leaves out whoever the group already has, or has already asked", async () => {
    const { ada, grace, ski, flat } = await world();
    await join(grace, ski.groupId);

    const first = await listKnownPeople(ada.userId, {
      forGroupId: ski.groupId,
    });
    expect(first.map((person) => person.name)).toEqual(["Ben", "Blaise"]);

    await addKnownPerson(ski.access, first[0]!.handle);
    await addKnownPerson(ski.access, first[1]!.handle);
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

  it("refuses a handle kept after leaving the group, a guest's included", async () => {
    const { flat, ski, benGuest, blaiseInFlat } = await world();

    // Ada leaves the flat: its handles stop meaning anybody to her.
    await getDb()
      .update(participants)
      .set({ removedAt: new Date() })
      .where(eq(participants.id, flat.ownerParticipantId));
    await expect(
      addKnownPerson(ski.access, blaiseInFlat),
    ).rejects.toMatchObject({ code: "personNotKnown" });
    await expect(addKnownPerson(ski.access, benGuest)).rejects.toMatchObject({
      code: "personNotKnown",
    });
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
    const added = await addKnownPerson(w.ski.access, w.blaiseInFlat);
    if (!added.invitationId) throw new Error("no request was made");
    return { ...w, added: { ...added, invitationId: added.invitationId } };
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

describe("a guest from another group (#592)", () => {
  /** A guest's name in a list of who is offered, with the groups given. */
  function guestsIn(offered: Awaited<ReturnType<typeof listKnownPeople>>) {
    return offered
      .filter((person) => person.guest)
      .map(({ name, groups: where }) => ({ name, groups: where }));
  }

  it("becomes a plain name here, with nobody asked and nothing else copied", async () => {
    const { ski, benGuest } = await world();
    await getDb()
      .update(participants)
      .set({ email: "ben@example.test" })
      .where(eq(participants.id, benGuest));

    const added = await addKnownPerson(ski.access, benGuest);

    expect(added).toMatchObject({
      displayName: "Ben",
      invitationId: null,
      notificationIds: [],
    });
    const [row] = await getDb()
      .select({
        groupId: participants.groupId,
        email: participants.email,
        userId: participants.userId,
      })
      .from(participants)
      .where(eq(participants.id, added.participantId));
    expect(row).toEqual({ groupId: ski.groupId, email: null, userId: null });
    expect(
      await getDb()
        .select({ id: guestInvitations.id })
        .from(guestInvitations)
        .where(eq(guestInvitations.participantId, added.participantId)),
    ).toEqual([]);
  });

  it("is one person afterwards, in every group they were added to", async () => {
    const { ada, flat, ski, benGuest } = await world();
    const inSki = await addKnownPerson(ski.access, benGuest);
    // From the copy, not the first place: the link is not a chain of two.
    const book = await createTestGroup(ada, { name: "Book club" });
    await addKnownPerson(book.access, inSki.participantId);

    expect(guestsIn(await listKnownPeople(ada.userId))).toEqual([
      { name: "Ben", groups: ["Book club", "Flat", "Ski trip"] },
    ]);

    // Nor is it lost with the group the first place was in.
    await getDb().delete(groups).where(eq(groups.id, flat.groupId));
    expect(guestsIn(await listKnownPeople(ada.userId))).toEqual([
      { name: "Ben", groups: ["Book club", "Ski trip"] },
    ]);
  });

  it("is not offered to a group they are in, and is refused a second place", async () => {
    const { ada, flat, ski, benGuest } = await world();
    const inSki = await addKnownPerson(ski.access, benGuest);

    for (const group of [flat, ski]) {
      expect(
        guestsIn(
          await listKnownPeople(ada.userId, { forGroupId: group.groupId }),
        ),
      ).toEqual([]);
    }
    await expect(addKnownPerson(ski.access, benGuest)).rejects.toMatchObject({
      code: "personAlreadyInGroup",
    });
    await expect(
      addKnownPerson(flat.access, inSki.participantId),
    ).rejects.toMatchObject({ code: "personAlreadyInGroup" });
  });

  it("can be picked again once the place is taken back", async () => {
    const { ski, benGuest } = await world();
    const added = await addKnownPerson(ski.access, benGuest);
    await removeParticipant(ski.access, added.participantId);

    await expect(addKnownPerson(ski.access, benGuest)).resolves.toMatchObject({
      displayName: "Ben",
    });
  });

  it("is never taken for another guest of the same name", async () => {
    const { ada, ski } = await world();
    await addTestParticipant(ski.groupId, "Ben");

    expect(guestsIn(await listKnownPeople(ada.userId))).toEqual([
      { name: "Ben", groups: ["Flat"] },
      { name: "Ben", groups: ["Ski trip"] },
    ]);
    // Another Ben is here already, and says nothing about this one.
    expect(
      guestsIn(await listKnownPeople(ada.userId, { forGroupId: ski.groupId })),
    ).toEqual([{ name: "Ben", groups: ["Flat"] }]);
  });

  it("gives way to the account, once one of their places has one", async () => {
    const { ada, ski, benGuest } = await world();
    await addKnownPerson(ski.access, benGuest);
    const ben = await createTestUser({ name: "Ben" });
    await getDb()
      .update(participants)
      .set({ userId: ben.userId })
      .where(eq(participants.id, benGuest));

    const offered = await listKnownPeople(ada.userId);
    expect(
      offered
        .filter((person) => person.name === "Ben")
        .map(({ guest, groups: where }) => ({ guest, groups: where })),
    ).toEqual([{ guest: false, groups: ["Flat"] }]);
  });

  it("is not the reader, once one of their places is the reader's own", async () => {
    const { ada, blaise, ski, benGuest } = await world();
    await join(blaise, ski.groupId);
    await addKnownPerson(ski.access, benGuest);
    // Blaise was Ben in a group of Ada's, and has since claimed that place.
    const book = await createTestGroup(ada, { name: "Book club" });
    const inBook = await addKnownPerson(book.access, benGuest);
    await getDb()
      .update(participants)
      .set({ userId: blaise.userId })
      .where(eq(participants.id, inBook.participantId));

    expect(guestsIn(await listKnownPeople(blaise.userId))).toEqual([]);
    expect(guestsIn(await listKnownPeople(ada.userId))).toEqual([]);
  });

  it("is not a place still waiting for an account's answer", async () => {
    const { ada, ski, blaiseInFlat } = await world();
    await addKnownPerson(ski.access, blaiseInFlat);

    expect(
      (await listKnownPeople(ada.userId))
        .filter((person) => person.name === "Blaise")
        .map((person) => person.guest),
    ).toEqual([false]);
  });

  it("may be added by a member, who is offered no accounts", async () => {
    const { blaise, grace, ski, benGuest } = await world();
    await join(blaise, ski.groupId);
    const access = await authorizeGroup(blaise, ski.groupId);

    const offered = await listKnownPeople(blaise.userId, {
      forGroupId: ski.groupId,
      accounts: false,
    });
    expect(offered.map((person) => person.name)).toEqual(["Ben"]);
    await expect(addKnownPerson(access, benGuest)).resolves.toMatchObject({
      displayName: "Ben",
    });
    expect(await inbox(grace.userId)).toEqual([]);
  });

  it("cannot be asked to take a place: there is no account to ask", async () => {
    const { ski, benGuest } = await world();
    const cyril = await addTestParticipant(ski.groupId, "Cyril");
    await expect(
      requestLinkForSeat(ski.access, {
        participantId: cyril,
        handle: benGuest,
      }),
    ).rejects.toMatchObject({ code: "personNotKnown" });
  });
});

describe("a new group's first people (board C6)", () => {
  it("asks the picked accounts and links nobody", async () => {
    const { ada, blaise, blaiseInFlat, benGuest } = await world();

    const created = await createGroup(ada, {
      name: "Climbing weekend",
      currencyMode: "separate",
      timezone: "UTC",
      ownerDisplayName: "Ada",
      participantNames: ["Cyril"],
      knownPeople: [blaiseInFlat, benGuest],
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
      { name: "Ben", userId: null },
    ]);
    const requests = await listSeatRequests(blaise.userId);
    expect(requests.map((request) => request.groupName)).toEqual([
      "Climbing weekend",
    ]);
  });
});
