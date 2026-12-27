import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import {
  groupMembers,
  guestInvitations,
  notifications,
  participants,
} from "@/lib/db/schema";
import type { GuestActor, UserActor } from "@/lib/security/authorization";
import { createApiToken } from "@/modules/api-tokens/service";
import { createExpense } from "@/modules/expenses/service";
import { expenseInputSchema } from "@/modules/expenses/schemas";
import { addKnownPerson, listKnownPeople } from "@/modules/groups/known-people";
import { createMember } from "@/modules/join/service";
import {
  createTestGroup,
  createTestUser,
  isoToday,
} from "../helpers/factories";

/**
 * A request to take a seat, answered from the phone.
 *
 * The web inbox draws a card with Accept and Not me for every request an
 * owner sends by picking somebody they know. These routes are the same three
 * answers, and the same rules, for a client that cannot run a Server Action:
 *
 *  - only the account the request names can see it or answer it, and anybody
 *    else is told exactly what a request that never existed is told;
 *  - nothing about the group's money before Accept
 *    (`docs/design/people-across-groups.md` §8, answer 7);
 *  - no other person's account id in any answer (§3, rule 6).
 *
 * Driven through the route handlers, because each rule is kept by the route
 * as much as by the service: what it serialises, which credential it reads,
 * what a refusal says. The routes are refused to every key, so the session a
 * phone signs in with is the one way in, and that is what is mocked.
 */

const cookieActor = vi.hoisted(() => ({
  value: null as UserActor | GuestActor | null,
}));

vi.mock("@/lib/security/actor", () => ({
  getCurrentUser: async () =>
    cookieActor.value?.kind === "user" ? cookieActor.value : null,
  getCurrentActor: async () => cookieActor.value,
  getClientIp: async () => "127.0.0.1",
}));

const listRoute = await import("@/app/api/seat-requests/route");
const acceptRoute =
  await import("@/app/api/seat-requests/[requestId]/accept/route");
const declineRoute =
  await import("@/app/api/seat-requests/[requestId]/decline/route");

beforeEach(() => {
  cookieActor.value = null;
});

function context(requestId: string) {
  return { params: Promise.resolve({ requestId }) } as never;
}

function request(method: string, options: { key?: string } = {}): Request {
  return new Request("http://localhost/api/seat-requests", {
    method,
    headers: options.key ? { Authorization: `Bearer ${options.key}` } : {},
  });
}

