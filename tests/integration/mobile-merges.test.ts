import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { expenseInputSchema } from "@/modules/expenses/schemas";
import { createExpense } from "@/modules/expenses/service";
import { listParticipants } from "@/modules/groups/service";
import {
  addTestParticipant,
  createTestGroup,
  createTestUser,
  isoToday,
} from "../helpers/factories";
import {
  guestAt,
  joinGroup,
  keyFor,
  mobileCaller,
  type Asker,
} from "../helpers/mobile";

/**
 * Merging two places over the mobile API. What a merge moves, and that nobody
 * else's balance does, is `merge-two-places.test.ts`'s; here is what the
 * routes answer and who may ask.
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
  getLocale: async () => "en",
  getTranslations: async (namespace: string) =>
    (await import("../helpers/mobile")).englishTranslations(namespace),
}));

const merge = await import("@/app/api/groups/[groupId]/merge/route");
const answerRoute =
  await import("@/app/api/groups/[groupId]/merges/[mergeId]/route");
const merges = await import("@/app/api/merges/route");
const activity = await import("@/app/api/groups/[groupId]/activity/route");

const call = mobileCaller(asker);

/** Ada owns Flat, where Ben has his own place and a guest one, Benji. */
async function flat() {
  const ada = await createTestUser({ name: "Ada" });
  const ben = await createTestUser({ name: "Ben" });
  const group = await createTestGroup(ada, { name: "Flat" });
  const benId = (await joinGroup(group.groupId, ben)).participantId!;
  const benjiId = await addTestParticipant(group.groupId, "Benji");
  await createExpense(
    group.access,
    expenseInputSchema.parse({
      description: "Rent",
      amount: "6000",
      currency: "EUR",
      expenseDate: isoToday(),
      payers: [{ participantId: group.ownerParticipantId, amount: "6000" }],
      splitMethod: "equal",
      splitEntries: [group.ownerParticipantId, benjiId].map(
        (participantId) => ({ participantId }),
      ),
    }),
  );
  const { groupId } = group;
  return {
    ada,
    ben,
    group,
    groupId,
    benId,
    benjiId,
    start: () =>
      call(merge.POST, "POST", ada, {
        params: { groupId },
        body: { placeId: benjiId, otherId: benId },
      }),
    answer: (as: Asker, mergeId: string, answer: string, name?: string) =>
      call(answerRoute.POST, "POST", as, {
        params: { groupId, mergeId },
        body: { answer, name },
      }),
    names: async () =>
      (await listParticipants(groupId)).map((row) => row.displayName).sort(),
  };
}

let f: Awaited<ReturnType<typeof flat>>;
beforeEach(async () => {
  f = await flat();
});

/** Ben and Benji, as both the preview and the card draw it. */
const preview = () => ({
  groupName: "Flat",
  kept: { id: f.benId, name: "Ben" },
  merged: { id: f.benjiId, name: "Benji" },
  keptPositions: [{ currency: "EUR", before: "0", after: "-3000" }],
  mergedPositions: [{ currency: "EUR", before: "-3000", after: "0" }],
  others: [
    {
      id: f.group.ownerParticipantId,
      name: "Ada",
      positions: [{ currency: "EUR", amount: "3000" }],
    },
  ],
  sharedExpenses: [],
  counts: { expenses: 1, repayments: 0, recurring: 0 },
  conflicts: { expenses: [], recurring: [], repayments: [] },
  ownerAsked: expect.any(Boolean),
  ownerName: expect.toSatisfy(
    (name: unknown) => name === null || typeof name === "string",
  ),
  readerIsAccount: expect.any(Boolean),
});

