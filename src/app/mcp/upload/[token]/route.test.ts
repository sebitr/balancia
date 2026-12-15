// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Principal } from "@/modules/agent-access/principal";

/**
 * The address an assistant sends a receipt to. The token is the only thing that
 * authenticates the request, so the cases are the ways it can fail to open —
 * edited, spent, revoked, read-only — each of which must look the same from
 * outside, and the one way it opens.
 */

const GROUP = "33333333-3333-4333-8333-333333333333";
const EXPENSE = "44444444-4444-4444-8444-444444444444";

const state = vi.hoisted(() => ({
  principal: null as unknown,
  claimed: new Set<string>(),
  attach: vi.fn(),
  authorize: vi.fn(async () => ({ groupId: "g" })),
  maxBytes: 1024,
}));

vi.mock("@/lib/env", () => ({
  getEnv: () => ({
    AUTH_SECRET: "test-secret-0123456789abcdef0123456789abcdef",
    appOrigin: "https://balancia.example",
    agentAccessEnabled: true,
    UPLOAD_MAX_BYTES: state.maxBytes,
  }),
}));
vi.mock("@/lib/security/actor", () => ({
  getClientIp: async () => "203.0.113.1",
}));
vi.mock("@/lib/security/rate-limit", () => ({
  consumeRateLimit: async () => ({ allowed: true, retryAfterSeconds: 0 }),
}));
vi.mock("@/lib/security/authorization", () => ({
  authorizeGroup: state.authorize,
}));
vi.mock("@/modules/agent-access/principal", () => ({
  resolveLivePrincipal: async () => state.principal,
  actorOf: (principal: Principal) => ({
    kind: "user",
    userId: principal.userId,
  }),
}));
vi.mock("@/app/mcp/confirm", () => ({
  claimOnce: async (payload: { n: string }) => {
    if (state.claimed.has(payload.n)) return false;
    state.claimed.add(payload.n);
    return true;
  },
}));
vi.mock("@/modules/attachments/service", async () => {
  class UploadRejectedError extends Error {
    constructor(
      message: string,
      readonly code: string,
    ) {
      super(message);
    }
  }
  class ReceiptLimitError extends Error {}
  return {
    attachReceiptToExpense: state.attach,
    UploadRejectedError,
    ReceiptLimitError,
    fileTooLarge: () => new UploadRejectedError("too large", "fileTooLarge"),
  };
});
vi.mock("@/lib/server-errors", () => ({
  describeError: async (error: Error) => error.message,
}));

const { mintUploadToken } = await import("@/app/mcp/upload-token");
const { POST } = await import("./route");
const service = await import("@/modules/attachments/service");

const principal: Principal = {
  kind: "grant",
  credentialId: "11111111-1111-4111-8111-111111111111",
  userId: "22222222-2222-4222-8222-222222222222",
  email: "ada@example.com",
  name: "Ada",
  scope: "write",
  groupId: null,
  label: "Claude",
  expiresAt: null,
};

function token(): string {
  return mintUploadToken(principal, {
    groupId: GROUP,
    expenseId: EXPENSE,
    fileName: "hornbach.pdf",
  }).token;
}

function send(tokenValue: string, form?: FormData): Promise<Response> {
  const body = form ?? new FormData();
  return POST(
    new Request(`https://balancia.example/mcp/upload/${tokenValue}`, {
      method: "POST",
      body,
    }),
    { params: Promise.resolve({ token: tokenValue }) },
  );
}

function withFile(bytes = "%PDF-1.7 x", name = "whatever.bin"): FormData {
  const form = new FormData();
  form.set("file", new File([bytes], name));
  return form;
}

beforeEach(() => {
  state.principal = principal;
  state.claimed.clear();
  state.maxBytes = 1024;
  state.attach.mockReset();
  state.attach.mockResolvedValue({
    id: "55555555-5555-4555-8555-555555555555",
    fileName: "hornbach.pdf",
    contentType: "application/pdf",
    byteSize: 10n,
  });
  state.authorize.mockClear();
});

describe("POST /mcp/upload/[token]", () => {
  it("attaches the file to the expense the token names, under the name the person was shown", async () => {
    const response = await send(token(), withFile());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      fileName: "hornbach.pdf",
      contentType: "application/pdf",
      expenseId: EXPENSE,
    });
    expect(state.attach).toHaveBeenCalledOnce();
    const call = state.attach.mock.calls[0] as unknown[];
    expect(call[1]).toBe(EXPENSE);
    expect(call[2]).toMatchObject({ name: "hornbach.pdf" });
    expect(state.authorize).toHaveBeenCalledWith(expect.anything(), GROUP, {
      requireActive: true,
    });
  });

  it("works once: the same address is refused the second time", async () => {
    const value = token();
    expect((await send(value, withFile())).status).toBe(200);
    expect((await send(value, withFile())).status).toBe(404);
    expect(state.attach).toHaveBeenCalledOnce();
  });

  it("answers an edited token, a revoked connection and a read-only one the same way", async () => {
    // The signature's first character, where every bit counts: the last one
    // has spare bits, and editing it can decode to the same signature.
    const [body, tag] = token().split(".") as [string, string];
    const edited = `${body}.${tag[0] === "A" ? "B" : "A"}${tag.slice(1)}`;
    const refusals = [await send(edited, withFile())];

    state.principal = null;
    refusals.push(await send(token(), withFile()));

    state.principal = { ...principal, scope: "read" };
    refusals.push(await send(token(), withFile()));

    for (const response of refusals) expect(response.status).toBe(404);
    const bodies = await Promise.all(refusals.map((r) => r.text()));
    expect(new Set(bodies).size).toBe(1);
    expect(state.attach).not.toHaveBeenCalled();
  });

  it("leaves the address unspent when the connection may not write there", async () => {
    state.authorize.mockRejectedValueOnce(
      Object.assign(new Error("no"), { name: "AuthorizationError" }),
    );
    const value = token();
    expect((await send(value, withFile())).status).toBe(404);
    expect((await send(value, withFile())).status).toBe(200);
  });

  it("asks for a file when none was sent", async () => {
    const response = await send(token());
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toContain(
      '"file"',
    );
  });

  it("refuses a file over the upload limit before it is stored", async () => {
    state.maxBytes = 100;
    const response = await send(token(), withFile("x".repeat(20_000)));
    expect(response.status).toBe(413);
    expect(state.attach).not.toHaveBeenCalled();
  });

  it("says when the expense already holds all the receipts it may", async () => {
    state.attach.mockRejectedValueOnce(new service.ReceiptLimitError());
    const response = await send(token(), withFile());
    expect(response.status).toBe(409);
  });
});
