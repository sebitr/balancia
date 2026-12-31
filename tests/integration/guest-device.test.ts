import { createTranslator } from "use-intl/core";
import en from "../../messages/en.json";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { groupMembers, participants } from "@/lib/db/schema";
import {
  AuthorizationError,
  authorizeGroup,
  type Actor,
} from "@/lib/security/authorization";
import {
  MAX_GUEST_SESSIONS,
  parseGuestCookie,
} from "@/lib/security/guest-device";
import {
  GUEST_COOKIE_NAME,
  redeemInvitation,
  resolveGuestSession,
} from "@/lib/security/guest-session";
import { createJoinLink } from "@/lib/security/join-link";
import { createInvitation, revokeInvitation } from "@/modules/groups/service";
import { joinAsGuest } from "@/modules/join/service";
import {
  addTestParticipant,
  createTestGroup,
  createTestUser,
} from "../helpers/factories";

/**
 * A guest in several groups on one device.
 *
 * Opening a second group's personal link used to replace the first in this
 * browser's cookie, so the guest lost the group they already had. The cookie
 * now holds a list, and these tests hold the three promises that made the
 * list safe to add (§3 of `docs/design/people-across-groups.md`):
 *
 *  - one session still reaches only its own group;
 *  - no seat is linked to an account without that account's own request;
 *  - no other person's account id reaches the browser.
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

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: "guestDevice") =>
    createTranslator({ locale: "en", messages: en, namespace }),
}));

const { getCurrentActor, getDeviceGuestSessions } =
  await import("@/lib/security/actor");
const {
  focusGroupOnDevice,
  keepGuestSession,
  listDeviceGroups,
  putGroupBackOnDevice,
  takeGroupOffDevice,
} = await import("@/modules/guests/device");
const { guestWayBack } = await import("@/modules/guests/way-back");
const { offerGuestSeats } = await import("@/modules/auth/session-handoff");
const { listBringableSeats } = await import("@/modules/guests/bring");
const { GET: openInvitation } = await import("@/app/join/[token]/route");
const { GET: openSharedLink } = await import("@/app/join/g/[token]/route");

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

/** Opens a personal link the way a browser does, through the real route. */
async function openLink(token: string): Promise<Response> {
  return openInvitation(
    new Request(`http://localhost/join/${token}`, {
      headers: { "user-agent": "Mozilla/5.0 (vitest)" },
    }),
    { params: Promise.resolve({ token }) } as never,
  );
}

/** Opens a group's shared link, through the real route; answers the path. */
async function openGroupLink(token: string): Promise<string> {
  const response = await openSharedLink(
    new Request(`http://localhost/join/g/${token}`, {
      headers: { "user-agent": "Mozilla/5.0 (vitest)" },
    }),
    { params: Promise.resolve({ token }) } as never,
  );
  expect(response.status).toBe(303);
  return new URL(response.headers.get("location")!).pathname;
}

/** Redeems a link and keeps the session on this device, as every way in does. */
async function holdLink(token: string) {
  return keepGuestSession(await redeemInvitation(token));
}

function heldTokens(): string[] {
  return parseGuestCookie(browser.jar.get(GUEST_COOKIE_NAME));
}

function guestOf(actor: Actor | null) {
  if (actor?.kind !== "guest") throw new Error("Expected a guest actor");
  return actor;
}

