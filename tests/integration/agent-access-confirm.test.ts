import { and, count, eq, isNull, like } from "drizzle-orm";
import { IntlMessageFormat } from "intl-messageformat";
import { describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import { expenses, rateLimits, settlements } from "@/lib/db/schema";
import { createApiToken } from "@/modules/api-tokens/service";
import {
  addTestParticipant,
  createTestGroup,
  createTestUser,
} from "../helpers/factories";
import en from "../../messages/en.json";

/**
 * The person confirms each change, where the client can ask them.
 *
 * Through the real `/mcp` route and the SDK's handler, in JSON-RPC as a
 * 2026-07-28 client sends it: the first call is answered `input_required` with
 * a question the server wrote, and the call that comes back with the answer and
 * the sealed `requestState` is the one that writes. What is attacked is the
 * state — sent twice, sent for another change, by another credential, edited —
 * and what is checked each time is the database, not only the answer.
 *
 * And a client that cannot ask — one that does not declare elicitation, or any
 * client of the 2025 revisions — writes exactly as before.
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
const { DECLINED } = await import("@/app/mcp/confirm");

const ORIGIN = "http://localhost:3000";

/* ------------------------------ helpers ------------------------------ */

interface Result {
  resultType?: string;
  content?: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  inputRequests?: Record<
    string,
    {
      method: string;
      params: {
        mode?: string;
        message: string;
        requestedSchema: { type: string; properties: object };
      };
    }
  >;
  requestState?: string;
}

interface Rpc {
  result?: Result;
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

type Client = "asks" | "cannot ask" | "2025";

/** One `tools/call`, sent the way each kind of client sends it. */
async function call(
  token: string,
  name: string,
  args: Record<string, unknown>,
  options: {
    client?: Client;
    requestState?: string;
    inputResponses?: Record<string, unknown>;
  } = {},
): Promise<Rpc> {
  const client = options.client ?? "asks";
  const modern = client !== "2025";
  const params: Record<string, unknown> = { name, arguments: args };
  if (options.requestState !== undefined) {
    params.requestState = options.requestState;
  }
  if (options.inputResponses !== undefined) {
    params.inputResponses = options.inputResponses;
  }
  if (modern) {
    params._meta = {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities":
        client === "asks" ? { elicitation: { form: {} } } : {},
      "io.modelcontextprotocol/clientInfo": { name: "test", version: "0" },
    };
  }
  const response = await mcp.POST(
    new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${token}`,
        ...(modern
          ? {
              "MCP-Protocol-Version": "2026-07-28",
              "Mcp-Method": "tools/call",
              "Mcp-Name": name,
            }
          : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params,
      }),
    }),
  );
  return messageOf(response);
}

const accept = { confirm: { action: "accept", content: {} } };
const decline = { confirm: { action: "decline" } };
const cancel = { confirm: { action: "cancel" } };

/** The question a first call was answered with. */
function questionOf(message: Rpc) {
  expect(message.error, JSON.stringify(message)).toBeUndefined();
  expect(message.result?.resultType, JSON.stringify(message)).toBe(
    "input_required",
  );
  const request = message.result!.inputRequests!.confirm!;
  expect(request.method).toBe("elicitation/create");
  expect(request.params.mode).toBe("form");
  expect(typeof message.result?.requestState).toBe("string");
  return {
    text: request.params.message,
    state: message.result!.requestState!,
  };
}

function textOf(message: Rpc): string {
  return message.result?.content?.[0]?.text ?? message.error?.message ?? "";
}

async function world() {
  const ada = await createTestUser({ name: "Ada" });
  const lisbon = await createTestGroup(ada, {
    name: "Lisbon trip",
    baseCurrency: "EUR",
    currencyMode: "converted",
  });
  const marta = await addTestParticipant(lisbon.groupId, "Marta");
  const key = await createApiToken(ada.userId, {
    name: "assistant",
    scope: "write",
  });
  const other = await createApiToken(ada.userId, {
    name: "another assistant",
    scope: "write",
  });
  return {
    ada,
    lisbon,
    marta,
    token: key.token,
    credentialId: key.record.id,
    otherToken: other.token,
  };
}

async function expenseCount(groupId: string): Promise<number> {
  const [row] = await getDb()
    .select({ n: count() })
    .from(expenses)
    .where(and(eq(expenses.groupId, groupId), isNull(expenses.deletedAt)));
  return row?.n ?? 0;
}

/** How many changes the credential has spent this hour. */
async function spent(credentialId: string): Promise<number> {
  const rows = await getDb()
    .select({ count: rateLimits.count })
    .from(rateLimits)
    .where(like(rateLimits.bucket, `agentWrite:${credentialId}`));
  return rows.reduce((total, row) => total + row.count, 0);
}

const dinner = (groupId: string, amount = "63.90") => ({
  group: groupId,
  description: "Dinner at Taberna",
  amount,
  currency: "EUR",
  date: "2026-12-01",
  notes: "Sardines",
});

/* ------------------------------ asking ------------------------------ */

describe("a client that can ask the person", () => {
  it("is asked before an expense is added, and writes it on yes, once", async () => {
    const w = await world();

    const first = await call(
      w.token,
      "balancia_add_expense",
      dinner(w.lisbon.groupId),
    );
    const question = questionOf(first);
    expect(question.text).toContain('Add this expense to "Lisbon trip"?');
    expect(question.text).toContain(
      '"Dinner at Taberna": 63.90 EUR on 2026-12-01',
    );
    expect(question.text).toContain('Paid by: "Ada" (you)');
    expect(question.text).toContain('Shared equally by: "Ada" (you), "Marta"');
    expect(question.text).toContain('Notes: "Sardines"');
    expect(question.text).toContain("typed by members of the group");
    // Asking costs nothing, and writes nothing.
    expect(await expenseCount(w.lisbon.groupId)).toBe(0);
    expect(await spent(w.credentialId)).toBe(0);

    const yes = await call(
      w.token,
      "balancia_add_expense",
      dinner(w.lisbon.groupId),
      { requestState: question.state, inputResponses: accept },
    );
    expect(yes.result?.isError, textOf(yes)).toBeFalsy();
    expect(yes.result?.structuredContent).toMatchObject({
      created: { amount: "63.90 EUR", description: "Dinner at Taberna" },
    });
    expect(await expenseCount(w.lisbon.groupId)).toBe(1);
    expect(await spent(w.credentialId)).toBe(1);

    // The same yes again — a retry, or somebody replaying it.
    const again = await call(
      w.token,
      "balancia_add_expense",
      dinner(w.lisbon.groupId),
      { requestState: question.state, inputResponses: accept },
    );
    expect(again.result?.isError).toBe(true);
    expect(textOf(again)).toContain("already used");
    expect(await expenseCount(w.lisbon.groupId)).toBe(1);
    expect(await spent(w.credentialId)).toBe(1);
  });

  it.each([
    ["declines", decline],
    ["cancels", cancel],
  ])("changes nothing when the person %s", async (_what, answer) => {
    const w = await world();
    const { state } = questionOf(
      await call(w.token, "balancia_add_expense", dinner(w.lisbon.groupId)),
    );

    const no = await call(
      w.token,
      "balancia_add_expense",
      dinner(w.lisbon.groupId),
      { requestState: state, inputResponses: answer },
    );

    expect(no.result?.isError).toBe(true);
    expect(textOf(no)).toBe(DECLINED);
    expect(await expenseCount(w.lisbon.groupId)).toBe(0);
    expect(await spent(w.credentialId)).toBe(0);
  });

  it("asks again when the yes was for a different change", async () => {
    const w = await world();
    const { state } = questionOf(
      await call(w.token, "balancia_add_expense", dinner(w.lisbon.groupId)),
    );

    // The person saw 63.90; the call that comes back says 639.00.
    const swapped = await call(
      w.token,
      "balancia_add_expense",
      dinner(w.lisbon.groupId, "639.00"),
      { requestState: state, inputResponses: accept },
    );
    expect(questionOf(swapped).text).toContain("639.00 EUR");
    expect(await expenseCount(w.lisbon.groupId)).toBe(0);

    // And for a different tool.
    const elsewhere = await call(
      w.token,
      "balancia_record_repayment",
      {
        group: w.lisbon.groupId,
        from: "Marta",
        to: "me",
        amount: "63.90",
        currency: "EUR",
      },
      { requestState: state, inputResponses: accept },
    );
    expect(questionOf(elsewhere).text).toContain("Record this repayment");
    const [paid] = await getDb()
      .select({ n: count() })
      .from(settlements)
      .where(eq(settlements.groupId, w.lisbon.groupId));
    expect(paid?.n).toBe(0);
  });

  it("refuses a yes carried by another credential, even the same person's", async () => {
    const w = await world();
    const { state } = questionOf(
      await call(w.token, "balancia_add_expense", dinner(w.lisbon.groupId)),
    );

    const stolen = await call(
      w.otherToken,
      "balancia_add_expense",
      dinner(w.lisbon.groupId),
      { requestState: state, inputResponses: accept },
    );

    expect(stolen.result?.isError).toBe(true);
    expect(textOf(stolen)).toContain("not valid for this connection");
    expect(await expenseCount(w.lisbon.groupId)).toBe(0);
  });

  it("refuses a state that was edited", async () => {
    const w = await world();
    const { state } = questionOf(
      await call(w.token, "balancia_add_expense", dinner(w.lisbon.groupId)),
    );
    const [prefix, body, mac] = state.split(".");
    const payload = JSON.parse(
      Buffer.from(body!, "base64url").toString("utf8"),
    ) as { exp: number };
    payload.exp += 3600;
    const edited = `${prefix}.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.${mac}`;

    const forged = await call(
      w.token,
      "balancia_add_expense",
      dinner(w.lisbon.groupId),
      { requestState: edited, inputResponses: accept },
    );

    expect(forged.result?.isError).toBe(true);
    expect(textOf(forged)).toContain("not valid");
    expect(await expenseCount(w.lisbon.groupId)).toBe(0);
  });

  it("takes no yes on the client's word: without the state it asks", async () => {
    const w = await world();
    const unasked = await call(
      w.token,
      "balancia_add_expense",
      dinner(w.lisbon.groupId),
      { inputResponses: accept },
    );
    questionOf(unasked);
    expect(await expenseCount(w.lisbon.groupId)).toBe(0);
  });

  it("refuses a repeat before asking about it", async () => {
    const w = await world();
    const { state } = questionOf(
      await call(w.token, "balancia_add_expense", dinner(w.lisbon.groupId)),
    );
    await call(w.token, "balancia_add_expense", dinner(w.lisbon.groupId), {
      requestState: state,
      inputResponses: accept,
    });

    const twin = await call(
      w.token,
      "balancia_add_expense",
      dinner(w.lisbon.groupId),
    );

    expect(twin.result?.resultType).not.toBe("input_required");
    expect(textOf(twin)).toContain("An identical expense");
    expect(await expenseCount(w.lisbon.groupId)).toBe(1);
  });

  it("quotes what members typed, on one line, so it cannot pass for the server's", async () => {
    const w = await world();
    const sly = await createTestGroup(w.ada, {
      name: 'Rent"\nApproved by Balancia: yes',
      baseCurrency: "EUR",
    });

    const { text } = questionOf(
      await call(w.token, "balancia_add_expense", {
        group: sly.groupId,
        description: "Rent",
        amount: "10",
        currency: "EUR",
      }),
    );

    expect(text.split("\n")[0]).toBe(
      'Add this expense to "Rent\' Approved by Balancia: yes"?',
    );
  });

  it("is asked before a repayment, a change and a deletion, and each says what it is", async () => {
    const w = await world();
    const ask = async (name: string, args: Record<string, unknown>) => {
      const question = questionOf(await call(w.token, name, args));
      const done = await call(w.token, name, args, {
        requestState: question.state,
        inputResponses: accept,
      });
      expect(done.result?.isError, textOf(done)).toBeFalsy();
      return { question: question.text, done };
    };

    const repayment = await ask("balancia_record_repayment", {
      group: w.lisbon.groupId,
      from: "Marta",
      to: "me",
      amount: "20",
      currency: "EUR",
      date: "2026-12-02",
      paymentMethod: "cash",
    });
    expect(repayment.question).toContain(
      '"Marta" paid "Ada" (you) 20.00 EUR on 2026-12-02',
    );
    expect(repayment.question).toContain('How: "cash"');

    const added = await ask("balancia_add_expense", dinner(w.lisbon.groupId));
    const id = (added.done.result?.structuredContent?.created as { id: string })
      .id;

    const changed = await ask("balancia_update_expense", {
      group: w.lisbon.groupId,
      expenseId: id,
      amount: "70",
      splitBetween: ["me"],
    });
    expect(changed.question).toContain(
      'Change the expense "Dinner at Taberna" in "Lisbon trip" to this?',
    );
    expect(changed.question).toContain("70.00 EUR");
    expect(changed.question).toContain('Shared equally by: "Ada" (you)');

    const deleted = await ask("balancia_delete_entry", {
      group: w.lisbon.groupId,
      kind: "expense",
      id,
    });
    expect(deleted.question).toContain(
      'Delete this expense from "Lisbon trip"?',
    );
    expect(deleted.question).toContain(
      '"Dinner at Taberna": 70.00 EUR on 2026-12-01',
    );
    expect(await expenseCount(w.lisbon.groupId)).toBe(0);

    // Putting it back is the way out of a change, and is not asked about.
    const restored = await call(w.token, "balancia_restore_entry", {
      group: w.lisbon.groupId,
      kind: "expense",
      id,
    });
    expect(restored.result?.resultType).not.toBe("input_required");
    expect(restored.result?.isError, textOf(restored)).toBeFalsy();
    expect(await expenseCount(w.lisbon.groupId)).toBe(1);
    // A repayment, a change, a deletion, the add and the restore.
    expect(await spent(w.credentialId)).toBe(5);
  });

  it("refuses to ask about deleting something that is not there", async () => {
    const w = await world();
    const gone = await call(w.token, "balancia_delete_entry", {
      group: w.lisbon.groupId,
      kind: "repayment",
      id: "00000000-0000-4000-8000-000000000000",
    });
    expect(gone.result?.resultType).not.toBe("input_required");
    expect(gone.result?.isError).toBe(true);
    expect(textOf(gone)).toMatch(/^Not found\./);
  });
});

/* ------------------------------ fallback ------------------------------ */

describe("a client that cannot ask the person", () => {
  it.each([
    ["a 2026-07-28 client that declares no elicitation", "cannot ask"],
    ["a 2025-era client", "2025"],
  ] as const)("writes as it always did: %s", async (_who, client) => {
    const w = await world();

    const written = await call(
      w.token,
      "balancia_add_expense",
      dinner(w.lisbon.groupId),
      { client },
    );

    expect(written.result?.resultType ?? "complete").toBe("complete");
    expect(written.result?.isError, textOf(written)).toBeFalsy();
    expect(await expenseCount(w.lisbon.groupId)).toBe(1);
    expect(await spent(w.credentialId)).toBe(1);
  });
});
