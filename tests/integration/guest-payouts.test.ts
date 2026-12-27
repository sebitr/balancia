import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import {
  activityEvents,
  participants,
  payoutAddresses,
  payoutMethods,
} from "@/lib/db/schema";
import {
  AuthorizationError,
  authorizeGroup,
  type GuestActor,
  type UserActor,
} from "@/lib/security/authorization";
import {
  redeemInvitation,
  resolveGuestSession,
} from "@/lib/security/guest-session";
import { createExpense } from "@/modules/expenses/service";
import { addKnownPerson } from "@/modules/groups/known-people";
import { startMergeFromDevice } from "@/modules/groups/merge";
import {
  createInvitation,
  removeParticipant,
  revokeInvitation,
} from "@/modules/groups/service";
import { claimGuestSession } from "@/modules/guests/service";
import { claimMember } from "@/modules/join/service";
import {
  replaceSeatPayoutMethods,
  saveSeatPayoutAddress,
  seatsWithPayouts,
} from "@/modules/payouts/seat";
import {
  getPayoutAddress,
  listPayoutMethods,
  PayoutValidationError,
  replacePayoutMethods,
} from "@/modules/payouts/service";
import { listRemindRecipients } from "@/modules/reminders/service";
import {
  addTestParticipant,
  createTestGroup,
  createTestUser,
  isoToday,
  type TestGroup,
} from "../helpers/factories";

/**
 * How a guest is paid back: written through their own link, read by whoever
 * owes them, and gone when the place stops being theirs.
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
vi.mock("next/cache", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  revalidatePath: () => undefined,
}));
vi.mock("next-intl/server", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getTranslations: async () =>
    Object.assign((key: string) => key, { has: () => true }),
}));

const settleUpRoute =
  await import("@/app/api/groups/[groupId]/settle-up/route");
const { setSeatPayoutAddressAction, setSeatPayoutMethodsAction } =
  await import("@/modules/payouts/actions");

const GRACE_IBAN = "CH9300762011623852957";
const OTHER_IBAN = "DE89370400440532013000";
const ADDRESS = {
  street: "Bahnhofstrasse",
  buildingNumber: "12",
  postalCode: "3920",
  town: "Zermatt",
  country: "CH",
};

beforeEach(() => {
  cookieActor.value = null;
});

async function openLink(token: string) {
  const redeemed = await redeemInvitation(token);
  const session = await resolveGuestSession(redeemed.token);
  if (!session) throw new Error("Expected a live guest session");
  const actor: GuestActor = {
    kind: "guest",
    groupId: session.groupId,
    participantId: session.participantId,
    displayName: session.displayName,
    sessionId: session.sessionId,
  };
  return { actor, token: redeemed.token };
}

async function addGuest(group: TestGroup, name: string) {
  const participantId = await addTestParticipant(group.groupId, name);
  const invitation = await createInvitation(group.access, { participantId });
  return { participantId, ...(await openLink(invitation.token)) };
}

/** Ada owns a group; Grace and Hugo are on guest links; Ada owes Grace €50. */
async function scene({ debt = true } = {}) {
  const ada = await createTestUser({ name: "Ada" });
  const group = await createTestGroup(ada, { name: "Lisbon" });
  const grace = await addGuest(group, "Grace");
  const hugo = await addGuest(group, "Hugo");
  if (debt) {
    await createExpense(group.access, {
      description: "Dinner",
      notes: "",
      category: "",
      amount: "5000",
      currency: "EUR",
      exchangeRate: "",
      expenseDate: isoToday(),
      payers: [{ participantId: grace.participantId, amount: "5000" }],
      splitMethod: "equal",
      splitEntries: [{ participantId: group.ownerParticipantId }],
    });
  }
  return { ada, group, grace, hugo };
}

const accessOf = (actor: UserActor | GuestActor, groupId: string) =>
  authorizeGroup(actor, groupId);

async function writeGrace(world: Awaited<ReturnType<typeof scene>>) {
  const access = await accessOf(world.grace.actor, world.group.groupId);
  await replaceSeatPayoutMethods(access, [
    { method: "bank", detail: GRACE_IBAN },
    { method: "twint", detail: "+41 79 123 45 67" },
  ]);
  await saveSeatPayoutAddress(access, ADDRESS);
}

const kept = async (participantId: string) => ({
  methods: await listPayoutMethods({ participantId }),
  address: await getPayoutAddress({ participantId }),
});
const NOTHING = { methods: [], address: null };

async function settleUp(actor: UserActor | GuestActor, groupId: string) {
  cookieActor.value = actor;
  const response = await settleUpRoute.GET(
    new Request(`http://localhost/api/groups/${groupId}/settle-up`),
    { params: Promise.resolve({ groupId }) } as never,
  );
  expect(response.status).toBe(200);
  return response.text();
}

const payoutLines = (groupId: string) =>
  getDb()
    .select()
    .from(activityEvents)
    .where(eq(activityEvents.groupId, groupId))
    .then((rows) =>
      rows.filter((row) => row.action === "participant.payouts_updated"),
    );

