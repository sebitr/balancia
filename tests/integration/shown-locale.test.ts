import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { createSession, SESSION_COOKIE_NAME } from "@/modules/auth/sessions";
import { createTestUser } from "../helpers/factories";

/**
 * The language the app was last shown in, noted at every sign-in.
 *
 * Most people never open the language list: their browser asks for French and
 * French is what they read. A push or an email is written with no browser to
 * ask, so the answer has to have been kept, and kept apart from a choice.
 */

const browser = vi.hoisted(() => {
  const jar = new Map<string, string>();
  return {
    jar,
    language: "en",
    store: {
      get: (name: string) =>
        jar.has(name) ? { name, value: jar.get(name)! } : undefined,
      set: (name: string, value: string, options?: { maxAge?: number }) => {
        if (value === "" || options?.maxAge === 0) jar.delete(name);
        else jar.set(name, value);
      },
      delete: (name: string) => {
        jar.delete(name);
      },
    },
  };
});

vi.mock("next/headers", () => ({
  cookies: async () => browser.store,
  headers: async () =>
    new Headers({
      "user-agent": "vitest",
      "accept-language": browser.language,
    }),
}));

const apple = vi.hoisted(() => ({ subject: "", email: "" }));
vi.mock("@/modules/auth/apple", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/auth/apple")>()),
  getAppleConfig: () => ({
    clientId: "app.example",
    teamId: "TEAM",
    keyId: "KEY",
    privateKey: "unused",
    redirectUri: "http://localhost:3000/api/auth/apple/callback",
  }),
  completeAuthorization: async () => ({
    subject: apple.subject,
    email: apple.email,
    emailVerified: true,
    isPrivateEmail: false,
  }),
}));

const { POST: signIn } = await import("@/app/api/auth/session/route");
const { GET: startApple } = await import("@/app/api/auth/apple/start/route");
const { POST: appleCallback } =
  await import("@/app/api/auth/apple/callback/route");
const { registerUser } = await import("@/modules/auth/service");

const PASSWORD = "quiet-lantern-drifts-42";

beforeEach(() => {
  browser.jar.clear();
  browser.language = "en";
});

async function languagesOf(email: string) {
  const [row] = await getDb()
    .select({
      chosen: users.locale,
      lastShown: users.lastShownLocale,
      firstSessionAt: users.firstSessionAt,
    })
    .from(users)
    .where(eq(users.email, email));
  return row!;
}

describe("a new session", () => {
  it("notes the language, and leaves the choice to the reader", async () => {
    const user = await createTestUser();
    await createSession(user.userId, { locale: "fr" });
    const first = await languagesOf(user.email);
    expect(first).toMatchObject({ chosen: null, lastShown: "fr" });

    await createSession(user.userId, { locale: "de" });
    // The day they first got in does not move with it.
    expect(await languagesOf(user.email)).toEqual({
      ...first,
      lastShown: "de",
    });
  });

  it.each([["it"], ["<b>"], [null]])(
    "keeps what it had when told %s",
    async (locale) => {
      const user = await createTestUser();
      await createSession(user.userId, { locale: "fr" });
      await createSession(user.userId, { locale });
      expect((await languagesOf(user.email)).lastShown).toBe("fr");
    },
  );
});

describe("the ways in", () => {
  it("signing up, then in again from a device in another language", async () => {
    const email = `${randomUUID()}@example.test`;
    await registerUser(
      { name: "Ada", email, password: PASSWORD },
      { locale: "fr" },
    );
    expect(await languagesOf(email)).toMatchObject({
      chosen: null,
      lastShown: "fr",
    });

    browser.language = "de-CH,de;q=0.9,en;q=0.5";
    const response = await signIn(
      new Request("http://localhost/api/auth/session", {
        method: "POST",
        body: JSON.stringify({ email, password: PASSWORD }),
      }),
    );
    expect(response.status).toBe(200);
    expect(await languagesOf(email)).toMatchObject({
      chosen: null,
      lastShown: "de",
    });
  });

  it("Apple, whose answer comes back without the language cookie", async () => {
    apple.subject = `001234.${randomUUID()}.0000`;
    apple.email = `${randomUUID()}@example.test`;
    browser.jar.set("balancia_locale", "fr");
    const started = await startApple(
      new Request("http://localhost/api/auth/apple/start"),
    );
    const state = new URL(started.headers.get("location")!).searchParams.get(
      "state",
    )!;
    // A cross-site POST, which every Lax cookie sits out.
    browser.jar.delete("balancia_locale");

    await appleCallback(
      new Request("http://localhost:3000/api/auth/apple/callback", {
        method: "POST",
        body: new URLSearchParams({ state, code: "a-code" }),
      }),
    );
    expect(browser.jar.has(SESSION_COOKIE_NAME)).toBe(true);
    expect((await languagesOf(apple.email)).lastShown).toBe("fr");
  });
});