describe("a second guest link on the same device", () => {
  it("is added beside the first, not in its place", async () => {
    const flat = await groupWithLink("Flat");
    const ski = await groupWithLink("Ski trip");

    expect((await openLink(flat.invitation.token)).status).toBe(303);
    expect((await openLink(ski.invitation.token)).status).toBe(303);

    expect(heldTokens()).toHaveLength(2);
    const held = await getDeviceGuestSessions();
    // Newest first: the link opened last is the group being used.
    expect(held.map((session) => session.groupId)).toEqual([
      ski.group.groupId,
      flat.group.groupId,
    ]);
  });

  it("acts, in each group, as that group's own seat", async () => {
    const flat = await groupWithLink("Flat", "Ben");
    const ski = await groupWithLink("Ski trip", "Ben M.");
    await holdLink(flat.invitation.token);
    await holdLink(ski.invitation.token);

    const inFlat = guestOf(await getCurrentActor(flat.group.groupId));
    const inSki = guestOf(await getCurrentActor(ski.group.groupId));

    expect(inFlat.participantId).toBe(flat.participantId);
    expect(inFlat.displayName).toBe("Ben");
    expect(inSki.participantId).toBe(ski.participantId);
    expect(inSki.displayName).toBe("Ben M.");

    const flatAccess = await authorizeGroup(inFlat, flat.group.groupId);
    expect(flatAccess.participantId).toBe(flat.participantId);
    expect(flatAccess.role).toBe("guest");
  });

  it("keeps one seat per group: a newer link for the same group replaces the older", async () => {
    const flat = await groupWithLink("Flat");
    const ski = await groupWithLink("Ski trip");
    await holdLink(flat.invitation.token);
    await holdLink(ski.invitation.token);

    // A second seat in the flat, opened on the same device.
    const otherSeat = await addTestParticipant(flat.group.groupId, "Blaise");
    const otherLink = await createInvitation(flat.group.access, {
      participantId: otherSeat,
    });
    await holdLink(otherLink.token);

    const held = await getDeviceGuestSessions();
    expect(held.map((session) => session.groupId)).toEqual([
      flat.group.groupId,
      ski.group.groupId,
    ]);
    const inFlat = guestOf(await getCurrentActor(flat.group.groupId));
    expect(inFlat.participantId).toBe(otherSeat);
  });

  it("still reads a cookie written before the list, holding one bare token", async () => {
    const flat = await groupWithLink("Flat");
    const redeemed = await redeemInvitation(flat.invitation.token);
    browser.jar.set(GUEST_COOKIE_NAME, redeemed.token);

    const actor = guestOf(await getCurrentActor(flat.group.groupId));
    expect(actor.participantId).toBe(flat.participantId);
  });

  it("drops a session whose link was revoked the next time the list is written", async () => {
    const flat = await groupWithLink("Flat");
    const ski = await groupWithLink("Ski trip");
    const birthday = await groupWithLink("Birthday dinner");
    await holdLink(flat.invitation.token);
    await holdLink(ski.invitation.token);

    await revokeInvitation(flat.group.access, flat.participantId);
    await holdLink(birthday.invitation.token);

    expect(heldTokens()).toHaveLength(2);
    const held = await getDeviceGuestSessions();
    expect(held.map((session) => session.groupId)).toEqual([
      birthday.group.groupId,
      ski.group.groupId,
    ]);
  });

  it("at the cap, takes the group opened longest ago off this device and leaves its link working", async () => {
    const links = [];
    for (let index = 0; index <= MAX_GUEST_SESSIONS; index += 1) {
      links.push(await groupWithLink(`Group ${index}`));
    }
    let lastKept = null;
    for (const link of links) lastKept = await holdLink(link.invitation.token);

    const oldest = links[0]!;
    expect(lastKept?.dropped.map((session) => session.groupId)).toEqual([
      oldest.group.groupId,
    ]);
    expect(heldTokens()).toHaveLength(MAX_GUEST_SESSIONS);
    expect(
      (await getDeviceGuestSessions()).some(
        (session) => session.groupId === oldest.group.groupId,
      ),
    ).toBe(false);

    // Nothing was revoked: the link still opens the group.
    await holdLink(oldest.invitation.token);
    expect(guestOf(await getCurrentActor(oldest.group.groupId)).groupId).toBe(
      oldest.group.groupId,
    );
  });
});

