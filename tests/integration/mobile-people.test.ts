import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import { guestInvitations, participants } from "@/lib/db/schema";
import { authorizeGroup } from "@/lib/security/authorization";
import { setGroupArchived } from "@/modules/groups/service";
import { replaceSeatPayoutMethods } from "@/modules/payouts/seat";
import {
  addTestParticipant,
  createTestGroup,
  createTestUser,
} from "../helpers/factories";
import {
  guestAt,
  joinGroup,
  keyFor,
  mobileCaller,
  type Asker,
} from "../helpers/mobile";

/**
 * Picking somebody the reader already knows, over the mobile API. Who may be
 * offered and what picking does is `known-people.integration.test.ts`'s; here
 * is what the routes answer and who is let in.
 */

const asker = vi.hoisted(() => ({ value: null as Asker }));

vi.mock("@/lib/security/actor", () => ({
  getCurrentUser: async () =>
    asker.value?.kind === "user" ? asker.value : null,
  getCurrentActor: async () => asker.value,
  getClientIp: async () => "127.0.0.1",
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next-intl/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next-intl/server")>()),
  getTranslations: async (namespace: string) =>
    (await import("../helpers/mobile")).englishTranslations(namespace),
}));

const known = await import("@/app/api/known-people/route");
const knownHere = await import("@/app/api/groups/[groupId]/known-people/route");
const linkRequest =
  await import("@/app/api/groups/[groupId]/participants/[participantId]/link-request/route");
const people = await import("@/app/api/groups/[groupId]/participants/route");
const group = await import("@/app/api/groups/[groupId]/route");
const groups = await import("@/app/api/groups/route");

const call = mobileCaller(asker);

/** Ada knows Grace and a guest from Lisbon, and has just made Porto. */
async function twoGroups() {
  const ada = await createTestUser({ name: "Ada" });
  const grace = await createTestUser({ name: "Grace" });
  const lisbon = await createTestGroup(ada, { name: "Lisbon" });
  await joinGroup(lisbon.groupId, grace);
  await addTestParticipant(lisbon.groupId, "Finn");
  const porto = await createTestGroup(ada, { name: "Porto" });
  const here = { params: { groupId: porto.groupId } };
  const pick = async (name: string) => {
    const { body } = await call(known.GET, "GET", ada);
    return body.people.find((person: { name: string }) => person.name === name)
      .handle as string;
  };
  return { ada, grace, lisbon, porto, here, pick };
}

let f: Awaited<ReturnType<typeof twoGroups>>;
beforeEach(async () => {
  f = await twoGroups();
});

describe("who there is to pick", () => {
  it("lists them by handle, for a group made or not", async () => {
    const expected = {
      status: 200,
      body: {
        people: [
          {
            handle: expect.any(String),
            name: "Finn",
            hue: expect.any(Number),
            guest: true,
            groups: ["Lisbon"],
          },
          {
            handle: expect.any(String),
            name: "Grace",
            hue: expect.any(Number),
            guest: false,
            groups: ["Lisbon"],
          },
        ],
      },
    };
    const before = await call(known.GET, "GET", f.ada);
    expect(before).toEqual(expected);
    expect(JSON.stringify(before.body)).not.toContain(f.grace.userId);
    expect(await call(knownHere.GET, "GET", f.ada, f.here)).toEqual(expected);
  });

  it("has nobody for a guest of the group, who may add nobody", async () => {
    const seat = await addTestParticipant(f.porto.groupId, "Bo");
    const guest = await guestAt(f.porto.access, seat);
    expect(await call(knownHere.GET, "GET", guest, f.here)).toEqual({
      status: 200,
      body: { people: [] },
    });
    expect((await call(known.GET, "GET", guest)).status).toBe(401);
  });
});

describe("picking somebody", () => {
  it("asks an account, and only names a guest", async () => {
    const asked = await call(knownHere.POST, "POST", f.ada, {
      ...f.here,
      body: { handle: await f.pick("Grace") },
    });
    expect(asked).toEqual({
      status: 201,
      body: {
        participantId: expect.any(String),
        displayName: "Grace",
        asked: true,
      },
    });
    const named = await call(knownHere.POST, "POST", f.ada, {
      ...f.here,
      body: { handle: await f.pick("Finn") },
    });
    expect(named.body).toMatchObject({ displayName: "Finn", asked: false });

    const { body } = await call(people.GET, "GET", f.ada, f.here);
    const marks = Object.fromEntries(
      body.participants.map(
        (row: { displayName: string; awaitingAnswer: boolean }) => [
          row.displayName,
          row.awaitingAnswer,
        ],
      ),
    );
    expect(marks).toEqual({ Ada: false, Grace: true, Finn: false });
  });

  it("says why it will not, with a code", async () => {
    const handle = await f.pick("Grace");
    const again = { ...f.here, body: { handle } };
    await call(knownHere.POST, "POST", f.ada, again);
    expect(await call(knownHere.POST, "POST", f.ada, again)).toMatchObject({
      status: 409,
      body: { code: "personAlreadyInGroup" },
    });
    for (const unknown of [randomUUID(), "nope"]) {
      expect(
        await call(knownHere.POST, "POST", f.ada, {
          ...f.here,
          body: { handle: unknown },
        }),
      ).toMatchObject({ status: 422, body: { code: "personNotKnown" } });
    }
    expect(
      (await call(knownHere.POST, "POST", f.ada, { ...f.here, body: {} }))
        .status,
    ).toBe(422);
    expect(
      (await call(knownHere.POST, "POST", f.ada, { ...f.here, raw: "{" }))
        .status,
    ).toBe(400);
  });

  it("takes them along when the group is made", async () => {
    const handle = await f.pick("Grace");
    const made = await call(groups.POST, "POST", f.ada, {
      body: {
        name: "Faro",
        currencyMode: "separate",
        timezone: "UTC",
        // Twice is once, as on the web.
        knownPeople: [handle, handle],
      },
    });
    expect(made.status).toBe(201);
    const seats = await getDb()
      .select({ name: participants.displayName, userId: participants.userId })
      .from(participants)
      .where(eq(participants.groupId, made.body.groupId));
    expect(seats).toEqual(
      expect.arrayContaining([
        { name: "Ada", userId: f.ada.userId },
        { name: "Grace", userId: null },
      ]),
    );
    expect(seats).toHaveLength(2);
  });
});