function as(user: UserActor | GuestActor | null) {
  cookieActor.value = user;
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

/**
 * Ada shares a flat with Blaise, picks him for the ski trip, and writes an
 * expense naming his new seat before he has answered. €42.17 is an amount
 * nothing else in the fixture could print by accident.
 */
async function world() {
  const ada = await createTestUser({ name: "Ada" });
  const blaise = await createTestUser({ name: "Blaise" });
  const flat = await createTestGroup(ada, { name: "Flat" });
  await join(blaise, flat.groupId);
  const ski = await createTestGroup(ada, { name: "Ski trip" });

  const [person] = await listKnownPeople(ada.userId, {
    forGroupId: ski.groupId,
  });
  const requested = await addKnownPerson(ski.access, person!.handle);
  if (!requested.invitationId) throw new Error("no request was made");

  await createExpense(
    ski.access,
    expenseInputSchema.parse({
      description: "Lift passes",
      amount: "4217",
      currency: "EUR",
      expenseDate: isoToday(),
      payers: [{ participantId: ski.ownerParticipantId, amount: "4217" }],
      splitMethod: "equal",
      splitEntries: [
        { participantId: ski.ownerParticipantId },
        { participantId: requested.participantId },
      ],
    }),
  );

  return {
    ada,
    blaise,
    flat,
    ski,
    seatId: requested.participantId,
    requestId: requested.invitationId,
  };
}

async function seatHolder(participantId: string): Promise<string | null> {
  const [row] = await getDb()
    .select({ userId: participants.userId })
    .from(participants)
    .where(eq(participants.id, participantId))
    .limit(1);
  return row!.userId;
}

async function inbox(userId: string) {
  return getDb()
    .select({ type: notifications.type, entityId: notifications.entityId })
    .from(notifications)
    .where(eq(notifications.userId, userId));
}

/** What a request answer must say when it is not this reader's to give. */
const GONE = {
  error: "That request is no longer waiting for an answer.",
  code: "requestGone",
};

describe("GET /api/seat-requests", () => {
  it("lists the request for the account it names", async () => {
    const { blaise, requestId } = await world();
    as(blaise);

    const response = await listRoute.GET();

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    const body = await response.json();
    expect(body.requests).toHaveLength(1);
    expect(body.requests[0]).toMatchObject({
      id: requestId,
      groupName: "Ski trip",
      seatName: "Blaise",
      inviterName: "Ada",
    });
    expect(typeof body.requests[0].inviterHue).toBe("number");
    expect(Number.isNaN(Date.parse(body.requests[0].createdAt))).toBe(false);
  });

  it("shows no money before Accept", async () => {
    const { blaise } = await world();
    as(blaise);

    const body = await (await listRoute.GET()).json();

    // The exact shape, so a field added later is a decision and not a leak.
    expect(Object.keys(body)).toEqual(["requests"]);
    expect(Object.keys(body.requests[0]).sort()).toEqual([
      "createdAt",
      "groupName",
      "id",
      "inviterHue",
      "inviterName",
      "seatName",
    ]);
    expect(body.requests).toHaveLength(1);
    // The id and the time are held to their own shapes and left out of the
    // search below: a request made at 11:54:42.170 says "42.17" on the wire,
    // and a random id can hold "4217", with no money in either.
    const { id, createdAt, ...said } = body.requests[0];
    expect(id).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    expect(new Date(createdAt).toISOString()).toBe(createdAt);
    const wire = JSON.stringify(said);
    // The expense, either half of its split, and its currency.
    for (const figure of ["4217", "2108", "2109", "42.17", "EUR"]) {
      expect(wire).not.toContain(figure);
    }
  });

  it("carries no account id: not the inviter's, not the reader's", async () => {
    const { ada, blaise, ski } = await world();
    as(blaise);

    const wire = JSON.stringify(await (await listRoute.GET()).json());

    expect(wire).not.toContain(ada.userId);
    expect(wire).not.toContain(blaise.userId);
    // Nor the group's id: being asked into a group is not being in it.
    expect(wire).not.toContain(ski.groupId);
  });

  it("shows nobody else's request", async () => {
    const { ada } = await world();
    const stranger = await createTestUser({ name: "Mallory" });

    for (const reader of [ada, stranger]) {
      as(reader);
      const body = await (await listRoute.GET()).json();
      expect(body).toEqual({ requests: [] });
    }
  });

  it("is refused to a guest and to nobody at all", async () => {
    await world();
    const guest: GuestActor = {
      kind: "guest",
      sessionId: "00000000-0000-4000-8000-000000000000",
      groupId: "00000000-0000-4000-8000-000000000001",
      participantId: "00000000-0000-4000-8000-000000000002",
      displayName: "Blaise",
    };

    for (const actor of [null, guest]) {
      as(actor);
      const response = await listRoute.GET();
      expect(response.status).toBe(401);
    }
  });
});

describe("an API key", () => {
  it("cannot answer a request, even the named account's own key", async () => {
    const { blaise, seatId, requestId } = await world();
    const { token } = await createApiToken(blaise.userId, {
      name: "Shortcut",
      scope: "write",
    });

    for (const call of [
      () =>
        acceptRoute.POST(request("POST", { key: token }), context(requestId)),
      () =>
        declineRoute.POST(request("POST", { key: token }), context(requestId)),
    ]) {
      // No cookie, and the header is not looked at: nobody is signed in.
      expect((await call()).status).toBe(401);
    }
    expect(await seatHolder(seatId)).toBeNull();
    as(blaise);
    const body = await (await listRoute.GET()).json();
    expect(body.requests).toHaveLength(1);
  });
});

describe("POST /api/seat-requests/:id/accept", () => {
  it("gives the seat to the account the request names", async () => {
    const { blaise, ski, seatId, requestId } = await world();
    as(blaise);

    const response = await acceptRoute.POST(
      request("POST"),
      context(requestId),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      groupId: ski.groupId,
      groupName: "Ski trip",
      entryCount: 1,
    });
    expect(await seatHolder(seatId)).toBe(blaise.userId);
    const [member] = await getDb()
      .select({ participantId: groupMembers.participantId })
      .from(groupMembers)
      .where(
        and(
          eq(groupMembers.groupId, ski.groupId),
          eq(groupMembers.userId, blaise.userId),
        ),
      );
    expect(member?.participantId).toBe(seatId);

    // Answered: no card, and no "added you" row left for the badge.
    const after = await (await listRoute.GET()).json();
    expect(after).toEqual({ requests: [] });
    expect(
      (await inbox(blaise.userId)).filter(
        (row) => row.type === "invitation.received",
      ),
    ).toEqual([]);
  });

  it("is refused to another account, which is told only that it is gone", async () => {
    const { ada, seatId, requestId } = await world();
    const stranger = await createTestUser({ name: "Mallory" });

    // The inviter included: sending a request is not a way to answer it.
    for (const reader of [stranger, ada]) {
      as(reader);
      const response = await acceptRoute.POST(
        request("POST"),
        context(requestId),
      );
      expect(response.status).toBe(410);
      expect(await response.json()).toEqual(GONE);
    }

    expect(await seatHolder(seatId)).toBeNull();
  });

  it("answers a request that never existed exactly as one for somebody else", async () => {
    const { blaise } = await world();
    as(blaise);

    const response = await acceptRoute.POST(
      request("POST"),
      context("6b1f2d4e-9a3c-4e5f-8b7a-0c1d2e3f4a5b"),
    );

    expect(response.status).toBe(410);
    expect(await response.json()).toEqual(GONE);
  });

  it("answers a path that is not an id with the plain 404", async () => {
    const { blaise } = await world();
    as(blaise);

    const response = await acceptRoute.POST(request("POST"), context("nope"));

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Not found." });
  });

  it("is refused once the request has been withdrawn", async () => {
    const { blaise, seatId, requestId } = await world();
    await getDb()
      .update(guestInvitations)
      .set({ revokedAt: new Date() })
      .where(eq(guestInvitations.id, requestId));
    as(blaise);

    const response = await acceptRoute.POST(
      request("POST"),
      context(requestId),
    );

    expect(response.status).toBe(410);
    expect(await response.json()).toEqual(GONE);
    expect(await seatHolder(seatId)).toBeNull();
  });

  it("carries no other person's account id", async () => {
    const { ada, blaise, requestId } = await world();
    as(blaise);

    const wire = JSON.stringify(
      await (
        await acceptRoute.POST(request("POST"), context(requestId))
      ).json(),
    );

    expect(wire).not.toContain(ada.userId);
  });
});

