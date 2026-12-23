import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { resetEnvCache } from "@/lib/env";
import { MAILED_LINK_COOKIE_NAME } from "@/modules/auth/mailed-link";
import { requestEmailChange } from "@/modules/auth/service";
import {
  createSession,
  resolveSession,
  SESSION_COOKIE_NAME,
} from "@/modules/auth/sessions";
import { createTestUser } from "../helpers/factories";

/**
 * Opening the link that moves an account to a new address.
 *
 * Whoever reads the new inbox need not be who asked: an address is typed, and
 * a typed address can be somebody else's. So the link asks before it does
 * anything, except in a browser already signed in to the account that wants
 * to move. What the change itself does is `account-email.test.ts`'s.
 */

const sent = vi.hoisted(() => [] as { to: string; text: string }[]);

vi.mock("@/modules/auth/mailer", () => ({
  sendMail: vi.fn(async (message: (typeof sent)[number]) => {
    sent.push(message);
  }),
}));

/** One browser's cookie jar, as in `verify-email.test.ts`. */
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
  headers: async () =>
    new Headers({ "user-agent": "vitest", "accept-language": "en" }),
}));

const { GET, POST } = await import("@/app/confirm-email/route");

beforeEach(() => {
  sent.length = 0;
  browser.jar.clear();
  process.env.SMTP_HOST = "smtp.example.test";
  process.env.SMTP_FROM = "balancia@example.test";
  resetEnvCache();
});

afterEach(() => {
  delete process.env.SMTP_HOST;
  delete process.env.SMTP_FROM;
  resetEnvCache();
});

function landing(response: Response): string {
  expect(response.status).toBe(303);
  const location = new URL(response.headers.get("location") ?? "/", "http://x");
  return `${location.pathname}${location.search}`;
}

const open = async (token: string) =>
  landing(
    await GET(
      new Request(`http://localhost:3000/confirm-email?token=${token}`),
    ),
  );

const press = async (token: string) =>
  landing(
    await POST(
      new Request("http://localhost:3000/confirm-email", {
        method: "POST",
        body: new URLSearchParams({ token }),
      }),
    ),
  );

/** An account that has asked to move, and the token mailed to where it asked. */
async function moving() {
  const { userId } = await createTestUser();
  const target = `moved-${randomUUID()}@example.test`;
  await requestEmailChange(userId, target);
  const mail = sent.findLast((message) => message.to === target)!;
  const token = /[?&]token=([A-Za-z0-9_-]+)/.exec(mail.text)![1]!;
  return { userId, target, token };
}

async function addressOf(userId: string): Promise<string> {
  const [row] = await getDb()
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, userId));
  return row!.email;
}

async function signInHere(userId: string): Promise<string> {
  const session = await createSession(userId);
  browser.jar.set(SESSION_COOKIE_NAME, session.token);
  return session.token;
}

describe("opening the link", () => {
  it("asks first in a browser nobody is signed in to, and changes nothing", async () => {
    const { userId, target, token } = await moving();
    const before = await addressOf(userId);
    const elsewhere = await createSession(userId);

    expect(await open(token)).toBe("/confirm-email/confirm");
    expect(await open(token)).toBe("/confirm-email/confirm");

    expect(await addressOf(userId)).toBe(before);
    expect(before).not.toBe(target);
    expect(await resolveSession(elsewhere.token)).not.toBeNull();
    expect(browser.jar.get(MAILED_LINK_COOKIE_NAME)).toBe(token);
  });

  it("asks first in a browser signed in to a different account", async () => {
    const { userId, target, token } = await moving();
    await signInHere((await createTestUser()).userId);

    expect(await open(token)).toBe("/confirm-email/confirm");

    expect(await addressOf(userId)).not.toBe(target);
  });

  it("finishes at once in a browser signed in to the account that asked", async () => {
    const { userId, target, token } = await moving();
    const here = await signInHere(userId);

    // Every session ends with the change, this one included.
    expect(await open(token)).toBe("/sign-in?emailChange=changed");

    expect(await addressOf(userId)).toBe(target);
    expect(await resolveSession(here)).toBeNull();
  });

  it("says a dead link is dead without asking anything", async () => {
    expect(await open("not-a-token")).toBe("/sign-in?emailChange=invalid");
    expect(await open("")).toBe("/sign-in?emailChange=invalid");

    await signInHere((await createTestUser()).userId);
    expect(await open("a".repeat(43))).toBe(
      "/settings/account?emailChange=invalid",
    );
  });
});

describe("pressing the button", () => {
  it("moves the account, and signs nobody in", async () => {
    const { userId, target, token } = await moving();
    await open(token);

    expect(await press(token)).toBe("/sign-in?emailChange=changed");

    expect(await addressOf(userId)).toBe(target);
    expect(browser.jar.has(SESSION_COOKIE_NAME)).toBe(false);
    expect(browser.jar.has(MAILED_LINK_COOKIE_NAME)).toBe(false);
  });

  it("answers a second press like the first, even when both arrive at once", async () => {
    const { token } = await moving();

    const pressed = await Promise.all([press(token), press(token)]);
    pressed.push(await press(token));

    expect(pressed).toEqual([
      "/sign-in?emailChange=changed",
      "/sign-in?emailChange=changed",
      "/sign-in?emailChange=changed",
    ]);
  });

  it("does not call a link good because a later one worked", async () => {
    const { userId, token } = await moving();
    const later = `later-${randomUUID()}@example.test`;
    await requestEmailChange(userId, later);
    const live = /[?&]token=([A-Za-z0-9_-]+)/.exec(sent.at(-1)!.text)![1]!;
    expect(await press(live)).toBe("/sign-in?emailChange=changed");

    expect(await press(token)).toBe("/sign-in?emailChange=invalid");
    expect(await addressOf(userId)).toBe(later);
  });

  it("says so when the address was taken in the meantime", async () => {
    const { target, token } = await moving();
    await getDb().insert(users).values({ email: target, name: "Quicker" });

    expect(await press(token)).toBe("/sign-in?emailChange=taken");
  });
});
