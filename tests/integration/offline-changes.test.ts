import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { activityEvents, expenses, settlements } from "@/lib/db/schema";
import { expenseInputSchema } from "@/modules/expenses/schemas";
import {
  createExpense,
  deleteExpense,
  getExpense,
  updateExpense,
} from "@/modules/expenses/service";
import { removeParticipant } from "@/modules/groups/service";
import {
  createTestGroup,
  createTestUser,
  isoToday,
} from "../helpers/factories";
import { joinGroup, type Asker } from "../helpers/mobile";

/**
 * What the server promises a device that queued a change with no signal.
 *
 * An edit or a repayment typed offline is sent later, perhaps twice, against a
 * group that has moved on. These drive the routes the outbox writes through,
 * with its headers, and read what the database holds afterwards.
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
vi.mock("@/lib/jobs/queue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/jobs/queue")>()),
  publish: async () => "job-id",
}));

const expenseRoute =
  await import("@/app/api/groups/[groupId]/expenses/[expenseId]/route");
const settlementsRoute =
  await import("@/app/api/groups/[groupId]/settlements/route");

async function world(options: { converted?: boolean } = {}) {
  const ada = await createTestUser({ name: "Ada" });
  const ben = await createTestUser({ name: "Ben" });
  const group = await createTestGroup(
    ada,
    options.converted
      ? { currencyMode: "converted", baseCurrency: "CHF" }
      : { name: "Lisbon" },
  );
  const benAccess = await joinGroup(group.groupId, ben);
  const adaId = group.ownerParticipantId;
  const benId = benAccess.participantId!;
  const input = (amount: string, extra: Record<string, unknown> = {}) =>
    expenseInputSchema.parse({
      description: "Dinner",
      amount,
      currency: "CHF",
      expenseDate: isoToday(),
      payers: [{ participantId: adaId, amount }],
      splitMethod: "equal",
      splitEntries: [adaId, benId].map((participantId) => ({ participantId })),
      ...extra,
    });
  const expenseId = await createExpense(group.access, input("4000"));
  const version = (await getExpense(group.groupId, expenseId))!.version;
  return {
    ada,
    ben,
    group,
    benAccess,
    adaId,
    benId,
    input,
    expenseId,
    version,
  };
}

type World = Awaited<ReturnType<typeof world>>;
let f: World;
beforeEach(async () => {
  f = await world();
});

/** The outbox's PATCH: the version it edited, its key, and what it replaced. */
async function patch(
  as: Asker,
  body: unknown,
  sent: {
    version?: string;
    key?: string;
    supersedes?: string[];
    expenseId?: string;
    groupId?: string;
  } = {},
) {
  asker.value = as;
  const groupId = sent.groupId ?? f.group.groupId;
  const expenseId = sent.expenseId ?? f.expenseId;
  const headers: Record<string, string> = {};
  if (sent.version) headers["If-Match"] = `"${sent.version}"`;
  if (sent.key) headers["Idempotency-Key"] = sent.key;
  if (sent.supersedes) {
    headers["Balancia-Supersedes"] = sent.supersedes.join(", ");
  }
  const response = await expenseRoute.PATCH(
    new Request("http://localhost/api/x", {
      method: "PATCH",
      headers,
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ groupId, expenseId }) },
  );
  return {
    status: response.status,
    body: (await response.json()) as {
      ok?: boolean;
      version?: string;
      code?: string;
    },
  };
}

async function amountNow(): Promise<bigint> {
  const [row] = await getDb()
    .select({ amount: expenses.amount })
    .from(expenses)
    .where(eq(expenses.id, f.expenseId));
  return row!.amount;
}

async function edits(): Promise<number> {
  const rows = await getDb()
    .select({ id: activityEvents.id })
    .from(activityEvents)
    .where(
      and(
        eq(activityEvents.entityId, f.expenseId),
        eq(activityEvents.action, "expense.updated"),
      ),
    );
  return rows.length;
}