describe("POST /api/seat-requests/:id/decline (Not me)", () => {
  it("leaves the seat a plain name and tells whoever asked", async () => {
    const { ada, blaise, seatId, requestId } = await world();
    as(blaise);

    const response = await declineRoute.POST(
      request("POST"),
      context(requestId),
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({ groupName: "Ski trip", inviterName: "Ada" });
    expect(JSON.stringify(body)).not.toContain(ada.userId);
    expect(await seatHolder(seatId)).toBeNull();
    expect(await inbox(ada.userId)).toContainEqual({
      type: "invitation.declined",
      entityId: requestId,
    });

    const after = await (await listRoute.GET()).json();
    expect(after).toEqual({ requests: [] });
  });

  it("is refused to another account, and the request stays live", async () => {
    const { ada, blaise, requestId } = await world();
    const stranger = await createTestUser({ name: "Mallory" });

    for (const reader of [stranger, ada]) {
      as(reader);
      const response = await declineRoute.POST(
        request("POST"),
        context(requestId),
      );
      expect(response.status).toBe(410);
      expect(await response.json()).toEqual(GONE);
    }

    // Nobody else's Not me withdrew it, and nobody was told it had been.
    expect(
      (await inbox(ada.userId)).filter(
        (row) => row.type === "invitation.declined",
      ),
    ).toEqual([]);
    as(blaise);
    const body = await (await listRoute.GET()).json();
    expect(body.requests.map((r: { id: string }) => r.id)).toEqual([requestId]);
  });
});

describe("DELETE /api/seat-requests/:id/decline (undo Not me)", () => {
  it("puts the request back and takes the inviter's notice away", async () => {
    const { ada, blaise, requestId } = await world();
    as(blaise);
    await declineRoute.POST(request("POST"), context(requestId));

    const response = await declineRoute.DELETE(
      request("DELETE"),
      context(requestId),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    const body = await (await listRoute.GET()).json();
    expect(body.requests.map((r: { id: string }) => r.id)).toEqual([requestId]);
    expect(
      (await inbox(ada.userId)).filter(
        (row) => row.type === "invitation.declined",
      ),
    ).toEqual([]);
  });

  it("is refused to another account", async () => {
    const { blaise, requestId } = await world();
    as(blaise);
    await declineRoute.POST(request("POST"), context(requestId));
    const stranger = await createTestUser({ name: "Mallory" });
    as(stranger);

    const response = await declineRoute.DELETE(
      request("DELETE"),
      context(requestId),
    );

    expect(response.status).toBe(410);
    expect(await response.json()).toEqual(GONE);
    as(blaise);
    const body = await (await listRoute.GET()).json();
    expect(body).toEqual({ requests: [] });
  });

  it("is refused for a request that was never declined", async () => {
    const { blaise, requestId } = await world();
    as(blaise);

    const response = await declineRoute.DELETE(
      request("DELETE"),
      context(requestId),
    );

    expect(response.status).toBe(410);
    expect(await response.json()).toEqual(GONE);
  });
});
