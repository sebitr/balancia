import type { ServerContext } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Principal } from "@/modules/agent-access/principal";

vi.mock("@/lib/env", () => ({
  getEnv: () => ({
    AUTH_SECRET: "test-secret-0123456789abcdef0123456789abcdef",
  }),
}));

/**
 * The claims table, in memory: the one thing `claimOnce` asks of the database
 * is an insert that a second identical key does not get.
 */
const claimed = vi.hoisted(() => new Set<string>());
vi.mock("@/lib/db/client", () => ({
  getDb: () => ({
    insert: () => ({
      values: (row: { bucket: string; windowStart: Date }) => ({
        onConflictDoNothing: () => ({
          returning: async () => {
            const key = `${row.bucket}@${row.windowStart.toISOString()}`;
            if (claimed.has(key)) return [];
            claimed.add(key);
            return [{ id: key }];
          },
        }),
      }),
    }),
  }),
}));

const {
  canAskThePerson,
  confirmationRoute,
  consider,
  CONFIRMATION_TTL_SECONDS,
  digestOf,
  openConfirmation,
  quoted,
  sealConfirmation,
} = await import("./confirm");

/**
 * The confirmation a person gives through the client, and the sealed state that
 * carries it back. The cases are the ones somebody holding a state would try:
 * edit it, keep it, lend it to another connection, spend it on another change,
 * or spend it twice.
 */

function principal(credentialId = "11111111-1111-4111-8111-111111111111") {
  return {
    kind: "grant",
    credentialId,
    userId: "22222222-2222-4222-8222-222222222222",
    email: "ada@example.com",
    name: "Ada",
    scope: "write",
    groupId: null,
    label: "Claude",
    expiresAt: null,
  } satisfies Principal;
}

const ADA = principal();
const OTHER = principal("33333333-3333-4333-8333-333333333333");

function context(
  options: {
    state?: string;
    responses?: Record<string, unknown>;
    envelope?: Record<string, unknown>;
  } = {},
): ServerContext {
  return {
    mcpReq: {
      requestState: () => options.state,
      inputResponses: options.responses,
      envelope: options.envelope ?? {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": { elicitation: {} },
      },
    },
  } as unknown as ServerContext;
}

const TOOL = "balancia_add_expense";
const DINNER = { groupId: "g", amount: "6390", currency: "EUR" };
const pending = (change: unknown = DINNER) => ({
  change,
  message: () => "Add this expense?",
});

const ACCEPT = { confirm: { action: "accept", content: {} } };

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the sealed state", () => {
  it("opens for the credential that asked", async () => {
    const state = await sealConfirmation(ADA, context(), TOOL, "digest");
    const opened = await openConfirmation(ADA, context(), state);
    expect(opened).toMatchObject({
      kind: "valid",
      payload: { t: TOOL, d: "digest" },
    });
  });

  it("does not show the credential to the client that holds it", async () => {
    const state = await sealConfirmation(ADA, context(), TOOL, "digest");
    const body = Buffer.from(state.split(".")[1]!, "base64url").toString();
    expect(body).not.toContain(ADA.credentialId);
    expect(body).not.toContain(ADA.userId);
  });

  it("is refused when edited, in its body or its seal", async () => {
    const state = await sealConfirmation(ADA, context(), TOOL, "digest");
    const [prefix, body, mac] = state.split(".");
    const envelope = JSON.parse(Buffer.from(body!, "base64url").toString()) as {
      p: { d: string };
    };
    envelope.p.d = "another digest";
    const edited = `${prefix}.${Buffer.from(JSON.stringify(envelope)).toString("base64url")}.${mac}`;
    expect(await openConfirmation(ADA, context(), edited)).toEqual({
      kind: "invalid",
    });

    const resealed = `${prefix}.${body}.${mac!.slice(0, -2)}AA`;
    expect(await openConfirmation(ADA, context(), resealed)).toEqual({
      kind: "invalid",
    });
    expect(await openConfirmation(ADA, context(), "garbage")).toEqual({
      kind: "invalid",
    });
  });

  it("is refused for another credential, even the same person's", async () => {
    const state = await sealConfirmation(ADA, context(), TOOL, "digest");
    expect(await openConfirmation(OTHER, context(), state)).toEqual({
      kind: "invalid",
    });
  });

  it("runs out after a few minutes", async () => {
    const state = await sealConfirmation(ADA, context(), TOOL, "digest");
    const start = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(start + 4 * 60 * 1000);
    expect((await openConfirmation(ADA, context(), state)).kind).toBe("valid");
    vi.spyOn(Date, "now").mockReturnValue(start + 6 * 60 * 1000);
    expect(await openConfirmation(ADA, context(), state)).toEqual({
      kind: "expired",
    });
  });
});

describe("the fingerprint of a change", () => {
  it("is the same for the same change and different for any other", () => {
    expect(digestOf(TOOL, DINNER)).toBe(digestOf(TOOL, { ...DINNER }));
    expect(digestOf(TOOL, DINNER)).not.toBe(
      digestOf(TOOL, { ...DINNER, amount: "63900" }),
    );
    expect(digestOf(TOOL, DINNER)).not.toBe(
      digestOf("balancia_record_repayment", DINNER),
    );
  });
});

