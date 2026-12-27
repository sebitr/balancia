import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetEnvCache } from "@/lib/env";
import { hashPassword } from "@/modules/auth/passwords";
import { changePassword, getLinkedAppleIdentity } from "@/modules/auth/service";
import {
  createSession,
  revokeAllSessionsForUser,
  revokeSession,
  SESSION_COOKIE_NAME,
} from "@/modules/auth/sessions";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { createTestUser } from "../helpers/factories";

/**
 * Linking Apple from the Security screen, through the two routes that do it.
 *
 * The callback cannot see the session cookie, so who is linking travels in a
 * signed one. That made the cookie a credential of its own: kept by somebody
 * who had the account's session for a minute, it went on linking their Apple
 * account after the owner had taken the account back. It is only as good as
 * the session it was made from now, and that is what this file checks.
 */

const browser = vi.hoisted(() => {
  const jar = new Map<string, string>();
  return {
    jar,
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
  headers: async () => new Headers({ "user-agent": "vitest" }),
}));

/** Apple itself: everything past the exchange of the code is real. */
const apple = vi.hoisted(() => ({ subject: "" }));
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
    email: "holder@example.test",
    emailVerified: true,
    isPrivateEmail: false,
  }),
}));

const { GET: start } = await import("@/app/api/auth/apple/start/route");
const { POST: callback } = await import("@/app/api/auth/apple/callback/route");

const PASSWORD = "quiet-lantern-drifts-42";

beforeEach(() => {
  browser.jar.clear();
  apple.subject = `001234.${randomUUID()}.0000`;
});

afterEach(() => {
  resetEnvCache();
});

/** Presses "Link Apple" while signed in; what Apple would be asked to return. */
async function beginLink(sessionToken: string): Promise<string> {
  browser.jar.set(SESSION_COOKIE_NAME, sessionToken);
  const response = await start(
    new Request("http://localhost/api/auth/apple/start"),
  );
  // The callback is a cross-site POST, which the session cookie sits out.
  browser.jar.delete(SESSION_COOKIE_NAME);
  return new URL(response.headers.get("location")!).searchParams.get("state")!;
}

async function comeBack(state: string): Promise<URL> {
  const response = await callback(
    new Request("http://localhost:3000/api/auth/apple/callback", {
      method: "POST",
      body: new URLSearchParams({ state, code: "a-code" }),
    }),
  );
  return new URL(response.headers.get("location")!);
}

describe("linking an Apple account", () => {
  it("links it to the account whose session asked", async () => {
    const user = await createTestUser();
    const session = await createSession(user.userId);

    const landed = await comeBack(await beginLink(session.token));

    expect(landed.pathname).toBe("/settings/security");
    expect(landed.searchParams.get("linked")).toBe("apple");
    expect(await getLinkedAppleIdentity(user.userId)).not.toBeNull();
  });

  it.each([
    [
      "the account was taken back",
      async (userId: string) => {
        await revokeAllSessionsForUser(userId);
      },
    ],
    [
      "that session signed out",
      async (_userId: string, token: string) => {
        await revokeSession(token);
      },
    ],
    [
      "the owner changed the password",
      async (userId: string) => {
        await changePassword(userId, PASSWORD, "a-brand-new-password");
      },
    ],
    [
      "the account was disabled",
      async (userId: string) => {
        await getDb()
          .update(users)
          .set({ disabledAt: new Date() })
          .where(eq(users.id, userId));
      },
    ],
  ])("links nothing once %s", async (_what, happens) => {
    const user = await createTestUser();
    await getDb()
      .update(users)
      .set({ passwordHash: await hashPassword(PASSWORD) })
      .where(eq(users.id, user.userId));
    const session = await createSession(user.userId);
    const state = await beginLink(session.token);

    await happens(user.userId, session.token);
    const landed = await comeBack(state);

    expect(landed.pathname).toBe("/sign-in");
    expect(landed.searchParams.get("error")).toBe("appleExpired");
    expect(await getLinkedAppleIdentity(user.userId)).toBeNull();
  });
});

describe("where signing in with Apple goes", () => {
  /** Presses "Sign in with Apple", from a sign-in page opened with `next`. */
  async function begin(next: string): Promise<string> {
    const address = new URL("http://localhost:3000/api/auth/apple/start");
    address.searchParams.set("next", next);
    const response = await start(new Request(address));
    return new URL(response.headers.get("location")!).searchParams.get(
      "state",
    )!;
  }

  const TO_THE_APP = "/sign-in/app?challenge=abc&state=def";

  it("is back to the screen that signs the iPhone app in", async () => {
    const landed = await comeBack(await begin(TO_THE_APP));
    expect(landed.pathname + landed.search).toBe(TO_THE_APP);
  });

  it("is nowhere else an address asks for", async () => {
    const landed = await comeBack(await begin("https://evil.example/x"));
    expect(landed.href).toBe("http://localhost:3000/dashboard");
  });

  it("is kept for another try when Apple's answer is no good", async () => {
    await begin(TO_THE_APP);
    const landed = await comeBack("another-state");
    expect(landed.pathname).toBe("/sign-in");
    expect(landed.searchParams.get("error")).toBe("appleExpired");
    expect(landed.searchParams.get("next")).toBe(TO_THE_APP);
  });
});

describe("a name Apple's form carries", () => {
  it("loses a NUL character rather than failing the sign-up", async () => {
    const response = await start(
      new Request("http://localhost/api/auth/apple/start"),
    );
    const state = new URL(response.headers.get("location")!).searchParams.get(
      "state",
    )!;

    const answer = await callback(
      new Request("http://localhost:3000/api/auth/apple/callback", {
        method: "POST",
        body: new URLSearchParams({
          state,
          code: "a-code",
          user: JSON.stringify({
            name: { firstName: `A${String.fromCharCode(0)}da` },
          }),
        }),
      }),
    );

    const landed = new URL(answer.headers.get("location")!);
    expect(landed.searchParams.get("error")).toBeNull();
    const [row] = await getDb()
      .select({ name: users.name })
      .from(users)
      .where(eq(users.email, "holder@example.test"));
    expect(row?.name).toBe("Ada");
  });
});