describe("a queued edit", () => {
  it("applies once however often it is sent", async () => {
    const key = randomUUID();
    const first = await patch(f.ada, f.input("5000"), {
      version: f.version,
      key,
    });
    // The answer was lost, so the device asks again with the same headers.
    const again = await patch(f.ada, f.input("5000"), {
      version: f.version,
      key,
    });

    expect(first.status).toBe(200);
    expect(again.status).toBe(200);
    expect(again.body).toEqual(first.body);
    expect(await amountNow()).toBe(5000n);
    expect(await edits()).toBe(1);
  });

  it("does not come back over what somebody changed after it landed", async () => {
    const key = randomUUID();
    await patch(f.ada, f.input("5000"), { version: f.version, key });
    const between = (await getExpense(f.group.groupId, f.expenseId))!.version;
    await patch(f.ben, f.input("7000"), { version: between });

    const replay = await patch(f.ada, f.input("5000"), {
      version: f.version,
      key,
    });

    expect(replay.status).toBe(200);
    expect(await amountNow()).toBe(7000n);
  });

  it("is refused when somebody else changed the entry first", async () => {
    await patch(f.ben, f.input("7000"), { version: f.version });

    const late = await patch(f.ada, f.input("5000"), {
      version: f.version,
      key: randomUUID(),
    });

    expect(late.status).toBe(409);
    expect(late.body.code).toBe("editConflict");
    expect(await amountNow()).toBe(7000n);
  });

  it("applies the second of two queued edits when the first landed unheard", async () => {
    // Edit, lose the answer, edit again offline: the second is made from the
    // same version as the first and names it as the one it replaces.
    const first = randomUUID();
    await patch(f.ada, f.input("5000"), { version: f.version, key: first });

    const second = await patch(f.ada, f.input("6000"), {
      version: f.version,
      key: randomUUID(),
      supersedes: [first],
    });

    expect(second.status).toBe(200);
    expect(await amountNow()).toBe(6000n);
  });

  it("refuses that second edit when somebody changed the entry in between", async () => {
    const first = randomUUID();
    await patch(f.ada, f.input("5000"), { version: f.version, key: first });
    const between = (await getExpense(f.group.groupId, f.expenseId))!.version;
    await patch(f.ben, f.input("7000"), { version: between });

    const second = await patch(f.ada, f.input("6000"), {
      version: f.version,
      key: randomUUID(),
      supersedes: [first],
    });

    expect(second.status).toBe(409);
    expect(await amountNow()).toBe(7000n);
  });

  it("applies when the edit it replaces never arrived", async () => {
    const result = await patch(f.ada, f.input("6000"), {
      version: f.version,
      key: randomUUID(),
      supersedes: [randomUUID()],
    });

    expect(result.status).toBe(200);
    expect(await amountNow()).toBe(6000n);
  });

  it("does not take another entry's edit as its own", async () => {
    const otherId = await createExpense(f.group.access, f.input("100"));
    const other = (await getExpense(f.group.groupId, otherId))!.version;
    const key = randomUUID();
    await patch(f.ada, f.input("200"), {
      version: other,
      key,
      expenseId: otherId,
    });
    await patch(f.ben, f.input("7000"), { version: f.version });

    const result = await patch(f.ada, f.input("5000"), {
      version: f.version,
      key: randomUUID(),
      supersedes: [key],
    });

    expect(result.status).toBe(409);
    expect(await amountNow()).toBe(7000n);
  });

  it("writes once when two tabs send it at the same moment", async () => {
    const key = randomUUID();
    const both = await Promise.all([
      patch(f.ada, f.input("5000"), { version: f.version, key }),
      patch(f.ada, f.input("5000"), { version: f.version, key }),
    ]);

    expect(both.map((answer) => answer.status)).toEqual([200, 200]);
    expect(await edits()).toBe(1);
  });

  it("says the entry is gone when it was deleted meanwhile", async () => {
    await deleteExpense(f.group.access, f.expenseId);

    const result = await patch(f.ada, f.input("5000"), {
      version: f.version,
      key: randomUUID(),
    });

    expect(result.status).toBe(404);
    expect(result.body.code).toBe("entryGone");
    expect(await amountNow()).toBe(4000n);
  });

  it("leaves a deletion standing when a landed edit is replayed", async () => {
    const key = randomUUID();
    await patch(f.ada, f.input("5000"), { version: f.version, key });
    await deleteExpense(f.group.access, f.expenseId);

    const replay = await patch(f.ada, f.input("5000"), {
      version: f.version,
      key,
    });

    expect(replay.status).toBe(200);
    const live = await getDb()
      .select({ id: expenses.id })
      .from(expenses)
      .where(and(eq(expenses.id, f.expenseId), isNull(expenses.deletedAt)));
    expect(live).toEqual([]);
  });

  it("tells somebody removed from the group nothing about the entry", async () => {
    await removeParticipant(f.group.access, f.benId).catch(async () => {
      // Ben still owes half of the dinner; delete it so he can be removed.
      await deleteExpense(f.group.access, f.expenseId);
      await removeParticipant(f.group.access, f.benId);
    });

    const result = await patch(f.ben, f.input("5000"), {
      version: f.version,
      key: randomUUID(),
    });

    expect(result.status).toBe(404);
    expect(result.body.code).toBeUndefined();
    expect(await amountNow()).toBe(4000n);
  });

  it("keeps the exchange rate the person saw, not today's", async () => {
    f = await world({ converted: true });
    const rate = { currency: "EUR", exchangeRate: "0.93" };
    const result = await patch(f.ada, f.input("5000", rate), {
      version: f.version,
      key: randomUUID(),
    });

    expect(result.status).toBe(200);
    const saved = await getExpense(f.group.groupId, f.expenseId);
    expect(saved!.exchangeRate).toContain("0.93");
    expect(saved!.convertedAmount).toBe(4650n);
  });

  it("without a key behaves as it always has", async () => {
    const version = await updateExpense(
      f.group.access,
      f.expenseId,
      f.input("4100"),
      { expectedVersion: f.version },
    );
    const result = await patch(f.ada, f.input("4200"), { version });
    expect(result.status).toBe(200);
  });
});