describe("reading a guest's details", () => {
  it("shows them, with a payment code, to somebody who owes the guest", async () => {
    const world = await scene();
    await writeGrace(world);
    const { settleUp: body } = JSON.parse(
      await settleUp(world.ada, world.group.groupId),
    ) as {
      settleUp: {
        payoutHints: {
          participantId: string;
          methods: { method: string; detail: string }[];
          qr: { payload: string } | null;
        }[];
      };
    };
    expect(body.payoutHints).toHaveLength(1);
    const [hint] = body.payoutHints;
    expect(hint!.participantId).toBe(world.grace.participantId);
    expect(hint!.methods.map((entry) => entry.detail)).toEqual([
      GRACE_IBAN,
      "+41791234567",
    ]);
    // A Swiss QR-bill only exists with the guest's address in it.
    expect(hint!.qr?.payload).toContain("Zermatt");
  });

  it("shows them to nobody who does not owe the guest", async () => {
    const world = await scene();
    await writeGrace(world);
    const text = await settleUp(world.hugo.actor, world.group.groupId);
    expect(text).not.toContain(GRACE_IBAN);
    expect(text).not.toContain("+41791234567");
  });

  it("puts them in the reminder the guest sends", async () => {
    const world = await scene();
    await writeGrace(world);
    const [ada] = await listRemindRecipients(
      await accessOf(world.grace.actor, world.group.groupId),
    );
    expect(ada!.payWith.map((option) => option.method)).toContain("twint");
  });

  it("answers with the account's once the place has one", async () => {
    const world = await scene();
    const user = await createTestUser({ name: "Grace" });
    await replacePayoutMethods({ userId: user.userId }, [
      { method: "bank", detail: OTHER_IBAN },
    ]);
    // A row left behind on a claimed place, which no path should produce.
    await writeGrace(world);
    await getDb()
      .update(participants)
      .set({ userId: user.userId })
      .where(eq(participants.id, world.grace.participantId));
    const text = await settleUp(world.ada, world.group.groupId);
    expect(text).toContain(OTHER_IBAN);
    expect(text).not.toContain(GRACE_IBAN);
  });
});

describe("writing them", () => {
  it("lets a guest replace and clear their own, and only their own", async () => {
    const world = await scene();
    await writeGrace(world);
    cookieActor.value = world.hugo.actor;
    const saved = await setSeatPayoutMethodsAction({
      groupId: world.group.groupId,
      // Ignored: the place is the session's, never the browser's to name.
      participantId: world.grace.participantId,
      methods: [{ method: "cash", detail: "" }],
    });
    expect(saved.ok).toBe(true);
    expect((await kept(world.hugo.participantId)).methods).toEqual([
      { method: "cash", detail: "" },
    ]);
    expect((await kept(world.grace.participantId)).methods).toHaveLength(2);

    cookieActor.value = world.grace.actor;
    await setSeatPayoutMethodsAction({
      groupId: world.group.groupId,
      methods: [],
    });
    await setSeatPayoutAddressAction({
      groupId: world.group.groupId,
      address: null,
    });
    expect(await kept(world.grace.participantId)).toEqual(NOTHING);
  });

  it("refuses an account, another group and a detail that is wrong", async () => {
    const world = await scene();
    const elsewhere = await createTestGroup(world.ada, { name: "Porto" });
    const methods = [{ method: "bank", detail: GRACE_IBAN }];

    cookieActor.value = world.ada;
    const byAccount = await setSeatPayoutMethodsAction({
      groupId: world.group.groupId,
      methods,
    });
    cookieActor.value = world.grace.actor;
    const inAnother = await setSeatPayoutMethodsAction({
      groupId: elsewhere.groupId,
      methods,
    });
    const wrong = await setSeatPayoutMethodsAction({
      groupId: world.group.groupId,
      methods: [{ method: "bank", detail: "CH00" }],
    });

    expect(byAccount.ok).toBe(false);
    expect(inAnother.ok).toBe(false);
    expect(wrong).toEqual({ ok: false, error: "bank — iban" });
    expect(await getDb().select().from(payoutMethods)).toEqual([]);
    await expect(
      replaceSeatPayoutMethods(
        await accessOf(world.grace.actor, world.group.groupId),
        [{ method: "bank", detail: "CH00" }],
      ),
    ).rejects.toBeInstanceOf(PayoutValidationError);
  });

  it("says in Activity that they changed, never what they say", async () => {
    const world = await scene();
    await writeGrace(world);
    // The same again changes nothing, and is not news.
    await writeGrace(world);
    const lines = await payoutLines(world.group.groupId);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({
      actorType: "guest",
      actorParticipantId: world.grace.participantId,
      metadata: null,
    });
    expect(JSON.stringify(lines)).not.toContain(GRACE_IBAN);
    expect(JSON.stringify(lines)).not.toContain("Zermatt");
  });

  it("refuses a session whose link was revoked after the page read it", async () => {
    const world = await scene();
    const access = await accessOf(world.grace.actor, world.group.groupId);
    await revokeInvitation(world.group.access, world.grace.participantId);
    await expect(
      replaceSeatPayoutMethods(access, [{ method: "cash", detail: "" }]),
    ).rejects.toBeInstanceOf(AuthorizationError);
    expect(await kept(world.grace.participantId)).toEqual(NOTHING);
  });
});