describe("asking an account to take a guest's place", () => {
  it("asks, and takes it back", async () => {
    const seat = await addTestParticipant(f.porto.groupId, "G.");
    const params = { ...f.here.params, participantId: seat };
    const body = { handle: await f.pick("Grace") };

    expect(await call(linkRequest.PUT, "PUT", f.ada, { params, body })).toEqual(
      { status: 200, body: { askedName: "Grace" } },
    );
    expect(
      await call(linkRequest.PUT, "PUT", f.ada, { params, body }),
    ).toMatchObject({ status: 409 });

    const waiting = () =>
      getDb()
        .select({ revokedAt: guestInvitations.revokedAt })
        .from(guestInvitations)
        .where(eq(guestInvitations.participantId, seat));
    expect(await waiting()).toEqual([{ revokedAt: null }]);
    expect(await call(linkRequest.DELETE, "DELETE", f.ada, { params })).toEqual(
      { status: 200, body: { ok: true } },
    );
    expect(await waiting()).toEqual([{ revokedAt: expect.any(Date) }]);
  });
});

describe("the marks on a person", () => {
  it("tells whoever can end a guest's access that their details are saved", async () => {
    const seat = await addTestParticipant(f.porto.groupId, "Bo");
    const guest = await guestAt(f.porto.access, seat);
    await replaceSeatPayoutMethods(
      await authorizeGroup(guest, f.porto.groupId),
      [{ method: "cash", detail: "" }],
    );
    await joinGroup(f.porto.groupId, f.grace);

    const row = async (
      route: typeof people.GET | typeof group.GET,
      as: Asker,
      key?: string,
    ) => {
      const { body } = await call(route, "GET", as, { ...f.here, key });
      return body.participants.find((one: { id: string }) => one.id === seat);
    };
    expect(await row(people.GET, f.ada)).toMatchObject({ savedPayouts: true });
    expect(await row(group.GET, f.ada)).toMatchObject({
      savedPayouts: true,
      awaitingAnswer: false,
    });
    // A member can end nobody's access, and a key is told nobody's details.
    expect(await row(people.GET, f.grace)).toMatchObject({
      savedPayouts: false,
    });
    expect(await row(group.GET, f.ada, await keyFor(f.ada))).toMatchObject({
      savedPayouts: false,
    });
    const asGuest = await row(people.GET, guest);
    expect(asGuest).not.toHaveProperty("savedPayouts");
    expect(asGuest).not.toHaveProperty("awaitingAnswer");
  });
});

describe("who is refused", () => {
  const body = { handle: randomUUID() };
  const everything = () => {
    const participantId = f.porto.ownerParticipantId;
    return [
      [knownHere.GET, "GET", undefined, {}],
      [knownHere.POST, "POST", body, {}],
      [linkRequest.PUT, "PUT", body, { participantId }],
      [linkRequest.DELETE, "DELETE", undefined, { participantId }],
    ] as const;
  };

  it("lets no API key, no outsider and no malformed id in", async () => {
    const key = await keyFor(f.ada);
    const outsider = await createTestUser();
    for (const [handler, method, sent, more] of everything()) {
      const params = { ...f.here.params, ...more };
      const ask = (as: Asker, extra = {}) =>
        call(handler, method, as, { params, body: sent, ...extra });
      expect((await ask(f.ada, { key })).status).toBe(403);
      expect((await ask(outsider)).status).toBe(404);
      expect(
        (await ask(f.ada, { params: { ...params, groupId: "nope" } })).status,
      ).toBe(404);
    }
    expect((await call(known.GET, "GET", f.ada, { key })).status).toBe(403);
    expect((await call(known.GET, "GET", null)).status).toBe(401);
    // The one part of making a group that a key may not do.
    expect(
      (
        await call(groups.POST, "POST", f.ada, {
          key,
          body: {
            name: "Faro",
            currencyMode: "separate",
            timezone: "UTC",
            knownPeople: [await f.pick("Grace")],
          },
        })
      ).status,
    ).toBe(403);
  });

  it("refuses a guest, and an account to a member", async () => {
    const seat = await addTestParticipant(f.porto.groupId, "Bo");
    const guest = await guestAt(f.porto.access, seat);
    for (const [handler, method, sent, more] of everything().slice(1)) {
      expect(
        await call(handler, method, guest, {
          params: { ...f.here.params, ...more },
          body: sent,
        }),
      ).toMatchObject({ status: 403, body: { code: "noPermission" } });
    }
  });

  it("changes nothing in an archived group", async () => {
    const handle = await f.pick("Finn");
    await setGroupArchived(f.porto.access, true);
    expect(
      await call(knownHere.POST, "POST", f.ada, {
        ...f.here,
        body: { handle },
      }),
    ).toMatchObject({ status: 409, body: { code: "groupArchived" } });
  });
});
