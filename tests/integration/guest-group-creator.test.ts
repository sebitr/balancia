import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import { participants } from "@/lib/db/schema";
import {
  authorizeGroup,
  AuthorizationError,
  permissionsForRole,
  type Actor,
} from "@/lib/security/authorization";
import {
  redeemInvitation,
  resolveGuestSession,
} from "@/lib/security/guest-session";
import {
  createJoinLink,
  describeJoinLink,
  resolveJoinLink,
} from "@/lib/security/join-link";
import {
  addParticipant,
  createGroupAsGuest,
  createInvitation,
  removeParticipant,
  updateParticipant,
} from "@/modules/groups/service";
import { claimGuestSession } from "@/modules/guests/service";
import { joinAsGuest } from "@/modules/join/service";
import { createTestUser } from "../helpers/factories";

/**
 * What the person who started a group without an account may do in it.
 *
 * Nobody owns such a group yet, so nobody held the door at all: its creator
 * could neither add a name nor see the link again after the screen that first
 * showed it. Their seat now holds those two things, and only while the group
 * has no owner. No other guest gains anything.
 */

const current = vi.hoisted(() => ({ actor: null as unknown }));
vi.mock("@/lib/security/actor", () => ({
  getCurrentActor: async () => current.actor,
  getCurrentUser: async () => null,
  getDeviceGuestSessions: async () => [],
}));

const { GET, POST } =
  await import("@/app/api/groups/[groupId]/join-link/route");

async function guestActor(invitationToken: string) {
  const redeemed = await redeemInvitation(invitationToken);
  const session = await resolveGuestSession(redeemed.token);
  if (!session) throw new Error("no session");
  const actor: Actor = {
    kind: "guest",
    groupId: session.groupId,
    participantId: session.participantId,
    displayName: session.displayName,
    sessionId: session.sessionId,
  };
  return { actor, token: redeemed.token };
}

async function startedByGuest() {
  const created = await createGroupAsGuest({
    name: "Lisbon trip",
    displayName: "Dana",
    timezone: "Europe/Lisbon",
    baseCurrency: "EUR",
  });
  const creator = await guestActor(created.invitationToken);
  const link = await resolveJoinLink(created.invite.url.split("/join/g/")[1]!);
  const joined = await joinAsGuest({
    groupId: link.groupId,
    participantId: null,
    displayName: "Ben",
  });
  if (joined.status !== "joined") throw new Error(joined.status);
  const other = await guestActor(joined.invitationToken);
  return { created, creator, other };
}

const at = (groupId: string) => ({ params: Promise.resolve({ groupId }) });

beforeEach(() => {
  current.actor = null;
});

describe("the creator's seat, while the group has no owner", () => {
  it("holds the two things a new group needs, and nothing else", async () => {
    const { created, creator } = await startedByGuest();
    const access = await authorizeGroup(creator.actor, created.id);

    expect(access.role).toBe("guest");
    expect(access.permissions).toEqual({
      ...permissionsForRole("guest"),
      manageParticipants: true,
      manageGroupLink: true,
    });
  });

  it("adds a name, and still cannot remove one or mint a personal link", async () => {
    const { created, creator } = await startedByGuest();
    const access = await authorizeGroup(creator.actor, created.id);

    const id = await addParticipant(access, { displayName: "Ana", email: "" });
    await expect(removeParticipant(access, id)).rejects.toThrow(
      AuthorizationError,
    );
    await expect(
      createInvitation(access, { participantId: id }),
    ).rejects.toThrow(AuthorizationError);
  });

  it("neither sets nor wipes an address it is never shown", async () => {
    const { created, creator } = await startedByGuest();
    const access = await authorizeGroup(creator.actor, created.id);
    const id = await addParticipant(access, {
      displayName: "Ana",
      email: "ana@example.com",
    });
    const email = async () =>
      (
        await getDb()
          .select({ email: participants.email })
          .from(participants)
          .where(eq(participants.id, id))
      )[0]?.email;
    expect(await email()).toBeNull();

    await getDb()
      .update(participants)
      .set({ email: "ana@example.com" })
      .where(eq(participants.id, id));
    await updateParticipant(access, id, { displayName: "Anna", email: "" });
    expect(await email()).toBe("ana@example.com");
  });

  it("reads the group's link and makes a new one", async () => {
    const { created, creator } = await startedByGuest();
    current.actor = creator.actor;

    const read = await GET(new Request("http://localhost"), at(created.id));
    expect(read.status).toBe(200);
    expect((await read.json()).link.url).toBe(created.invite.url);

    const made = await POST(
      new Request("http://localhost", { method: "POST", body: "{}" }),
      at(created.id),
    );
    expect(made.status).toBe(201);
    expect((await made.json()).url).not.toBe(created.invite.url);
  });

  it("reaches no other group", async () => {
    const { creator } = await startedByGuest();
    const elsewhere = await startedByGuest();
    await expect(
      authorizeGroup(creator.actor, elsewhere.created.id),
    ).rejects.toThrow(AuthorizationError);
  });
});

describe("every other guest", () => {
  it("gains nothing in a group nobody owns", async () => {
    const { created, other } = await startedByGuest();
    const access = await authorizeGroup(other.actor, created.id);
    expect(access.permissions).toEqual(permissionsForRole("guest"));
    await expect(
      addParticipant(access, { displayName: "Ana", email: "" }),
    ).rejects.toThrow(AuthorizationError);

    current.actor = other.actor;
    const request = () =>
      new Request("http://localhost", { method: "POST", body: "{}" });
    expect((await GET(request(), at(created.id))).status).toBe(403);
    expect((await POST(request(), at(created.id))).status).toBe(403);
    // The creator's link is still the one they made.
    expect((await describeJoinLink(created.id))?.url).toBe(created.invite.url);
  });
});

describe("once somebody owns the group", () => {
  it("the creator's seat is the owner's, and no guest holds the door", async () => {
    const { created, creator, other } = await startedByGuest();
    const dana = await createTestUser();
    expect((await claimGuestSession(dana.userId, creator.token)).status).toBe(
      "claimed",
    );

    // The session a device still held for that seat, replayed. The claim
    // revokes it; the permission must not depend on that alone.
    const replayed = await authorizeGroup(creator.actor, created.id);
    expect(replayed.permissions).toEqual(permissionsForRole("guest"));
    const access = await authorizeGroup(other.actor, created.id);
    expect(access.permissions).toEqual(permissionsForRole("guest"));

    // And the owner's link is as it was for them.
    await createJoinLink(created.id, {
      createdByUserId: dana.userId,
      expiresAt: null,
    });
  });
});