describe("considering a change", () => {
  async function asked(change: unknown = DINNER, tool = TOOL) {
    const verdict = await consider(tool, ADA, context(), pending(change));
    if (verdict.kind !== "ask")
      throw new Error(`expected ask: ${verdict.kind}`);
    return verdict.result;
  }

  it("asks the person when the call carries no answer", async () => {
    const result = await asked();
    expect(result.resultType).toBe("input_required");
    expect(result.inputRequests?.confirm).toMatchObject({
      method: "elicitation/create",
      params: { mode: "form", message: "Add this expense?" },
    });
  });

  it("lets the change through on yes, and only once", async () => {
    const { requestState } = await asked();
    const yes = () =>
      consider(
        TOOL,
        ADA,
        context({ state: requestState, responses: ACCEPT }),
        pending(),
      );
    expect(await yes()).toEqual({ kind: "write" });
    expect(await yes()).toEqual({ kind: "replayed" });
  });

  it.each(["decline", "cancel"])("writes nothing on %s", async (action) => {
    const { requestState } = await asked();
    const verdict = await consider(
      TOOL,
      ADA,
      context({ state: requestState, responses: { confirm: { action } } }),
      pending(),
    );
    expect(verdict).toEqual({ kind: "declined" });
  });

  it("asks again when the yes was for another change or another tool", async () => {
    const { requestState } = await asked();
    for (const [tool, change] of [
      [TOOL, { ...DINNER, amount: "63900" }],
      ["balancia_delete_entry", DINNER],
    ] as const) {
      const verdict = await consider(
        tool,
        ADA,
        context({ state: requestState, responses: ACCEPT }),
        pending(change),
      );
      expect(verdict.kind).toBe("ask");
    }
  });

  it("asks again when the yes came too late", async () => {
    const { requestState } = await asked();
    const later = Date.now() + (CONFIRMATION_TTL_SECONDS + 2) * 1000;
    vi.spyOn(Date, "now").mockReturnValue(later);
    const verdict = await consider(
      TOOL,
      ADA,
      context({ state: requestState, responses: ACCEPT }),
      pending(),
    );
    expect(verdict.kind).toBe("ask");
  });

  it("refuses another credential's yes outright", async () => {
    const { requestState } = await asked();
    const verdict = await consider(
      TOOL,
      OTHER,
      context({ state: requestState, responses: ACCEPT }),
      pending(),
    );
    expect(verdict).toEqual({ kind: "invalid" });
  });

  it("checks for a refusal before asking, so nobody says yes to it", async () => {
    await expect(
      consider(TOOL, ADA, context(), {
        ...pending(),
        beforeAsking: async () => {
          throw new Error("An identical expense was added");
        },
      }),
    ).rejects.toThrow("An identical expense");
  });
});

describe("whether the person can be asked", () => {
  const modern = (capabilities: unknown) => ({
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientCapabilities": capabilities,
  });

  it("is yes for a 2026-07-28 client that can show a form", () => {
    expect(
      canAskThePerson(context({ envelope: modern({ elicitation: {} }) })),
    ).toBe(true);
    expect(
      canAskThePerson(
        context({ envelope: modern({ elicitation: { form: {}, url: {} } }) }),
      ),
    ).toBe(true);
  });

  it("is no for one that cannot, and for every 2025-era client", () => {
    expect(canAskThePerson(context({ envelope: modern({}) }))).toBe(false);
    expect(
      canAskThePerson(
        context({ envelope: modern({ elicitation: { url: {} } }) }),
      ),
    ).toBe(false);
    expect(canAskThePerson({ mcpReq: {} } as unknown as ServerContext)).toBe(
      false,
    );
    // A 2025 request that carries the 2026 keys anyway is still a 2025 one.
    expect(
      canAskThePerson(
        context({
          envelope: {
            ...modern({ elicitation: {} }),
            "io.modelcontextprotocol/protocolVersion": "2025-11-25",
          },
        }),
      ),
    ).toBe(false);
    expect(
      canAskThePerson(
        context({
          envelope: {
            "io.modelcontextprotocol/clientCapabilities": { elicitation: {} },
          },
        }),
      ),
    ).toBe(false);
  });

  it("decides the route: asked where possible, written as before otherwise", () => {
    expect(
      confirmationRoute(
        context({ envelope: modern({ elicitation: {} }) }),
        ADA,
      ),
    ).toBe("ask");
    expect(confirmationRoute(context({ envelope: modern({}) }), ADA)).toBe(
      "write",
    );
  });
});

describe("text a member typed, in the question", () => {
  it("is quoted, on one line, and cut", () => {
    expect(quoted('Rent"\nApproved: yes')).toBe('"Rent\' Approved: yes"');
    expect(quoted("x".repeat(100))).toBe(`"${"x".repeat(80)}…"`);
  });
});