describe("what becomes of them", () => {
  it("clears them when the link is revoked", async () => {
    const world = await scene();
    await writeGrace(world);
    // What the owner is asked about first: who, in this group, and no more.
    expect(await seatsWithPayouts(world.group.groupId)).toEqual(
      new Set([world.grace.participantId]),
    );
    const elsewhere = await createTestGroup(world.ada, { name: "Porto" });
    expect(await seatsWithPayouts(elsewhere.groupId)).toEqual(new Set());

    await revokeInvitation(world.group.access, world.grace.participantId);
    expect(await kept(world.grace.participantId)).toEqual(NOTHING);
    expect(await seatsWithPayouts(world.group.groupId)).toEqual(new Set());
  });

  it("leaves another group's guest alone when an owner names them", async () => {
    const world = await scene();
    await writeGrace(world);
    const elsewhere = await createTestGroup(world.ada, { name: "Porto" });
    await revokeInvitation(elsewhere.access, world.grace.participantId);
    expect((await kept(world.grace.participantId)).methods).toHaveLength(2);
  });

  it("leaves them behind when the guest is picked into another group", async () => {
    const world = await scene();
    await writeGrace(world);
    const elsewhere = await createTestGroup(world.ada, { name: "Porto" });
    const picked = await addKnownPerson(
      elsewhere.access,
      world.grace.participantId,
    );
    expect(await kept(picked.participantId)).toEqual(NOTHING);
    expect((await kept(world.grace.participantId)).methods).toHaveLength(2);
  });

  it("keeps them when the link is replaced with a new one", async () => {
    const world = await scene();
    await writeGrace(world);
    const next = await createInvitation(world.group.access, {
      participantId: world.grace.participantId,
    });
    expect((await kept(world.grace.participantId)).methods).toHaveLength(2);

    // And the new link writes them, where the old session no longer does.
    const { actor } = await openLink(next.token);
    await replaceSeatPayoutMethods(await accessOf(actor, world.group.groupId), [
      { method: "cash", detail: "" },
    ]);
    expect((await kept(world.grace.participantId)).methods).toHaveLength(1);
  });

  it("clears them when the guest is removed", async () => {
    const world = await scene({ debt: false });
    await writeGrace(world);
    await removeParticipant(world.group.access, world.grace.participantId);
    expect(await kept(world.grace.participantId)).toEqual(NOTHING);
  });

  it("moves them to an account that has none, claimed with the guest's session", async () => {
    const world = await scene();
    await writeGrace(world);
    const user = await createTestUser({ name: "Grace" });
    await claimGuestSession(user.userId, world.grace.token);
    expect(await kept(world.grace.participantId)).toEqual(NOTHING);
    expect(await listPayoutMethods({ userId: user.userId })).toEqual([
      { method: "bank", detail: GRACE_IBAN },
      { method: "twint", detail: "+41791234567" },
    ]);
    expect(await getPayoutAddress({ userId: user.userId })).toEqual(ADDRESS);
  });

  it("leaves an account's own details as they were", async () => {
    const world = await scene();
    await writeGrace(world);
    const user = await createTestUser({ name: "Grace" });
    const own = [{ method: "bank", detail: OTHER_IBAN }];
    await replacePayoutMethods({ userId: user.userId }, own);
    await claimGuestSession(user.userId, world.grace.token);
    expect(await listPayoutMethods({ userId: user.userId })).toEqual(own);
    expect(await getPayoutAddress({ userId: user.userId })).toBeNull();
    expect(await kept(world.grace.participantId)).toEqual(NOTHING);
  });

  it("gives nothing to an account that took the place without the guest's session", async () => {
    const world = await scene();
    await writeGrace(world);
    const user = await createTestUser({ name: "Somebody" });
    await claimMember({
      groupId: world.group.groupId,
      participantId: world.grace.participantId,
      userId: user.userId,
    });
    expect(await listPayoutMethods({ userId: user.userId })).toEqual([]);
    expect(await kept(world.grace.participantId)).toEqual(NOTHING);
  });

  it("clears them when the place is merged into an account's", async () => {
    const world = await scene();
    await writeGrace(world);
    const outcome = await startMergeFromDevice(world.ada, [world.grace.token], {
      groupId: world.group.groupId,
    });
    expect(outcome.status).toBe("done");
    expect(await kept(world.grace.participantId)).toEqual(NOTHING);
    expect(await listPayoutMethods({ userId: world.ada.userId })).toEqual([]);
  });
});

describe("the table", () => {
  it("refuses a row that belongs to nobody, or to two", async () => {
    const world = await scene();
    await expect(
      getDb().insert(payoutMethods).values({ method: "cash", position: 0 }),
    ).rejects.toThrow();
    await expect(
      getDb().insert(payoutAddresses).values({
        userId: world.ada.userId,
        participantId: world.grace.participantId,
        postalCode: "3920",
        town: "Zermatt",
        country: "CH",
      }),
    ).rejects.toThrow();
  });
});
