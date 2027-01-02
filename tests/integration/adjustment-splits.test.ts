import { asc, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import {
  activityEvents,
  expenses,
  expenseShares,
  recurringExpenses,
} from "@/lib/db/schema";
import { authorizeGroup, type UserActor } from "@/lib/security/authorization";
import { loadGroupBalances } from "@/modules/balances/service";
import { buildGroupExport } from "@/modules/exports/service";
import { createExpense, getExpense } from "@/modules/expenses/service";
import { setUpRecurringExpense } from "@/modules/recurring/service";
import {
  copyFromVersion,
  previewCopyFromVersion,
} from "@/modules/snapshots/copy";
import {
  listEarlierVersions,
  takeGroupVersion,
} from "@/modules/snapshots/service";
import {
  addTestParticipant,
  createTestGroup,
  createTestUser,
  isoToday,
} from "../helpers/factories";

/**
 * "Equally, but Ana pays 5 more", through the database and the mobile API.
 *
 * The routes are driven with the session a phone signs in with. A request with
 * no `Balancia-Split-Methods` header is the published iPhone app.
 */

const cookieActor = vi.hoisted(() => ({ value: null as UserActor | null }));

vi.mock("@/lib/security/actor", () => ({
  getCurrentUser: async () => cookieActor.value,
  getCurrentActor: async () => cookieActor.value,
  getClientIp: async () => "127.0.0.1",
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next-intl/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next-intl/server")>()),
  getLocale: async () => "en",
  getTranslations: async () =>
    Object.assign((key: string) => key, { has: () => false }),
}));

const listRoute = await import("@/app/api/groups/[groupId]/expenses/route");
const expenseRoute =
  await import("@/app/api/groups/[groupId]/expenses/[expenseId]/route");
const transactionsRoute =
  await import("@/app/api/groups/[groupId]/transactions/route");
const activityRoute = await import("@/app/api/groups/[groupId]/activity/route");
const templateRoute =
  await import("@/app/api/groups/[groupId]/recurring/[templateId]/route");

beforeEach(() => {
  cookieActor.value = null;
});

const KNOWS = { "Balancia-Split-Methods": "adjustment" };

function context(params: Record<string, string>) {
  return { params: Promise.resolve(params) } as never;
}

function request(
  method: string,
  options: { body?: unknown; headers?: Record<string, string> } = {},
): Request {
  return new Request("http://localhost/api/groups/x", {
    method,
    headers: {
      "Content-Type": "application/json",
      ...options.headers,
    },
    ...(options.body === undefined
      ? {}
      : { body: JSON.stringify(options.body) }),
  });
}

async function setup(currency = "EUR") {
  const owner = await createTestUser({ name: "Ana" });
  const group = await createTestGroup(owner);
  const ana = group.ownerParticipantId;
  const ben = await addTestParticipant(group.groupId, "Ben");
  const cy = await addTestParticipant(group.groupId, "Cy");
  cookieActor.value = owner;
  return { owner, group, ana, ben, cy, currency };
}

type Fixture = Awaited<ReturnType<typeof setup>>;

/** €30.00 with €5.00 more for Ana: 13.34, 8.33, 8.33. */
function dinner(fixture: Fixture, overrides: Record<string, unknown> = {}) {
  return {
    description: "Dinner",
    notes: "",
    category: "",
    amount: "3000",
    currency: fixture.currency,
    exchangeRate: "",
    expenseDate: isoToday(),
    payers: [{ participantId: fixture.ana, amount: "3000" }],
    splitMethod: "adjustment" as const,
    splitEntries: [
      { participantId: fixture.ana, value: "500" },
      { participantId: fixture.ben, value: "0" },
      { participantId: fixture.cy, value: "0" },
    ],
    ...overrides,
  };
}

/** The same split as the published app holds it, and sends it back. */
function asExact(fixture: Fixture) {
  return {
    splitMethod: "exact",
    splitEntries: [
      { participantId: fixture.ana, value: "1334" },
      { participantId: fixture.ben, value: "833" },
      { participantId: fixture.cy, value: "833" },
    ],
  };
}

async function sharesOf(expenseId: string): Promise<bigint[]> {
  const rows = await getDb()
    .select({ amount: expenseShares.amount })
    .from(expenseShares)
    .where(eq(expenseShares.expenseId, expenseId))
    .orderBy(asc(expenseShares.amount));
  return rows.map((row) => row.amount);
}

async function stored(expenseId: string) {
  const [row] = await getDb()
    .select({ method: expenses.splitMethod, input: expenses.splitInput })
    .from(expenses)
    .where(eq(expenses.id, expenseId));
  return row!;
}

async function read(
  fixture: Fixture,
  expenseId: string,
  headers?: Record<string, string>,
) {
  const response = await expenseRoute.GET(
    request("GET", { headers }),
    context({ groupId: fixture.group.groupId, expenseId }),
  );
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    expense: {
      splitMethod: string;
      splitInput: { method: string; entries: unknown[] };
    };
  };
  return body.expense;
}