describe("one session still reaches only its own group", () => {
  it("refuses a group the device holds no session for", async () => {
    const flat = await groupWithLink("Flat");
    const ski = await groupWithLink("Ski trip");
    const strangers = await groupWithLink("Somebody else's group");
    await holdLink(flat.invitation.token);
    await holdLink(ski.invitation.token);

    const actor = await getCurrentActor(strangers.group.groupId);
    // Some held seat is chosen, and it is not one in the stranger's group…
    expect(guestOf(actor).groupId).not.toBe(strangers.group.groupId);
    // …so the group is refused exactly as it was with one session.
    await expect(
      authorizeGroup(actor, strangers.group.groupId),
    ).rejects.toBeInstanceOf(AuthorizationError);
  });

  it("refuses the other held group to a seat asked about the wrong one", async () => {
    const flat = await groupWithLink("Flat");
    const ski = await groupWithLink("Ski trip");
    await holdLink(flat.invitation.token);
    await holdLink(ski.invitation.token);

    const inFlat = await getCurrentActor(flat.group.groupId);
    await expect(
      authorizeGroup(inFlat, ski.group.groupId),
    ).rejects.toBeInstanceOf(AuthorizationError);
  });

  it("stops reaching a group once it is taken off the device, and Undo puts it back", async () => {
    const flat = await groupWithLink("Flat");
    const ski = await groupWithLink("Ski trip");
    await holdLink(flat.invitation.token);
    await holdLink(ski.invitation.token);

    expect(await takeGroupOffDevice(flat.group.groupId)).toBe(true);
    expect(heldTokens()).toHaveLength(1);
    await expect(
      authorizeGroup(
        await getCurrentActor(flat.group.groupId),
        flat.group.groupId,
      ),
    ).rejects.toBeInstanceOf(AuthorizationError);

    expect(await putGroupBackOnDevice(flat.group.groupId)).toBe(true);
    const back = await getCurrentActor(flat.group.groupId);
    expect((await authorizeGroup(back, flat.group.groupId)).participantId).toBe(
      flat.participantId,
    );
  });

  it("gives an Undo nothing the device did not just give up", async () => {
    const flat = await groupWithLink("Flat");
    const ski = await groupWithLink("Ski trip");
    await holdLink(flat.invitation.token);

    // Never held, so never parked: Undo cannot conjure a seat in it.
    expect(await putGroupBackOnDevice(ski.group.groupId)).toBe(false);
    expect(await takeGroupOffDevice(ski.group.groupId)).toBe(false);
    expect(
      (await getDeviceGuestSessions()).map((session) => session.groupId),
    ).toEqual([flat.group.groupId]);
  });

  it("leaves the seat and its link untouched when a group is taken off", async () => {
    const flat = await groupWithLink("Flat");
    const redeemed = await redeemInvitation(flat.invitation.token);
    await keepGuestSession(redeemed);

    await takeGroupOffDevice(flat.group.groupId);

    // Another device holding the same session, or the link, still opens it.
    expect(await resolveGuestSession(redeemed.token)).not.toBeNull();
    expect(await redeemInvitation(flat.invitation.token)).toBeTruthy();
  });
});

describe("no seat is linked to an account without that account's own request", () => {
  async function seatOwner(participantId: string) {
    const [row] = await getDb()
      .select({ userId: participants.userId })
      .from(participants)
      .where(eq(participants.id, participantId));
    return row?.userId ?? null;
  }

  it("links nothing for holding several sessions", async () => {
    const flat = await groupWithLink("Flat");
    const ski = await groupWithLink("Ski trip");
    await openLink(flat.invitation.token);
    await openLink(ski.invitation.token);

    expect(await seatOwner(flat.participantId)).toBeNull();
    expect(await seatOwner(ski.participantId)).toBeNull();
  });

  it("claims nothing on sign-in: every seat waits for the checklist", async () => {
    const flat = await groupWithLink("Flat");
    const ski = await groupWithLink("Ski trip");
    await holdLink(flat.invitation.token);
    await holdLink(ski.invitation.token);
    const ben = await createTestUser({ name: "Ben" });

    // Sign-in used to claim the seat at the front of the cookie on the spot.
    // It offers them all instead, and links none until the reader confirms
    // (`tests/integration/claim-all-guest-seats.test.ts`).
    expect(await offerGuestSeats(ben.userId)).toBe(2);

    expect(await seatOwner(ski.participantId)).toBeNull();
    expect(await seatOwner(flat.participantId)).toBeNull();
    const memberships = await getDb()
      .select({ groupId: groupMembers.groupId })
      .from(groupMembers)
      .where(eq(groupMembers.userId, ben.userId));
    expect(memberships).toEqual([]);
    expect(
      (await getDeviceGuestSessions()).map((session) => session.groupId),
    ).toEqual([ski.group.groupId, flat.group.groupId]);
  });

  it("puts the group 'Create your account' was pressed in first on the checklist", async () => {
    const flat = await groupWithLink("Flat");
    const ski = await groupWithLink("Ski trip");
    await holdLink(flat.invitation.token);
    await holdLink(ski.invitation.token);
    const ben = await createTestUser({ name: "Ben" });

    expect(await focusGroupOnDevice(flat.group.groupId)).toBe(true);
    expect(
      (await listBringableSeats(ben.userId)).map((seat) => seat.groupId),
    ).toEqual([flat.group.groupId, ski.group.groupId]);
    expect(await seatOwner(flat.participantId)).toBeNull();
  });

  it("cannot be pointed at a group the device holds no seat in", async () => {
    const flat = await groupWithLink("Flat");
    const strangers = await groupWithLink("Somebody else's group");
    await holdLink(flat.invitation.token);
    const ben = await createTestUser({ name: "Ben" });

    expect(await focusGroupOnDevice(strangers.group.groupId)).toBe(false);
    expect(
      (await listBringableSeats(ben.userId)).map((seat) => seat.groupId),
    ).toEqual([flat.group.groupId]);
    expect(await seatOwner(strangers.participantId)).toBeNull();
  });
});

