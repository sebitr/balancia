import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import { pushSubscriptions } from "@/lib/db/schema";
import { createTestUser } from "../helpers/factories";

/**
 * Whether the server still holds this browser's push subscription, which is
 * what lets the switch say "off" after a password reset forgot the device.
 */

const actor = vi.hoisted(() => ({ user: null as { userId: string } | null }));
vi.mock("@/lib/security/actor", () => ({
  getCurrentUser: async () => actor.user,
}));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));

const { POST } = await import("@/app/api/push/subscriptions/known/route");

const ask = (body: unknown) =>
  POST(
    new Request("http://localhost:3000/api/push/subscriptions/known", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  );

let endpoint: string;

beforeEach(async () => {
  const owner = await createTestUser();
  endpoint = `https://push.example.test/${randomUUID()}`;
  await getDb()
    .insert(pushSubscriptions)
    .values({ userId: owner.userId, endpoint, p256dh: "key", auth: "auth" });
  actor.user = owner;
});

describe("asking whether a device is known", () => {
  it("says yes for the account's own", async () => {
    expect(await (await ask({ endpoint })).json()).toEqual({ known: true });
  });

  it("says no for one it does not hold", async () => {
    const answer = await ask({ endpoint: `${endpoint}-gone` });
    expect(await answer.json()).toEqual({ known: false });
  });

  it("says no for somebody else's, as for one that does not exist", async () => {
    actor.user = await createTestUser();
    expect(await (await ask({ endpoint })).json()).toEqual({ known: false });
  });

  it("answers nobody who is signed out", async () => {
    actor.user = null;
    expect((await ask({ endpoint })).status).toBe(401);
  });

  it("refuses a body with no endpoint", async () => {
    expect((await ask({})).status).toBe(400);
  });
});