async function patch(
  fixture: Fixture,
  expenseId: string,
  body: unknown,
  headers?: Record<string, string>,
) {
  const response = await expenseRoute.PATCH(
    request("PATCH", { body, headers }),
    context({ groupId: fixture.group.groupId, expenseId }),
  );
  expect(response.status).toBe(200);
}

describe("an adjusted split in the database", () => {
  it("is stored as asked, with parts that add up", async () => {
    const fixture = await setup();
    const id = await createExpense(fixture.group.access, dinner(fixture));

    expect(await stored(id)).toMatchObject({
      method: "adjustment",
      input: { method: "adjustment" },
    });
    expect(await sharesOf(id)).toEqual([833n, 833n, 1334n]);
    // Ana paid 30.00 and owes 13.34 of it: the three positions cancel out.
    const { currencies } = await loadGroupBalances(fixture.group.access);
    const amounts = currencies.flatMap((entry) =>
      entry.balances.map((position) => position.amount),
    );
    expect([...amounts].sort((a, b) => Number(a - b))).toEqual([
      -833n,
      -833n,
      1666n,
    ]);
    expect(amounts.reduce((sum, amount) => sum + amount, 0n)).toBe(0n);
  });

  it.each([
    // ¥1,001 with ¥100 more for one: 901 in three, the spare yen first.
    ["JPY", "1001", "100", [300n, 300n, 401n]],
    // KWD 10.000 with 1.250 more: 8.750 in three.
    ["KWD", "10000", "1250", [2916n, 2917n, 4167n]],
  ])("adds up in %s", async (currency, amount, more, parts) => {
    const fixture = await setup(currency);
    const id = await createExpense(
      fixture.group.access,
      dinner(fixture, {
        amount,
        payers: [{ participantId: fixture.ana, amount }],
        splitEntries: [
          { participantId: fixture.ana, value: more },
          { participantId: fixture.ben, value: "0" },
          { participantId: fixture.cy, value: "0" },
        ],
      }),
    );

    expect(await sharesOf(id)).toEqual(parts);
  });
});

describe("the mobile API and a client that does not know adjustments", () => {
  it("reads an exact split, and a client that says so reads the truth", async () => {
    const fixture = await setup();
    const id = await createExpense(fixture.group.access, dinner(fixture));

    const old = await read(fixture, id);
    expect(old.splitMethod).toBe("exact");
    expect(old.splitInput).toEqual({
      method: "exact",
      entries: asExact(fixture).splitEntries,
    });

    const current = await read(fixture, id, KNOWS);
    expect(current.splitMethod).toBe("adjustment");
    expect(current.splitInput).toEqual({
      method: "adjustment",
      entries: dinner(fixture).splitEntries,
    });
  });

  it("is never told the new name by a list, a page of rows or the history", async () => {
    const fixture = await setup();
    await createExpense(fixture.group.access, dinner(fixture));
    const params = context({ groupId: fixture.group.groupId });

    for (const route of [listRoute, transactionsRoute, activityRoute]) {
      const old = await (await route.GET(request("GET"), params)).text();
      expect(old).toContain('"exact"');
      expect(old).not.toContain('"adjustment"');
      const current = await (
        await route.GET(request("GET", { headers: KNOWS }), params)
      ).text();
      expect(current).toContain('"adjustment"');
    }
  });

  it("keeps the adjustments when it saves the amounts it was given", async () => {
    const fixture = await setup();
    const id = await createExpense(fixture.group.access, dinner(fixture));

    await patch(
      fixture,
      id,
      dinner(fixture, { description: "Supper", ...asExact(fixture) }),
    );

    expect(await stored(id)).toEqual({
      method: "adjustment",
      input: { method: "adjustment", entries: dinner(fixture).splitEntries },
    });
    const [line] = await getDb()
      .select({ metadata: activityEvents.metadata })
      .from(activityEvents)
      .where(eq(activityEvents.action, "expense.updated"));
    expect(line!.metadata).toMatchObject({ changed: ["description"] });
  });

  it("changes the split when it changed a figure", async () => {
    const fixture = await setup();
    const id = await createExpense(fixture.group.access, dinner(fixture));
    const splitEntries = [
      { participantId: fixture.ana, value: "1000" },
      { participantId: fixture.ben, value: "1000" },
      { participantId: fixture.cy, value: "1000" },
    ];

    await patch(
      fixture,
      id,
      dinner(fixture, { splitMethod: "exact", splitEntries }),
    );

    expect(await stored(id)).toEqual({
      method: "exact",
      input: { method: "exact", entries: splitEntries },
    });
  });

  it("takes a client that knows adjustments at its word", async () => {
    const fixture = await setup();
    const id = await createExpense(fixture.group.access, dinner(fixture));

    await patch(fixture, id, dinner(fixture, asExact(fixture)), KNOWS);

    expect((await stored(id)).method).toBe("exact");
  });
});

