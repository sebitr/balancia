import { and, eq, isNull, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import {
  groupMembers,
  guestInvitations,
  notifications,
  participants,
} from "@/lib/db/schema";
import {
  InvalidInvitationError,
  redeemInvitation,
  resolveGuestSession,
} from "@/lib/security/guest-session";
import { deleteAccount } from "@/modules/auth/service";
import {
  listKnownPeople,
  requestLinkForSeat,
} from "@/modules/groups/known-people";
import {
  createInvitation,
  removeParticipant,
  revokeInvitation,
} from "@/modules/groups/service";
import {
  claimGuestSession,
  claimGuestSessions,
} from "@/modules/guests/service";
import { redeemInvitationAs } from "@/modules/join/redeem";
import {
  declineSeatRequest,
  listSeatRequests,
  undoDeclineSeatRequest,
} from "@/modules/join/requests";
import { claimMember, createMember, joinAsGuest } from "@/modules/join/service";
import {
  addTestParticipant,
  createTestGroup,
  createTestUser,
} from "../helpers/factories";

/**
 * What a retired personal link says about itself.
 *
 * Two retirements look the same from the outside — the owner revoked it, or
 * the person it was sent to made an account — and only the second has an
 * answer other than "ask for a fresh one": sign in. The refusal carries which
 * it was, so the dead-link screen can say so.
 */
describe("a personal link after its guest claimed an account", () => {
  it("says it was claimed, not merely that it no longer works", async () => {
    const owner = await createTestUser();
    const group = await createTestGroup(owner);
    const grace = await addTestParticipant(group.groupId, "Grace");
    const invitation = await createInvitation(group.access, {
      participantId: grace,
    });
    const redeemed = await redeemInvitation(invitation.token);
    const account = await createTestUser();
    const claim = await claimGuestSession(account.userId, redeemed.token);
    expect(claim.status).toBe("claimed");

    const refusal = await redeemInvitation(invitation.token).catch(
      (error: unknown) => error,
    );

    expect(refusal).toBeInstanceOf(InvalidInvitationError);
    expect((refusal as InvalidInvitationError).reason).toBe("claimed");
  });

  it("keeps a link the owner revoked as merely invalid", async () => {
    const owner = await createTestUser();
    const group = await createTestGroup(owner);
    const grace = await addTestParticipant(group.groupId, "Grace");
    const invitation = await createInvitation(group.access, {
      participantId: grace,
    });
    await revokeInvitation(group.access, grace);

    const refusal = await redeemInvitation(invitation.token).catch(
      (error: unknown) => error,
    );

    expect((refusal as InvalidInvitationError).reason).toBe("invalid");
  });

  it("calls a token nobody issued invalid", async () => {
    const refusal = await redeemInvitation("not-a-token").catch(
      (error: unknown) => error,
    );
    expect((refusal as InvalidInvitationError).reason).toBe("invalid");
  });
});

/**
 * The same retirement, when the seat is claimed some other way than from the
 * guest's own browser.
 *
 * The native app takes a personal link with `POST /api/join/<token>`, and the
 * group-wide link lets an account pick a listed name. Both link the seat in
 * `claimMember`, which used to leave the seat's personal link live: the URL —
 * no expiry, by default — went on minting guest sessions acting as the
 * account's participant, and the People screen, showing the seat as an
 * account now, offered nobody a way to revoke it.
 */
describe("a personal link after its seat was claimed through a join", () => {
  async function seatWithLink() {
    const owner = await createTestUser();
    const group = await createTestGroup(owner);
    const grace = await addTestParticipant(group.groupId, "Grace");
    const invitation = await createInvitation(group.access, {
      participantId: grace,
    });
    // Opened once in a browser before the claim, as a link sent in a chat is.
    const earlier = await redeemInvitation(invitation.token);
    return { group, grace, invitation, earlierSession: earlier.token };
  }

  it("stops opening once the app has taken it with an account", async () => {
    const { invitation, earlierSession } = await seatWithLink();
    const account = await createTestUser();

    await redeemInvitationAs({
      token: invitation.token,
      userId: account.userId,
    });

    const refusal = await redeemInvitation(invitation.token).catch(
      (error: unknown) => error,
    );
    expect((refusal as InvalidInvitationError).reason).toBe("claimed");
    await expect(resolveGuestSession(earlierSession)).resolves.toBeNull();
  });

  it("stops opening once an account picked the name from the group link", async () => {
    const { group, grace, invitation, earlierSession } = await seatWithLink();
    const account = await createTestUser();

    await expect(
      claimMember({
        groupId: group.groupId,
        participantId: grace,
        userId: account.userId,
      }),
    ).resolves.toMatchObject({ status: "joined" });

    await expect(redeemInvitation(invitation.token)).rejects.toBeInstanceOf(
      InvalidInvitationError,
    );
    await expect(resolveGuestSession(earlierSession)).resolves.toBeNull();
    const [row] = await getDb()
      .select({ revokedAt: guestInvitations.revokedAt })
      .from(guestInvitations)
      .where(eq(guestInvitations.id, invitation.invitationId));
    expect(row?.revokedAt).not.toBeNull();
  });

  it("refuses a link left live on a seat that has an account anyway", async () => {
    // What a claim made before the fix left behind: the row says live, the
    // seat says account. The seat wins, for the link and for its sessions.
    const { grace, invitation, earlierSession } = await seatWithLink();
    const account = await createTestUser();
    await getDb()
      .update(participants)
      .set({ userId: account.userId })
      .where(eq(participants.id, grace));

    const refusal = await redeemInvitation(invitation.token).catch(
      (error: unknown) => error,
    );
    expect((refusal as InvalidInvitationError).reason).toBe("claimed");
    await expect(resolveGuestSession(earlierSession)).resolves.toBeNull();
  });
});

/**
 * Every link to a place goes when the place gets an account, not only the one
 * the claim came through.
 *
 * A place has at most one live personal link, so what can stand beside it is a
 * request sent to an account.
 */

/** Grace's place with her personal link, and a request asking Ben to take it. */
async function seatWithLinkAndRequest() {
  const owner = await createTestUser();
  const group = await createTestGroup(owner);
  const grace = await addTestParticipant(group.groupId, "Grace");
  const invitation = await createInvitation(group.access, {
    participantId: grace,
  });
  const { token } = await redeemInvitation(invitation.token);

  // Ben can be picked because he shares another group with the owner.
  const ben = await createTestUser({ name: "Ben" });
  const other = await createTestGroup(owner);
  await createMember({
    groupId: other.groupId,
    userId: ben.userId,
    displayName: "Ben",
  });
  const [person] = await listKnownPeople(owner.userId, {
    forGroupId: group.groupId,
  });
  const request = await requestLinkForSeat(group.access, {
    participantId: grace,
    handle: person!.handle,
  });
  return { owner, group, grace, invitation, token, ben, request };
}

async function liveLinks(participantId: string) {
  const rows = await getDb()
    .select({ id: guestInvitations.id })
    .from(guestInvitations)
    .where(
      and(
        eq(guestInvitations.participantId, participantId),
        isNull(guestInvitations.revokedAt),
      ),
    );
  return rows.map((row) => row.id).sort();
}

async function requestNotices(invitationId: string) {
  return getDb()
    .select({ id: notifications.id })
    .from(notifications)
    .where(
      and(
        eq(notifications.type, "invitation.received"),
        eq(notifications.entityId, invitationId),
      ),
    );
}

/**
 * Resolves once `pending` has settled or some statement is waiting on a lock,
 * so a test holding one knows the other side has gone as far as it can.
 */
async function settledOrBlocked(pending: Promise<unknown>): Promise<void> {
  let settled = false;
  void pending.then(
    () => (settled = true),
    () => (settled = true),
  );
  for (let attempt = 0; attempt < 500 && !settled; attempt += 1) {
    const { rows } = await getDb().execute(
      sql`SELECT 1 FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    if (rows.length > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  // Neither: the test would be racing, so say so instead.
  if (!settled) throw new Error("Nothing settled and nothing is waiting");
}

describe("every link to a place that got an account", () => {
  it("retires the request beside the link a guest claimed through", async () => {
    const { group, grace, token, ben, request } =
      await seatWithLinkAndRequest();
    const hopper = await addTestParticipant(group.groupId, "Hopper");
    const elsewhere = await createInvitation(group.access, {
      participantId: hopper,
    });
    const elsewhereSession = await redeemInvitation(elsewhere.token);
    const account = await createTestUser();

    await expect(
      claimGuestSession(account.userId, token),
    ).resolves.toMatchObject({ status: "claimed" });

    await expect(liveLinks(grace)).resolves.toEqual([]);
    await expect(requestNotices(request.invitationId)).resolves.toEqual([]);
    await expect(
      resolveGuestSession(elsewhereSession.token),
    ).resolves.not.toBeNull();
    await expect(liveLinks(hopper)).resolves.toEqual([elsewhere.invitationId]);

    // The account going leaves the place nobody's again, and nothing returns.
    await deleteAccount(account.userId);
    await expect(listSeatRequests(ben.userId)).resolves.toEqual([]);
  });

  it("leaves every link live when the claim is refused", async () => {
    const { owner, grace, invitation, token, request } =
      await seatWithLinkAndRequest();

    // The owner already has a place in the group.
    await expect(claimGuestSession(owner.userId, token)).resolves.toMatchObject(
      { status: "conflict" },
    );

    await expect(liveLinks(grace)).resolves.toEqual(
      [invitation.invitationId, request.invitationId].sort(),
    );
    await expect(resolveGuestSession(token)).resolves.not.toBeNull();
  });

  it("refuses a claim whose link is replaced while it waits", async () => {
    const owner = await createTestUser();
    const group = await createTestGroup(owner);
    const grace = await addTestParticipant(group.groupId, "Grace");
    const first = await createInvitation(group.access, {
      participantId: grace,
    });
    const { token } = await redeemInvitation(first.token);
    const account = await createTestUser();

    const { claim, second, secondSession } = await getDb().transaction(
      async (tx) => {
        await tx
          .select({ id: participants.id })
          .from(participants)
          .where(eq(participants.id, grace))
          .for("no key update");
        // The claim reads its session, then waits for the place.
        const claim = claimGuestSession(account.userId, token);
        await settledOrBlocked(claim);
        const second = await createInvitation(
          group.access,
          { participantId: grace },
          { db: tx },
        );
        const redeemed = await redeemInvitation(second.token, { db: tx });
        return { claim, second, secondSession: redeemed.token };
      },
    );
    await expect(claim).resolves.toEqual({ status: "none" });

    // Nothing changed: the new link and its session are still the guest's.
    await expect(liveLinks(grace)).resolves.toEqual([second.invitationId]);
    await expect(resolveGuestSession(secondSession)).resolves.not.toBeNull();
  });

  it("makes no guest link for a place being claimed", async () => {
    const owner = await createTestUser();
    const group = await createTestGroup(owner);
    const grace = await addTestParticipant(group.groupId, "Grace");
    const account = await createTestUser();

    const join = await getDb().transaction(async (tx) => {
      await claimMember(
        {
          groupId: group.groupId,
          participantId: grace,
          userId: account.userId,
        },
        { db: tx },
      );
      const join = joinAsGuest({
        groupId: group.groupId,
        participantId: grace,
        displayName: "Grace",
      });
      await settledOrBlocked(join);
      return { pending: join };
    });

    await expect(join.pending).resolves.toEqual({ status: "taken" });
    await expect(liveLinks(grace)).resolves.toEqual([]);
  });

  it("does not bring a declined request back over a claim", async () => {
    const { group, grace, ben, request } = await seatWithLinkAndRequest();
    await declineSeatRequest({
      invitationId: request.invitationId,
      userId: ben.userId,
    });
    const account = await createTestUser();

    const undo = await getDb().transaction(async (tx) => {
      await claimMember(
        {
          groupId: group.groupId,
          participantId: grace,
          userId: account.userId,
        },
        { db: tx },
      );
      const undo = undoDeclineSeatRequest({
        invitationId: request.invitationId,
        userId: ben.userId,
      }).then(
        () => "restored",
        () => "refused",
      );
      await settledOrBlocked(undo);
      return { pending: undo };
    });

    await expect(undo.pending).resolves.toBe("refused");
    await expect(liveLinks(grace)).resolves.toEqual([]);
  });
});

/**
 * The other side of each race, and what was already standing: whoever gets to
 * the place second finds what the first one did.
 */
describe("a place that changes while somebody else is using it", () => {
  async function seatWithSession() {
    const owner = await createTestUser();
    const group = await createTestGroup(owner);
    const grace = await addTestParticipant(group.groupId, "Grace");
    const invitation = await createInvitation(group.access, {
      participantId: grace,
    });
    const { token } = await redeemInvitation(invitation.token);
    return { group, grace, invitation, token };
  }

  async function holder(participantId: string) {
    const [row] = await getDb()
      .select({ userId: participants.userId })
      .from(participants)
      .where(eq(participants.id, participantId));
    return row!.userId;
  }

  it("makes no personal link for a place being claimed", async () => {
    const owner = await createTestUser();
    const group = await createTestGroup(owner);
    const grace = await addTestParticipant(group.groupId, "Grace");
    const account = await createTestUser();

    const link = await getDb().transaction(async (tx) => {
      await claimMember(
        {
          groupId: group.groupId,
          participantId: grace,
          userId: account.userId,
        },
        { db: tx },
      );
      const made = createInvitation(group.access, {
        participantId: grace,
      }).then(
        () => "made",
        (error: unknown) => (error as { code?: string }).code,
      );
      await settledOrBlocked(made);
      return { pending: made };
    });

    await expect(link.pending).resolves.toBe("participantHasAccount");
    await expect(liveLinks(grace)).resolves.toEqual([]);
  });

  it("refuses a claim whose place is removed while it waits", async () => {
    const { group, grace, token } = await seatWithSession();
    const account = await createTestUser();

    const claim = await getDb().transaction(async (tx) => {
      await removeParticipant(group.access, grace, { db: tx });
      const claimed = claimGuestSession(account.userId, token);
      await settledOrBlocked(claimed);
      return { pending: claimed };
    });

    await expect(claim.pending).resolves.toEqual({ status: "none" });
    await expect(holder(grace)).resolves.toBeNull();
    await expect(
      getDb()
        .select()
        .from(groupMembers)
        .where(eq(groupMembers.userId, account.userId)),
    ).resolves.toEqual([]);
  });

  it("refuses a claim whose link is revoked while it waits", async () => {
    const { group, grace, token } = await seatWithSession();
    const account = await createTestUser();

    const claim = await getDb().transaction(async (tx) => {
      await revokeInvitation(group.access, grace, { db: tx });
      const claimed = claimGuestSessions(
        account.userId,
        [token],
        [group.groupId],
      );
      await settledOrBlocked(claimed);
      return { pending: claimed };
    });

    await expect(claim.pending).resolves.toEqual([
      { status: "gone", groupId: group.groupId },
    ]);
    await expect(holder(grace)).resolves.toBeNull();
  });

  it("calls a name with a personal link taken, and leaves the link alone", async () => {
    const { group, grace, invitation, token } = await seatWithSession();

    await expect(
      joinAsGuest({
        groupId: group.groupId,
        participantId: grace,
        displayName: "Grace",
      }),
    ).resolves.toEqual({ status: "taken" });

    await expect(liveLinks(grace)).resolves.toEqual([invitation.invitationId]);
    await expect(resolveGuestSession(token)).resolves.not.toBeNull();
  });

  it("retires what an earlier claim left, when the account is closed", async () => {
    const { group, grace, invitation, token } = await seatWithSession();
    const hopper = await addTestParticipant(group.groupId, "Hopper");
    const elsewhere = await createInvitation(group.access, {
      participantId: hopper,
    });
    // A claim that linked the place and left its link and session standing.
    const account = await createTestUser();
    await getDb()
      .update(participants)
      .set({ userId: account.userId })
      .where(eq(participants.id, grace));
    await getDb().insert(groupMembers).values({
      groupId: group.groupId,
      userId: account.userId,
      participantId: grace,
      role: "member",
    });

    await deleteAccount(account.userId);

    await expect(holder(grace)).resolves.toBeNull();
    await expect(redeemInvitation(invitation.token)).rejects.toBeInstanceOf(
      InvalidInvitationError,
    );
    await expect(resolveGuestSession(token)).resolves.toBeNull();
    await expect(liveLinks(hopper)).resolves.toEqual([elsewhere.invitationId]);
  });
});