/** The outbox's repayment: its key, and the request to be asked about twins. */
async function repay(
  as: Asker,
  sent: {
    key?: string;
    careful?: boolean;
    amount?: string;
    settledOn?: string;
  } = {},
) {
  asker.value = as;
  const headers: Record<string, string> = {};
  if (sent.key) headers["Idempotency-Key"] = sent.key;
  if (sent.careful !== false) headers["Balancia-Refuse-Duplicate"] = "true";
  const response = await settlementsRoute.POST(
    new Request("http://localhost/api/x", {
      method: "POST",
      headers,
      body: JSON.stringify({
        fromParticipantId: f.benId,
        toParticipantId: f.adaId,
        amount: sent.amount ?? "2000",
        currency: "CHF",
        settledOn: sent.settledOn ?? isoToday(),
      }),
    }),
    { params: Promise.resolve({ groupId: f.group.groupId }) },
  );
  return {
    status: response.status,
    body: (await response.json()) as { settlementId?: string; code?: string },
  };
}

async function repayments(): Promise<number> {
  const rows = await getDb()
    .select({ id: settlements.id })
    .from(settlements)
    .where(
      and(
        eq(settlements.groupId, f.group.groupId),
        isNull(settlements.deletedAt),
      ),
    );
  return rows.length;
}

describe("a queued repayment", () => {
  it("is written once however often it is sent", async () => {
    const key = randomUUID();
    const first = await repay(f.ben, { key });
    const again = await repay(f.ben, { key });

    expect(first.status).toBe(201);
    expect(again).toEqual(first);
    expect(await repayments()).toBe(1);
  });

  it("is held back when the other side already recorded it", async () => {
    await repay(f.ada, { careful: false });

    const result = await repay(f.ben, { key: randomUUID() });

    expect(result.status).toBe(409);
    expect(result.body.code).toBe("possibleDuplicate");
    expect(await repayments()).toBe(1);
  });

  it("notices a twin dated a day either side", async () => {
    await repay(f.ada, { careful: false, settledOn: isoToday(-1) });

    const result = await repay(f.ben, { key: randomUUID() });

    expect(result.status).toBe(409);
  });

  it("is written when the person says it is a second payment", async () => {
    await repay(f.ada, { careful: false });
    const key = randomUUID();
    await repay(f.ben, { key });

    const anyway = await repay(f.ben, { key, careful: false });

    expect(anyway.status).toBe(201);
    expect(await repayments()).toBe(2);
  });

  it("does not mistake a different amount or an older week for the same one", async () => {
    await repay(f.ada, { careful: false, amount: "1999" });
    await repay(f.ada, { careful: false, settledOn: isoToday(-7) });

    const result = await repay(f.ben, { key: randomUUID() });

    expect(result.status).toBe(201);
  });

  it("lets only one of two queued twins through when both arrive together", async () => {
    const both = await Promise.all([
      repay(f.ada, { key: randomUUID() }),
      repay(f.ben, { key: randomUUID() }),
    ]);

    expect(both.map((answer) => answer.status).sort()).toEqual([201, 409]);
    expect(await repayments()).toBe(1);
  });

  it("asks nothing of an online repayment", async () => {
    await repay(f.ada, { careful: false });

    const result = await repay(f.ben, { careful: false });

    expect(result.status).toBe(201);
  });
});