describe("a recurring expense with adjustments", () => {
  async function template(fixture: Fixture) {
    const { expenseDate, ...rest } = dinner(fixture);
    const saved = await setUpRecurringExpense(fixture.group.access, {
      ...rest,
      frequency: "monthly",
      interval: 1,
      dayOfMonth: Number(expenseDate.slice(8)),
      startDate: expenseDate,
      endDate: "",
    });
    return saved.id;
  }

  async function templateRow(templateId: string) {
    const [row] = await getDb()
      .select({
        method: recurringExpenses.splitMethod,
        input: recurringExpenses.splitInput,
      })
      .from(recurringExpenses)
      .where(eq(recurringExpenses.id, templateId));
    return row!;
  }

  it("adds entries with the adjustments, and survives the old app's edit", async () => {
    const fixture = await setup();
    const templateId = await template(fixture);
    const [added] = await getDb()
      .select({ id: expenses.id })
      .from(expenses)
      .where(eq(expenses.recurringExpenseId, templateId));
    expect((await stored(added!.id)).method).toBe("adjustment");
    expect(await sharesOf(added!.id)).toEqual([833n, 833n, 1334n]);

    const params = context({ groupId: fixture.group.groupId, templateId });
    const old = (await (
      await templateRoute.GET(request("GET"), params)
    ).json()) as {
      template: Record<string, unknown> & { editFrom: string };
    };
    expect(old.template.splitMethod).toBe("exact");
    expect(old.template.splitEntries).toEqual(asExact(fixture).splitEntries);

    // Everything it was given, back again: a null is a field left out.
    const body = Object.fromEntries(
      Object.entries(old.template).filter(([, value]) => value !== null),
    );
    const put = await templateRoute.PUT(
      request("PUT", {
        body: {
          ...body,
          description: "Supper",
          startDate: old.template.editFrom,
        },
      }),
      params,
    );
    expect(put.status).toBe(200);
    expect(await templateRow(templateId)).toEqual({
      method: "adjustment",
      input: dinner(fixture).splitEntries,
    });

    const current = (await (
      await templateRoute.GET(request("GET", { headers: KNOWS }), params)
    ).json()) as { template: Record<string, unknown> };
    expect(current.template.splitMethod).toBe("adjustment");
  });
});

describe("exports and earlier versions", () => {
  it("say how the split was made, and a copy keeps it", async () => {
    const fixture = await setup();
    await createExpense(fixture.group.access, dinner(fixture));
    const access = await authorizeGroup(fixture.owner, fixture.group.groupId);

    const exported = await buildGroupExport(access);
    expect(exported.expenses[0]).toMatchObject({
      splitMethod: "adjustment",
      splitInput: { method: "adjustment" },
    });

    await takeGroupVersion(fixture.group.groupId, {
      now: new Date(Date.now() + 60_000),
    });
    const listed = await listEarlierVersions(access);
    const version = [...listed.recent, ...listed.monthly].find(
      (row) => row.kind === "version",
    )!;
    const preview = await previewCopyFromVersion(access, version.id);
    if (!preview.ok) throw new Error(`preview refused: ${preview.code}`);
    const made = await copyFromVersion(access, version.id, {
      you: "",
      name: "Copy",
    });
    if (!made.ok) throw new Error(`copy refused: ${made.code}`);

    const [copied] = await getDb()
      .select({ id: expenses.id })
      .from(expenses)
      .where(eq(expenses.groupId, made.groupId));
    const entry = await getExpense(made.groupId, copied!.id);
    expect(entry!.splitMethod).toBe("adjustment");
    expect(entry!.splitInput!.entries.map((one) => one.value)).toEqual([
      "500",
      "0",
      "0",
    ]);
    expect(await sharesOf(copied!.id)).toEqual([833n, 833n, 1334n]);
  });
});