describe("merging two places over the mobile API", () => {
  it("shows what would move, asks, and merges when it is agreed to", async () => {
    expect(
      await call(merge.GET, "GET", f.ada, {
        params: { groupId: f.groupId },
        query: `?place=${f.benjiId}&with=${f.benId}`,
      }),
    ).toEqual({ status: 200, body: { preview: preview() } });

    const started = await f.start();
    expect(started).toEqual({
      status: 200,
      body: { status: "awaiting_account", mergeId: expect.any(String) },
    });
    const { mergeId } = started.body;

    expect((await call(merges.GET, "GET", f.ada)).body).toEqual({ merges: [] });
    const card = await call(merges.GET, "GET", f.ben);
    expect(card).toEqual({
      status: 200,
      body: {
        merges: [
          {
            mergeId,
            groupId: f.groupId,
            groupName: "Flat",
            keptId: f.benId,
            keptName: "Ben",
            mergedId: f.benjiId,
            mergedName: "Benji",
            askerName: "Ada",
            askedAs: "account",
            createdAt: expect.stringMatching(/Z$/),
            you: f.benId,
            preview: preview(),
            refusal: null,
          },
        ],
      },
    });
    expect(JSON.stringify(card.body)).not.toContain(f.ada.userId);

    expect(await f.answer(f.ben, mergeId, "accept", "Benji")).toEqual({
      status: 200,
      body: { status: "done", mergeId },
    });
    expect(await f.names()).toEqual(["Ada", "Benji"]);

    // The line says until when, to the two who agreed and to no key.
    const undo = async (as: Asker, key?: string) => {
      const { body } = await call(activity.GET, "GET", as, {
        params: { groupId: f.groupId },
        key,
      });
      return body.activity.map(
        (row: { action: string; entityId: string; undoableUntil: unknown }) =>
          row.action === "participant.merged"
            ? [row.entityId, row.undoableUntil]
            : row.undoableUntil,
      );
    };
    const offered = [mergeId, expect.stringMatching(/Z$/)];
    expect(await undo(f.ben)).toContainEqual(offered);
    expect((await undo(f.ben)).filter(Array.isArray)).toHaveLength(1);
    expect(await undo(f.ada)).toContainEqual(offered);
    expect(await undo(f.ada, await keyFor(f.ada))).toContainEqual([
      mergeId,
      null,
    ]);

    expect(await f.answer(f.ben, mergeId, "undo")).toEqual({
      status: 200,
      body: { ok: true },
    });
    expect(await f.names()).toEqual(["Ada", "Ben", "Benji"]);
  });

  it("keeps both, and asks again when that is taken back", async () => {
    const { mergeId } = (await f.start()).body;
    const waiting = async () =>
      (await call(merges.GET, "GET", f.ben)).body.merges.length;
    expect(await f.answer(f.ben, mergeId, "decline")).toEqual({
      status: 200,
      body: { ok: true },
    });
    expect(await waiting()).toBe(0);
    expect((await f.answer(f.ben, mergeId, "undoDecline")).status).toBe(200);
    expect(await waiting()).toBe(1);
  });

  it("answers a merge that will not go with 409 and the web's sentence", async () => {
    const gone = {
      status: 409,
      body: {
        code: "mergeGone",
        error:
          "That merge is no longer waiting for an answer. Reload the page to see where it stands.",
      },
    };
    expect(await f.answer(f.ben, randomUUID(), "accept")).toEqual(gone);
    const { mergeId } = (await f.start()).body;
    // The owner who asked cannot answer for the account.
    expect(await f.answer(f.ada, mergeId, "accept")).toEqual(gone);
    expect(await f.answer(f.ada, mergeId, "confirm")).toEqual(gone);
    expect(await f.answer(await createTestUser(), mergeId, "accept")).toEqual(
      gone,
    );
    expect(await f.names()).toEqual(["Ada", "Ben", "Benji"]);

    expect(
      await call(merge.GET, "GET", f.ada, {
        params: { groupId: f.groupId },
        query: `?place=${f.benId}&with=${f.benId}`,
      }),
    ).toMatchObject({ status: 409, body: { code: "mergeSamePlace" } });
  });

  it("refuses a member, a guest, a key, an outsider and a malformed id", async () => {
    const params = { groupId: f.groupId };
    const query = `?place=${f.benjiId}&with=${f.benId}`;
    const body = { placeId: f.benjiId, otherId: f.benId };
    const guest = await guestAt(f.group.access, f.benjiId);
    const key = await keyFor(f.ada);
    const outsider = await createTestUser();
    for (const ask of [
      (as: Asker, extra = {}) =>
        call(merge.GET, "GET", as, { params, query, ...extra }),
      (as: Asker, extra = {}) =>
        call(merge.POST, "POST", as, { params, body, ...extra }),
    ]) {
      const denied = { status: 403, body: { code: "noPermission" } };
      expect(await ask(f.ben)).toMatchObject(denied);
      expect(await ask(guest)).toMatchObject(denied);
      expect((await ask(f.ada, { key })).status).toBe(403);
      expect((await ask(outsider)).status).toBe(404);
      expect((await ask(f.ada, { params: { groupId: "nope" } })).status).toBe(
        404,
      );
    }
    expect(
      (await call(merge.GET, "GET", f.ada, { params, query: "?place=nope" }))
        .status,
    ).toBe(404);
    expect(
      (
        await call(merge.POST, "POST", f.ada, {
          params,
          body: { placeId: "nope", otherId: f.benId },
        })
      ).status,
    ).toBe(422);

    const { mergeId } = (await f.start()).body;
    expect((await f.answer(guest, mergeId, "accept")).status).toBe(401);
    expect((await f.answer(f.ben, "nope", "accept")).status).toBe(404);
    expect((await f.answer(f.ben, mergeId, "maybe")).status).toBe(422);
    expect(
      (
        await call(answerRoute.POST, "POST", f.ben, {
          params: { ...params, mergeId },
          body: { answer: "accept" },
          key: await keyFor(f.ben),
        })
      ).status,
    ).toBe(403);
    expect((await call(merges.GET, "GET", f.ada, { key })).status).toBe(403);
    expect((await call(merges.GET, "GET", guest)).status).toBe(401);
  });
});