describe("the list of groups on this device", () => {
  it("carries no account id, not even of the people who have one", async () => {
    const flat = await groupWithLink("Flat");
    const ski = await groupWithLink("Ski trip");
    // Somebody with an account in the flat, beside the owner.
    const grace = await createTestUser({ name: "Grace" });
    await getDb()
      .update(participants)
      .set({ userId: grace.userId })
      .where(
        inArray(participants.id, [
          await addTestParticipant(flat.group.groupId, "Grace"),
        ]),
      );
    await holdLink(flat.invitation.token);
    await holdLink(ski.invitation.token);

    const rows = await listDeviceGroups(await getDeviceGuestSessions());

    expect(rows.map((row) => row.groupId)).toEqual([
      ski.group.groupId,
      flat.group.groupId,
    ]);
    expect(rows[1]).toMatchObject({
      name: "Flat",
      seatName: "Ben",
      participantCount: 3,
      positions: [],
    });
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual([
        "groupId",
        "icon",
        "iconColor",
        "name",
        "participantCount",
        "positions",
        "seatName",
      ]);
    }
    const sent = JSON.stringify(rows);
    for (const userId of [flat.owner.userId, ski.owner.userId, grace.userId]) {
      expect(sent).not.toContain(userId);
    }
  });
});

describe("the way back from the sign-in page and the homepage", () => {
  it("names the one group, or says there are several, and never an id", async () => {
    expect(await guestWayBack()).toBeNull();

    const flat = await groupWithLink("Flat");
    await holdLink(flat.invitation.token);
    const one = await guestWayBack();
    expect(one).toMatchObject({ href: "/groups", label: "Continue to Flat" });

    const ski = await groupWithLink("Ski trip");
    await holdLink(ski.invitation.token);
    const two = await guestWayBack();
    expect(two).toMatchObject({
      href: "/groups",
      label: "Continue to your groups",
    });
    // Both pages carry the page counter.
    for (const id of [flat.group.groupId, ski.group.groupId]) {
      expect(JSON.stringify([one, two])).not.toContain(id);
    }
  });
});

/**
 * The link most guests have is the group's, because it is the one that gets
 * posted in a chat — so it is also the one they open to come back. They used
 * to be met as a stranger: their own name was refused as somebody else's, and
 * typing it again made a second place that took the first one's off this
 * device.
 */
describe("a group's shared link, opened again by one of its guests", () => {
  /** Joins through the shared link as somebody new, as the join flow does. */
  async function joinedByLink(name: string) {
    const owner = await createTestUser({ name: `${name} owner` });
    const group = await createTestGroup(owner, { name });
    const link = await createJoinLink(group.groupId);
    const outcome = await joinAsGuest({
      groupId: group.groupId,
      participantId: null,
      displayName: "Cleo",
    });
    if (outcome.status !== "joined") throw new Error("Expected a join");
    await holdLink(outcome.invitationToken);
    return { owner, group, link };
  }

  it("opens the group they are in", async () => {
    const flat = await joinedByLink("Flat");
    const before = heldTokens();

    expect(await openGroupLink(flat.link.token)).toBe(
      `/groups/${flat.group.groupId}`,
    );
    expect(heldTokens()).toEqual(before);
  });

  it("finds the group behind one opened since", async () => {
    const flat = await joinedByLink("Flat");
    await joinedByLink("Ski trip");

    expect(await openGroupLink(flat.link.token)).toBe(
      `/groups/${flat.group.groupId}`,
    );
  });

  it("still asks who they are in a group they have no place in", async () => {
    await joinedByLink("Flat");
    const ski = await groupWithLink("Ski trip");
    const link = await createJoinLink(ski.group.groupId);

    expect(await openGroupLink(link.token)).toBe("/join/start");
  });

  it("asks again once their place in the group is gone", async () => {
    const flat = await groupWithLink("Flat");
    const link = await createJoinLink(flat.group.groupId);
    await holdLink(flat.invitation.token);
    await revokeInvitation(flat.group.access, flat.participantId);

    expect(await openGroupLink(link.token)).toBe("/join/start");
  });
});
