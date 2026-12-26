// @vitest-environment node
import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import messages from "../../../messages/en.json";

/**
 * The routes that catch their own errors, asked to take a NUL character.
 *
 * Each reaches the database with text from the request and answers its own
 * failures, so none of them is covered by `mobileApiError` having learnt the
 * refusal. What must hold is a 400, and nothing logged as a fault.
 */

const mocks = vi.hoisted(() => {
  const refused = () =>
    Promise.reject(new Error("Failed query", { cause: { code: "22021" } }));
  return {
    refused,
    error: vi.fn(),
    hasSubscription: vi.fn(refused),
    deleteSubscription: vi.fn(refused),
  };
});

vi.mock("@/lib/logger", () => ({
  logger: { error: mocks.error, info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: keyof typeof messages) => {
    const entries = messages[namespace] as Record<string, string>;
    return (key: string) => entries[key] ?? key;
  },
  getRequestConfig: (create: unknown) => create,
}));
vi.mock("@/lib/security/actor", () => {
  const user = { kind: "user", userId: "3f1e5f7a-5f5e-4f6a-9b0e-1c2d3e4f5a6b" };
  return {
    getCurrentUser: async () => user,
    getCurrentActor: async () => user,
    getClientIp: async () => "127.0.0.1",
  };
});
vi.mock("@/lib/security/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  consumeRateLimit: async () => ({ allowed: true }),
}));
vi.mock("@/lib/security/authorization", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  authorizeGroup: async () => ({}),
}));
vi.mock("@/modules/expenses/transactions", () => ({
  loadTransactionPage: mocks.refused,
  countTransactions: mocks.refused,
}));
vi.mock("@/modules/auth/webauthn", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  finishPasskeyAuthentication: mocks.refused,
}));
vi.mock("@/modules/notifications/subscriptions", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  hasSubscription: mocks.hasSubscription,
  deleteSubscription: mocks.deleteSubscription,
}));

const transactions =
  await import("@/app/api/groups/[groupId]/transactions/route");
const authenticate = await import("@/app/api/auth/passkey/authenticate/route");
const subscriptions = await import("@/app/api/push/subscriptions/route");
const known = await import("@/app/api/push/subscriptions/known/route");

const NUL = String.fromCharCode(0);

function send(method: string, body: unknown): Request {
  return new Request("http://localhost/api/whatever", {
    method,
    body: JSON.stringify(body),
  });
}

describe("a NUL character sent to a route with its own catch", () => {
  it.each(["q=a%00b", "cat=a%00b", "q=a%00b&count="])(
    "is 400 from a group's transactions, asked %s",
    async (query) => {
      const response = await transactions.GET(
        new Request(`http://localhost/api/whatever?${query}`),
        { params: Promise.resolve({ groupId: randomUUID() }) } as never,
      );

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "unsavableText" });
      expect(mocks.error).not.toHaveBeenCalled();
    },
  );

  it("is 400 from a passkey sign-in", async () => {
    const response = await authenticate.POST(
      send("POST", { response: { id: `a${NUL}` } }),
    );

    expect(response.status).toBe(400);
    expect(mocks.error).not.toHaveBeenCalled();
  });

  it.each([
    ["asking about", () => known.POST, "POST"],
    ["removing", () => subscriptions.DELETE, "DELETE"],
  ] as const)(
    "is 400 from %s a push subscription, without a query",
    async (_, handler, method) => {
      const response = await handler()(
        send(method, { endpoint: `https://push.test/a${NUL}` }),
      );

      expect(response.status).toBe(400);
      expect(mocks.hasSubscription).not.toHaveBeenCalled();
      expect(mocks.deleteSubscription).not.toHaveBeenCalled();
    },
  );

  it("is refused by the schema a new subscription is read with", async () => {
    const { subscriptionInputSchema } =
      await import("@/modules/notifications/subscriptions");
    const parsed = subscriptionInputSchema.safeParse({
      endpoint: `https://push.test/a${NUL}`,
      keys: { p256dh: "a".repeat(87), auth: "a".repeat(22) },
    });

    expect(parsed.success).toBe(false);
  });
});
