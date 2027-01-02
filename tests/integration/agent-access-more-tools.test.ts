import { randomUUID } from "node:crypto";
import { and, count, eq, isNull } from "drizzle-orm";
import { IntlMessageFormat } from "intl-messageformat";
import { fromJsonSchema } from "@modelcontextprotocol/server";
import { describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import {
  attachments,
  expenseShares,
  expenses,
  groupMembers,
  participants,
  rateLimits,
  settlements,
} from "@/lib/db/schema";
import type { UserActor } from "@/lib/security/authorization";
import { createApiToken } from "@/modules/api-tokens/service";
import {
  createRecurringExpense,
  setRecurringPaused,
} from "@/modules/recurring/service";
import {
  addTestParticipant,
  createTestGroup,
  createTestUser,
  isoToday,
} from "../helpers/factories";
import en from "../../messages/en.json";

/**
 * The tools that look across groups, the recurring list, settling up in one
 * go, and the prompts — through the real `/mcp` route, as a client sends them.
 *
 * Each new tool is held to what the others are: its answer matches the schema
 * the client was shown, a connection pinned to one group cannot reach another
 * through it by name or by id, nothing an account may not see comes back, and
 * a change is asked about, where the client can ask, before it is written.
 */

vi.mock("next-intl/server", () => ({
  getLocale: async () => "en",
  getTranslations: async (namespace: string) => {
    const messages = (en as unknown as Record<string, Record<string, string>>)[
      namespace
    ];
    return (key: string, values?: Record<string, unknown>) =>
      new IntlMessageFormat(messages[key] ?? key, "en").format(
        values,
      ) as string;
  },
}));

vi.mock("@/i18n/preferences", async () => {
  const { createDateFormatter } = await import("@/i18n/format");
  return {
    getDateFormatter: async () =>
      createDateFormatter({
        dateFormat: "auto",
        formatLocale: "en",
        timeZone: "UTC",
      }),
  };
});

vi.mock("@/lib/security/actor", () => ({
  getCurrentUser: async () => null,
  getCurrentActor: async () => null,
  getClientIp: async () => "127.0.0.1",
}));

const mcp = await import("@/app/mcp/route");

const ORIGIN = "http://localhost:3000";

/* ------------------------------ helpers ------------------------------ */

interface Rpc {
  result?: {
    resultType?: string;
    content?: { type: string; text: string }[];
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
    tools?: { name: string; outputSchema?: Record<string, unknown> }[];
    inputRequests?: Record<string, { params: { message: string } }>;
    requestState?: string;
    completion?: { values: string[]; hasMore?: boolean; total?: number };
    messages?: { content: { text: string } }[];
  };
  error?: { code: number; message: string };
}

async function messageOf(response: Response): Promise<Rpc> {
  const text = await response.text();
  const data = text.trimStart().startsWith("{")
    ? text
    : (text
        .split("\n")
        .find((line) => line.startsWith("data:"))
        ?.slice(5) ?? "{}");
  return JSON.parse(data) as Rpc;
}

/** A 2025-era call: no envelope, so nobody can be asked and a change is written. */
async function rpc(
  token: string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<Rpc> {
  const response = await mcp.POST(
    new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
  return messageOf(response);
}

/** A 2026-07-28 client that can show the person a form. */
async function askingCall(
  token: string,
  name: string,
  args: Record<string, unknown>,
  answer: { requestState?: string; inputResponses?: unknown } = {},
): Promise<Rpc> {
  const response = await mcp.POST(
    new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${token}`,
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "tools/call",
        "Mcp-Name": name,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name,
          arguments: args,
          ...answer,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {
              elicitation: { form: {} },
            },
            "io.modelcontextprotocol/clientInfo": {
              name: "test",
              version: "0",
            },
          },
        },
      }),
    }),
  );
  return messageOf(response);
}

const accept = { confirm: { action: "accept", content: {} } };

async function tool(
  token: string,
  name: string,
  args: Record<string, unknown> = {},
) {
  const message = await rpc(token, "tools/call", { name, arguments: args });
  const text =
    message.result?.content?.[0]?.text ?? message.error?.message ?? "";
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return {
    name,
    failed: message.result?.isError === true || message.error !== undefined,
    structured: message.result?.structuredContent,
    text,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    json: json as any,
  };
}

async function key(
  person: UserActor,
  options: { scope?: "read" | "write"; groupId?: string } = {},
) {
  const created = await createApiToken(person.userId, {
    name: `key ${randomUUID().slice(0, 8)}`,
    scope: options.scope ?? "write",
    groupId: options.groupId ?? null,
  });
  return { token: created.token, id: created.record.id };
}

/** Puts an account in a group as an ordinary member, under a name of its own. */
async function joinAs(groupId: string, person: UserActor, name = person.name) {
  const db = getDb();
  const [seat] = await db
    .insert(participants)
    .values({ groupId, displayName: name, userId: person.userId })
    .returning({ id: participants.id });
  await db.insert(groupMembers).values({
    groupId,
    userId: person.userId,
    participantId: seat!.id,
    role: "member",
  });
  return seat!.id;
}

/**
 * Ada, with two groups of her own — "Lisbon trip" with Marta (a guest) and Eve,
 * and "Flat" where Eve goes by "Evie" — and Eve's own "Eve's secrets", which
 * Ada is not in.
 */
async function world() {
  const ada = await createTestUser({ name: "Ada" });
  const eve = await createTestUser({ name: "Eve" });
  const lisbon = await createTestGroup(ada, {
    name: "Lisbon trip",
    baseCurrency: "EUR",
    currencyMode: "converted",
  });
  const flat = await createTestGroup(ada, {
    name: "Flat",
    baseCurrency: "EUR",
    currencyMode: "converted",
  });
  const secret = await createTestGroup(eve, {
    name: "Eve's secrets",
    baseCurrency: "EUR",
    currencyMode: "converted",
  });
  const marta = await addTestParticipant(lisbon.groupId, "Marta");
  const eveInLisbon = await joinAs(lisbon.groupId, eve);
  const eveInFlat = await joinAs(flat.groupId, eve, "Evie");
  const ada1 = await key(ada);
  const eve1 = await key(eve);
  return {
    ada,
    eve,
    lisbon,
    flat,
    secret,
    marta,
    eveInLisbon,
    eveInFlat,
    adaToken: ada1.token,
    adaKeyId: ada1.id,
    eveToken: eve1.token,
  };
}

type World = Awaited<ReturnType<typeof world>>;

async function expense(
  token: string,
  group: string,
  description: string,
  amount: string,
  extra: Record<string, unknown> = {},
) {
  const added = await tool(token, "balancia_add_expense", {
    group,
    description,
    amount,
    currency: "EUR",
    ...extra,
  });
  expect(added.failed, added.text).toBe(false);
  return added.json.created.id as string;
}

async function schemas(token: string) {
  const listed = await rpc(token, "tools/list");
  return new Map(
    (listed.result?.tools ?? []).map((t) => [t.name, t.outputSchema!]),
  );
}

async function matchesSchema(
  declared: Map<string, Record<string, unknown>>,
  answer: Awaited<ReturnType<typeof tool>>,
) {
  expect(answer.failed, answer.text).toBe(false);
  const schema = fromJsonSchema(declared.get(answer.name)!);
  const checked = await schema["~standard"].validate(answer.structured);
  expect(checked.issues, `${answer.name}: ${answer.text}`).toBeUndefined();
  expect(answer.structured).toEqual(answer.json);
  expect(answer.structured?.untrustedText).toBeTruthy();
  // Nothing an assistant may never see: an address, a link, payout details.
  expect(answer.text).not.toMatch(/@example\.test|https?:\/\//i);
  expect(answer.text).not.toMatch(/iban|invitation|join-link|payout/i);
}

function repaymentsIn(groupId: string) {
  return getDb()
    .select({
      from: settlements.fromParticipantId,
      to: settlements.toParticipantId,
      amount: settlements.amount,
    })
    .from(settlements)
    .where(
      and(eq(settlements.groupId, groupId), isNull(settlements.deletedAt)),
    );
}

/* ------------------------- search across groups ------------------------- */

describe("searching every group at once", () => {
  it("finds rows in each group, newest first, each naming its group", async () => {
    const w = await world();
    await expense(w.adaToken, w.lisbon.groupId, "Dinner at Taberna", "60", {
      date: isoToday(-3),
    });
    await expense(w.adaToken, w.flat.groupId, "Dinner at home", "20", {
      date: isoToday(-1),
    });
    await expense(w.adaToken, w.flat.groupId, "Rent", "900", {
      date: isoToday(-2),
    });
    await expense(w.eveToken, w.secret.groupId, "Dinner, secretly", "99");

    const found = await tool(w.adaToken, "balancia_search_transactions", {
      query: "dinner",
    });
    expect(found.failed, found.text).toBe(false);
    expect(
      found.json.transactions.map(
        (row: { description: string; group: { name: string } }) =>
          `${row.group.name}: ${row.description}`,
      ),
    ).toEqual(["Flat: Dinner at home", "Lisbon trip: Dinner at Taberna"]);
    expect(found.text).not.toContain("secret");
    expect(found.text).not.toContain(w.secret.groupId);
    expect(found.json.groupsNotSearched).toBe(0);

    const big = await tool(w.adaToken, "balancia_search_transactions", {
      minAmount: "50",
      kinds: ["expense"],
    });
    expect(
      big.json.transactions.map((row: { amount: string }) => row.amount),
    ).toEqual(["900.00 EUR", "60.00 EUR"]);
  });

  it("pages through every group without showing a row twice or missing one", async () => {
    const w = await world();
    const written = new Set<string>();
    for (let day = 1; day <= 4; day += 1) {
      written.add(
        await expense(w.adaToken, w.lisbon.groupId, `L${day}`, "10", {
          date: isoToday(-day),
        }),
      );
      written.add(
        await expense(w.adaToken, w.flat.groupId, `F${day}`, "10", {
          date: isoToday(-day),
        }),
      );
    }

    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = await tool(w.adaToken, "balancia_search_transactions", {
        limit: 3,
        ...(cursor ? { cursor } : {}),
      });
      expect(page.failed, page.text).toBe(false);
      seen.push(...page.json.transactions.map((row: { id: string }) => row.id));
      cursor = page.json.nextCursor;
      pages += 1;
    } while (cursor !== null && pages < 10);

    expect(seen).toHaveLength(written.size);
    expect(new Set(seen)).toEqual(written);
  });

  it("keeps a pinned connection inside its group, by name and by id", async () => {
    const w = await world();
    await expense(w.adaToken, w.lisbon.groupId, "Dinner in Lisbon", "10");
    await expense(w.adaToken, w.flat.groupId, "Dinner in the flat", "10");
    const pinned = await key(w.ada, { groupId: w.lisbon.groupId });

    const all = await tool(pinned.token, "balancia_search_transactions", {
      query: "dinner",
    });
    expect(all.failed).toBe(false);
    expect(all.json.groupsSearched).toEqual([
      { id: w.lisbon.groupId, name: "Lisbon trip" },
    ]);
    expect(all.json.groupsNotSearched).toBe(0);
    for (const group of ["Fla", w.flat.groupId]) {
      const named = await tool(pinned.token, "balancia_search_transactions", {
        group,
      });
      expect(named.failed).toBe(true);
      expect(named.text).not.toContain("Dinner in the flat");
      expect(named.text).not.toContain(w.flat.groupId);
    }
    expect(all.text).not.toContain("Flat");
    expect(all.text).not.toContain(w.flat.groupId);
  });
});

/* ------------------------- where I stand with someone ------------------------- */

describe("where the account stands with a person", () => {
  async function owing(w: World) {
    // Eve owes Ada 20 in Lisbon; Ada owes Evie — Eve, in the flat — 10.
    await expense(w.adaToken, w.lisbon.groupId, "Museum", "40", {
      splitBetween: ["me", "Eve"],
    });
    await expense(w.eveToken, w.flat.groupId, "Groceries", "20", {
      splitBetween: ["me", "Ada"],
    });
  }

  it("follows the account into every shared group, whatever it is called there", async () => {
    const w = await world();
    await owing(w);

    const byName = await tool(w.adaToken, "balancia_balance_with", {
      person: "Eve",
    });
    expect(byName.failed, byName.text).toBe(false);
    expect(byName.json.person).toEqual({ name: "Eve" });
    expect(byName.json.groups).toEqual([
      expect.objectContaining({
        group: { id: w.flat.groupId, name: "Flat" },
        them: { memberId: w.eveInFlat, name: "Evie" },
        currencies: [
          {
            currency: "EUR",
            betweenYou: "-10.00 EUR",
            yourBalance: "-10.00 EUR",
            theirBalance: "+10.00 EUR",
          },
        ],
      }),
      expect.objectContaining({
        group: { id: w.lisbon.groupId, name: "Lisbon trip" },
        them: { memberId: w.eveInLisbon, name: "Eve" },
        currencies: [expect.objectContaining({ betweenYou: "+20.00 EUR" })],
      }),
    ]);
    // Listed, never added up.
    expect(byName.text).not.toContain('10.00 EUR","total');
    expect(byName.json.guests).toContain("Guests without an account");

    // Her seat in the flat finds Lisbon too: the account, not the name.
    const byId = await tool(w.adaToken, "balancia_balance_with", {
      person: w.eveInFlat,
    });
    expect(byId.json.groups).toHaveLength(2);
    // Nobody's account id comes back.
    expect(byName.text).not.toContain(w.eve.userId);
    expect(byName.text).not.toContain(w.eve.email);
  });

  it("does not take somebody else who goes by the same name", async () => {
    const w = await world();
    await owing(w);
    const mallory = await createTestUser({ name: "Mallory" });
    const club = await createTestGroup(mallory, { name: "Club" });
    await joinAs(club.groupId, w.ada);
    // Anybody picks their own name.
    const fakeEve = await joinAs(club.groupId, await createTestUser(), "Eve");

    const vague = await tool(w.adaToken, "balancia_balance_with", {
      person: "Eve",
    });
    expect(vague.failed).toBe(true);
    expect(vague.text).toContain("more than one person");
    expect(vague.text).toContain(w.eveInLisbon);
    expect(vague.text).toContain(fakeEve);

    // A guest who calls themselves Eve is a second candidate too.
    const quiet = await createTestGroup(w.ada, { name: "Quiet" });
    const guest = await addTestParticipant(quiet.groupId, "Eve");
    const again = await tool(w.adaToken, "balancia_balance_with", {
      person: "Eve",
      group: w.lisbon.groupId,
    });
    // Looked up in Lisbon alone, the name means one account.
    expect(again.failed, again.text).toBe(false);
    expect(again.text).not.toContain(guest);
    expect(again.text).not.toContain(fakeEve);
  });

  it("leaves a guest out, and says why", async () => {
    const w = await world();
    const guest = await tool(w.adaToken, "balancia_balance_with", {
      person: "Marta",
    });
    expect(guest.failed).toBe(true);
    expect(guest.text).toContain("without a Balancia account");
    expect(guest.text).toContain(w.marta);
  });

  it("keeps a pinned connection inside its group", async () => {
    const w = await world();
    await owing(w);
    const pinned = await key(w.ada, { groupId: w.lisbon.groupId });

    const mine = await tool(pinned.token, "balancia_balance_with", {
      person: "Eve",
    });
    expect(mine.failed, mine.text).toBe(false);
    expect(mine.json.groups).toHaveLength(1);
    expect(mine.json.groups[0].group.id).toBe(w.lisbon.groupId);
    expect(mine.text).not.toContain("Flat");
    expect(mine.text).not.toContain(w.flat.groupId);

    for (const args of [
      { person: w.eveInFlat },
      { person: "Evie" },
      { person: "Eve", group: "Fla" },
      { person: "Eve", group: w.flat.groupId },
    ]) {
      const other = await tool(pinned.token, "balancia_balance_with", args);
      expect(other.failed, JSON.stringify(args)).toBe(true);
      expect(other.text).not.toContain("Flat");
      expect(other.text).not.toContain(w.flat.groupId);
    }
  });
});

/* ------------------------- recurring, and receipts ------------------------- */

describe("a group's recurring expenses", () => {
  it("are listed with their schedule and next date, and paused ones say so", async () => {
    const w = await world();
    const start = isoToday(5);
    const templateId = await createRecurringExpense(w.lisbon.access, {
      description: "Rent",
      amount: "90000",
      currency: "EUR",
      payers: [{ participantId: w.lisbon.ownerParticipantId, amount: "90000" }],
      splitMethod: "equal",
      splitEntries: [
        { participantId: w.lisbon.ownerParticipantId },
        { participantId: w.marta },
      ],
      frequency: "monthly",
      interval: 1,
      dayOfMonth: Number(start.slice(8, 10)),
      startDate: start,
    });
    const declared = await schemas(w.adaToken);

    const listed = await tool(w.adaToken, "balancia_list_recurring", {
      group: "Lisbon",
    });
    await matchesSchema(declared, listed);
    expect(listed.json.recurring).toEqual([
      expect.objectContaining({
        id: templateId,
        description: "Rent",
        amount: "900.00 EUR",
        nextDate: start,
        paused: false,
        schedule: expect.objectContaining({
          frequency: "monthly",
          summary: `every month on day ${Number(start.slice(8, 10))}`,
        }),
      }),
    ]);

    await setRecurringPaused(w.lisbon.access, templateId, true);
    const paused = await tool(w.adaToken, "balancia_list_recurring", {
      group: w.lisbon.groupId,
    });
    expect(paused.json.recurring[0]).toMatchObject({
      paused: true,
      nextDate: null,
      stoppedBecauseTheseLeft: [],
    });

    await setRecurringPaused(w.lisbon.access, templateId, false);
    await getDb()
      .update(participants)
      .set({ removedAt: new Date() })
      .where(eq(participants.id, w.marta));
    const stopped = await tool(w.adaToken, "balancia_list_recurring", {
      group: w.lisbon.groupId,
    });
    await matchesSchema(declared, stopped);
    expect(stopped.json.recurring[0]).toMatchObject({
      paused: false,
      nextDate: null,
      stoppedBecauseTheseLeft: ["Marta"],
    });

    const pinned = await key(w.ada, { groupId: w.flat.groupId });
    for (const group of ["Lisbon", w.lisbon.groupId]) {
      const other = await tool(pinned.token, "balancia_list_recurring", {
        group,
      });
      expect(other.failed).toBe(true);
      expect(other.text).not.toContain("Rent");
      expect(other.text).not.toContain(w.lisbon.groupId);
    }
  });
});

describe("an expense's receipts", () => {
  it("are named, typed and sized, and never handed over", async () => {
    const w = await world();
    const id = await expense(w.adaToken, w.lisbon.groupId, "Dinner", "30");
    const storageKey = `receipts/${randomUUID()}`;
    const [stored] = await getDb()
      .insert(attachments)
      .values({
        groupId: w.lisbon.groupId,
        expenseId: id,
        storageKey,
        fileName: "taberna.jpg",
        contentType: "image/jpeg",
        byteSize: 48213n,
        checksum: "x",
      })
      .returning({ id: attachments.id });
    const declared = await schemas(w.adaToken);

    const read = await tool(w.adaToken, "balancia_get_expense", {
      group: w.lisbon.groupId,
      expenseId: id,
    });
    await matchesSchema(declared, read);
    expect(read.json.receipts).toBe(1);
    expect(read.json.receiptFiles).toEqual([
      // The id is what balancia_remove_receipt takes; the bytes stay put.
      {
        id: stored!.id,
        fileName: "taberna.jpg",
        type: "image/jpeg",
        bytes: 48213,
      },
    ]);
    expect(read.text).not.toContain(storageKey);
    expect(read.text).not.toMatch(/https?:\/\//);
  });
});

/* ------------------------------ settling up ------------------------------ */

describe("settling a group up", () => {
  /** Ada paid 90 for three: Marta and Eve owe her 30 each. */
  async function owed(w: World) {
    await expense(w.adaToken, w.lisbon.groupId, "Hotel", "90", {
      splitBetween: ["me", "Marta", "Eve"],
    });
  }

  it("records the account's own repayments at once, where nobody can be asked", async () => {
    const w = await world();
    await owed(w);
    const declared = await schemas(w.adaToken);

    const settled = await tool(w.adaToken, "balancia_settle_up", {
      group: "Lisbon",
      paymentMethod: "bank transfer",
    });
    await matchesSchema(declared, settled);
    expect(settled.json.recorded).toHaveLength(2);
    expect(settled.json.left).toBe(0);
    expect(
      settled.json.recorded
        .map(
          (row: { from: string; amount: string }) =>
            `${row.from} ${row.amount}`,
        )
        .sort(),
    ).toEqual(["Eve 30.00 EUR", "Marta 30.00 EUR"]);

    const written = await repaymentsIn(w.lisbon.groupId);
    expect(written).toHaveLength(2);

    const group = await tool(w.adaToken, "balancia_get_group", {
      group: w.lisbon.groupId,
    });
    expect(group.json.currencies[0].repaymentsThatSettleIt).toEqual([]);

    // A retry finds nothing left, rather than paying anybody twice.
    const again = await tool(w.adaToken, "balancia_settle_up", {
      group: w.lisbon.groupId,
    });
    expect(again.failed).toBe(true);
    expect(again.text).toContain("settled up");
    expect(await repaymentsIn(w.lisbon.groupId)).toHaveLength(2);
  });

  it("leaves other members' repayments alone unless everyone's were asked for", async () => {
    const w = await world();
    // Eve paid 60 for herself and Marta: Marta owes Eve 30. Ada is square.
    await expense(w.eveToken, w.lisbon.groupId, "Taxi", "60", {
      splitBetween: ["me", "Marta"],
    });

    const mine = await tool(w.adaToken, "balancia_settle_up", {
      group: w.lisbon.groupId,
    });
    expect(mine.failed).toBe(true);
    expect(mine.text).toContain("everyone: true");
    expect(await repaymentsIn(w.lisbon.groupId)).toHaveLength(0);

    const everyone = await tool(w.adaToken, "balancia_settle_up", {
      group: w.lisbon.groupId,
      everyone: true,
    });
    expect(everyone.failed, everyone.text).toBe(false);
    expect(everyone.json.recorded).toEqual([
      expect.objectContaining({
        from: "Marta",
        fromId: w.marta,
        to: "Eve",
        toId: w.eveInLisbon,
        amount: "30.00 EUR",
      }),
    ]);
  });

  it("spends one change of the hour's allowance for the whole list", async () => {
    const w = await world();
    await owed(w);
    const bucket = `agentWrite:${w.adaKeyId}`;
    const used = async () =>
      (
        await getDb()
          .select({ count: rateLimits.count })
          .from(rateLimits)
          .where(eq(rateLimits.bucket, bucket))
      ).reduce((sum, row) => sum + row.count, 0);
    const before = await used();
    const settled = await tool(w.adaToken, "balancia_settle_up", {
      group: w.lisbon.groupId,
    });
    expect(settled.json.recorded).toHaveLength(2);
    expect((await used()) - before).toBe(1);
  });

  it("asks once, listing every repayment, and writes only on the person's yes", async () => {
    const w = await world();
    await owed(w);

    const first = await askingCall(w.adaToken, "balancia_settle_up", {
      group: w.lisbon.groupId,
    });
    expect(first.result?.resultType).toBe("input_required");
    const question = first.result!.inputRequests!.confirm!.params.message;
    expect(question).toContain('"Marta" paid "Ada" (you) 30.00 EUR');
    expect(question).toContain('"Eve" paid "Ada" (you) 30.00 EUR');
    expect(question).toContain("typed by members of the group");
    expect(await repaymentsIn(w.lisbon.groupId)).toHaveLength(0);

    const yes = await askingCall(
      w.adaToken,
      "balancia_settle_up",
      { group: w.lisbon.groupId },
      { requestState: first.result!.requestState!, inputResponses: accept },
    );
    expect(yes.result?.isError, JSON.stringify(yes)).toBeFalsy();
    expect(yes.result?.structuredContent?.recorded).toHaveLength(2);
    expect(await repaymentsIn(w.lisbon.groupId)).toHaveLength(2);
  });

  it("asks again when the balances moved between the question and the yes", async () => {
    const w = await world();
    await owed(w);

    const first = await askingCall(w.adaToken, "balancia_settle_up", {
      group: w.lisbon.groupId,
    });
    expect(first.result?.resultType).toBe("input_required");

    // Somebody adds something while the person is reading.
    await expense(w.eveToken, w.lisbon.groupId, "Late snack", "30", {
      splitBetween: ["me", "Marta", "Ada"],
    });

    const stale = await askingCall(
      w.adaToken,
      "balancia_settle_up",
      { group: w.lisbon.groupId },
      { requestState: first.result!.requestState!, inputResponses: accept },
    );
    expect(stale.result?.resultType).toBe("input_required");
    const question = stale.result!.inputRequests!.confirm!.params.message;
    expect(question).toContain('"Marta" paid "Ada" (you) 40.00 EUR');
    expect(question).toContain('"Eve" paid "Ada" (you) 10.00 EUR');
    expect(await repaymentsIn(w.lisbon.groupId)).toHaveLength(0);
  });

  it("cannot reach a group a pinned connection was not given, nor write on a read-only one", async () => {
    const w = await world();
    await expense(w.adaToken, w.flat.groupId, "Groceries", "20", {
      splitBetween: ["me", "Evie"],
    });
    const pinned = await key(w.ada, { groupId: w.lisbon.groupId });
    for (const group of ["Fla", w.flat.groupId]) {
      const other = await tool(pinned.token, "balancia_settle_up", {
        group,
        everyone: true,
      });
      expect(other.failed).toBe(true);
      expect(other.text).not.toContain(w.flat.groupId);
      expect(other.text).not.toContain("Evie");
    }
    const readOnly = await key(w.ada, { scope: "read" });
    const refused = await tool(readOnly.token, "balancia_settle_up", {
      group: w.flat.groupId,
    });
    expect(refused.failed).toBe(true);
    const [written] = await getDb()
      .select({ n: count() })
      .from(settlements)
      .where(eq(settlements.groupId, w.flat.groupId));
    expect(written?.n).toBe(0);
  });
});

/* ------------------------------ prompts ------------------------------ */

describe("completing a group's name in a prompt", () => {
  async function complete(token: string, value: string) {
    const message = await rpc(token, "completion/complete", {
      ref: { type: "ref/prompt", name: "month_spending" },
      argument: { name: "group", value },
    });
    expect(message.error, JSON.stringify(message)).toBeUndefined();
    return message.result!.completion!;
  }

  it("offers only the groups the credential can see, a bounded few", async () => {
    const w = await world();
    for (let n = 0; n < 25; n += 1) {
      await createTestGroup(w.ada, { name: `Lunch ${n}` });
    }

    const all = await complete(w.adaToken, "lu");
    expect(all.values).toHaveLength(20);
    expect(all.values.every((name) => name.startsWith("Lunch"))).toBe(true);

    expect((await complete(w.adaToken, "")).values).not.toContain(
      "Eve's secrets",
    );
    expect((await complete(w.adaToken, "trip")).values).toEqual([
      "Lisbon trip",
    ]);

    const pinned = await key(w.ada, { groupId: w.lisbon.groupId });
    expect((await complete(pinned.token, "")).values).toEqual(["Lisbon trip"]);
    expect((await complete(pinned.token, "Fl")).values).toEqual([]);
  });
});

/* ------------------------- splits with adjustments ------------------------ */

describe("a split with adjustments, through an assistant", () => {
  /** €60.00 between Ada and Marta, Ada paying €5.00 more: 32.50 and 27.50. */
  const adjusted = {
    customSplit: {
      method: "adjustment",
      entries: [
        { who: "Ada", value: "5" },
        { who: "Marta", value: "0" },
      ],
    },
  };

  async function stored(expenseId: string) {
    const [row] = await getDb()
      .select({ method: expenses.splitMethod, input: expenses.splitInput })
      .from(expenses)
      .where(eq(expenses.id, expenseId));
    const shares = await getDb()
      .select({ amount: expenseShares.amount })
      .from(expenseShares)
      .where(eq(expenseShares.expenseId, expenseId));
    return {
      method: row!.method,
      values: (row!.input as { entries: { value?: string }[] }).entries.map(
        (entry) => entry.value,
      ),
      shares: shares.map((share) => share.amount).sort(),
    };
  }

  it("takes signed amounts in major units and keeps them on a new total", async () => {
    const w = await world();
    const id = await expense(
      w.adaToken,
      w.lisbon.groupId,
      "Dinner",
      "60",
      adjusted,
    );
    expect(await stored(id)).toEqual({
      method: "adjustment",
      values: ["500", "0"],
      shares: [2750n, 3250n],
    });

    const changed = await tool(w.adaToken, "balancia_update_expense", {
      group: w.lisbon.groupId,
      expenseId: id,
      amount: "70",
    });
    expect(changed.failed, changed.text).toBe(false);
    expect(await stored(id)).toEqual({
      method: "adjustment",
      values: ["500", "0"],
      shares: [3250n, 3750n],
    });
  });

  it("does not read the stored figures as another currency", async () => {
    const w = await world();
    const id = await expense(
      w.adaToken,
      w.lisbon.groupId,
      "Dinner",
      "60",
      adjusted,
    );

    const changed = await tool(w.adaToken, "balancia_update_expense", {
      group: w.lisbon.groupId,
      expenseId: id,
      amount: "9000",
      currency: "JPY",
      exchangeRate: "0.006",
    });
    expect(changed.failed).toBe(true);
    expect(changed.text).toContain("adjustments");
    expect((await stored(id)).shares).toEqual([2750n, 3250n]);
  });

  it("refuses one that would leave somebody paying less than nothing", async () => {
    const w = await world();
    const refused = await tool(w.adaToken, "balancia_add_expense", {
      group: w.lisbon.groupId,
      description: "Dinner",
      amount: "10",
      currency: "EUR",
      customSplit: {
        method: "adjustment",
        entries: [
          { who: "Ada", value: "0" },
          { who: "Marta", value: "-15" },
        ],
      },
    });
    expect(refused.failed).toBe(true);
    expect(refused.text).toContain("less than nothing");
    expect(refused.text).toContain("Marta");
  });
});
