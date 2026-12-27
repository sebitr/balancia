import { createHash, randomBytes, randomUUID } from "node:crypto";
import { count, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import { appSignInCodes, sessions, users } from "@/lib/db/schema";
import {
  issueAppSignInCode,
  parseAppSignInRequest,
  pruneAppSignInCodes,
  signInWithAppCode,
} from "@/modules/auth/app-sign-in";
import {
  createSession,
  resolveSession,
  revokeAllSessionsForUser,
  revokeSession,
  SESSION_COOKIE_NAME,
} from "@/modules/auth/sessions";
import { createTestUser } from "../helpers/factories";
import { englishTranslations } from "../helpers/mobile";

/**
 * Signing the iPhone app in through the browser, by the two routes that do it.
 *
 * The code crosses a custom URL scheme, which any app on the phone may claim,
 * so most of this is about what somebody holding the code and nothing else can
 * do with it: nothing, and only once.
 */

const browser = vi.hoisted(() => {
  const jar = new Map<string, string>();
  return {
    jar,
    store: {
      get: (name: string) =>
        jar.has(name) ? { name, value: jar.get(name)! } : undefined,
      set: (name: string, value: string) => void jar.set(name, value),
      delete: (name: string) => void jar.delete(name),
    },
  };
});

vi.mock("next/headers", () => ({
  cookies: async () => browser.store,
  headers: async () => new Headers({ "user-agent": "vitest" }),
}));
vi.mock("next-intl/server", () => ({
  getLocale: async () => "en",
  getRequestConfig: (config: unknown) => config,
  getTranslations: englishTranslations,
}));

const { POST: decide } =
  await import("@/app/(auth)/sign-in/app/decision/route");
const { POST: signIn } = await import("@/app/api/auth/session/route");

const STATE = "a-state-the-app-made-up";

function secret() {
  const verifier = randomBytes(32).toString("base64url");
  return {
    verifier,
    challenge: createHash("sha256").update(verifier).digest("base64url"),
  };
}

beforeEach(() => browser.jar.clear());

/** Somebody signed in in the browser sheet. */
async function signedIn() {
  const user = await createTestUser();
  const session = await createSession(user.userId, { locale: null });
  browser.jar.set(SESSION_COOKIE_NAME, session.token);
  return { user, session };
}

async function press(fields: Record<string, string>) {
  const response = await decide(
    new Request("http://localhost/sign-in/app/decision", {
      method: "POST",
      body: new URLSearchParams(fields),
    }),
  );
  const link = /href="([^"]+)"/.exec(await response.text())?.[1];
  return {
    response,
    sentTo: link ? new URL(link.replaceAll("&amp;", "&")) : null,
  };
}

function redeem(body: object) {
  return signIn(
    new Request("http://localhost/api/auth/session", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  );
}

describe("the trip", () => {
  it("ends with a session of the app's own", async () => {
    const { user, session } = await signedIn();
    const { verifier, challenge } = secret();

    const { response, sentTo } = await press({
      challenge,
      state: STATE,
      account: user.userId,
      decision: "allow",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(sentTo?.protocol).toBe("balancia:");
    expect(sentTo?.host).toBe("signed-in");
    expect(sentTo?.searchParams.get("state")).toBe(STATE);

    // The app has a cookie jar of its own.
    browser.jar.clear();
    const answer = await redeem({
      appCode: sentTo!.searchParams.get("code"),
      verifier,
    });
    expect(answer.status).toBe(200);
    expect((await answer.json()).user.email).toBe(user.email);

    const own = browser.jar.get(SESSION_COOKIE_NAME)!;
    expect(own).not.toBe(session.token);

    // Signing out of one leaves the other alone.
    await revokeSession(session.token);
    expect((await resolveSession(own))?.userId).toBe(user.userId);
  });

  it("goes back empty-handed when the answer is no", async () => {
    const { user } = await signedIn();
    const { sentTo } = await press({
      challenge: secret().challenge,
      state: STATE,
      account: user.userId,
      decision: "deny",
    });
    expect(sentTo?.searchParams.get("error")).toBe("denied");
    expect(sentTo?.searchParams.get("code")).toBeNull();
    expect(await codes()).toBe(0);
  });
});

describe("the button", () => {
  it.each([
    ["signed out", { signOut: true }, {}],
    ["showing another account", {}, { account: randomUUID() }],
    ["with a challenge that is not one", {}, { challenge: "short" }],
    ["with a state that could be markup", {}, { state: '"><script>' }],
  ])("makes no code %s", async (_name, how: { signOut?: boolean }, changed) => {
    const { user } = await signedIn();
    if (how.signOut) browser.jar.clear();
    const { response, sentTo } = await press({
      challenge: secret().challenge,
      state: STATE,
      account: user.userId,
      decision: "allow",
      ...changed,
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/sign-in/app");
    expect(sentTo).toBeNull();
    expect(await codes()).toBe(0);
  });
});

describe("the code", () => {
  async function issued(now?: Date) {
    const { user, session } = await signedIn();
    const { verifier, challenge } = secret();
    const appCode = await issueAppSignInCode(
      { userId: user.userId, sessionId: session.sessionId },
      challenge,
      { now },
    );
    browser.jar.clear();
    return { user, session, challenge, proof: { appCode, verifier } };
  }

  it("is not kept as itself", async () => {
    const { proof } = await issued();
    const [row] = await getDb().select().from(appSignInCodes);
    expect(JSON.stringify(row)).not.toContain(proof.appCode);
    expect(JSON.stringify(row)).not.toContain(proof.verifier);
  });

  it("works once, however many ask at the same moment", async () => {
    const { proof } = await issued();
    const answers = await Promise.all([1, 2, 3].map(() => redeem(proof)));
    expect(answers.map((answer) => answer.status).sort()).toEqual([
      200, 401, 401,
    ]);
  });

  it("is spent by a wrong secret", async () => {
    const { proof } = await issued();
    const wrong = await redeem({ ...proof, verifier: secret().verifier });
    expect(wrong.status).toBe(401);
    expect(browser.jar.has(SESSION_COOKIE_NAME)).toBe(false);
    expect((await redeem(proof)).status).toBe(401);
  });

  it("lapses in two minutes", async () => {
    const start = new Date();
    const { proof } = await issued(start);
    await expect(
      signInWithAppCode(
        proof,
        { locale: null },
        { now: new Date(start.getTime() + 2 * 60 * 1000) },
      ),
    ).rejects.toThrow("expired");
  });

  it("dies with the browser session that approved it", async () => {
    const { user, proof } = await issued();
    await revokeAllSessionsForUser(user.userId);
    expect((await redeem(proof)).status).toBe(401);
  });

  it("does not sign in to a disabled account", async () => {
    const { user, proof } = await issued();
    await getDb()
      .update(users)
      .set({ disabledAt: new Date() })
      .where(eq(users.id, user.userId));
    expect((await redeem(proof)).status).toBe(401);
  });

  it("replaces the one before it", async () => {
    const { user, session, proof } = await issued();
    const again = secret();
    const appCode = await issueAppSignInCode(
      { userId: user.userId, sessionId: session.sessionId },
      again.challenge,
    );
    expect(await codes()).toBe(1);
    expect((await redeem(proof)).status).toBe(401);
    expect((await redeem({ appCode, verifier: again.verifier })).status).toBe(
      200,
    );
  });

  it("is swept away once it has lapsed", async () => {
    await issued(new Date(Date.now() - 3 * 60 * 1000));
    expect(await pruneAppSignInCodes()).toBe(1);
    await issued();
    expect(await pruneAppSignInCodes()).toBe(0);
  });

  it("says nothing about which session it came from", async () => {
    expect(await getDb().select().from(sessions)).toHaveLength(0);
    const answer = await redeem({
      appCode: randomBytes(32).toString("base64url"),
      verifier: secret().verifier,
    });
    expect(answer.status).toBe(401);
    expect(await answer.json()).toEqual({
      error: "That sign-in has expired. Start again from the app.",
    });
  });
});

describe("the request", () => {
  it("is refused when a parameter is repeated", () => {
    const { challenge } = secret();
    expect(parseAppSignInRequest({ challenge, state: STATE })).not.toBeNull();
    expect(
      parseAppSignInRequest({ challenge, state: [STATE, STATE] }),
    ).toBeNull();
  });
});

async function codes(): Promise<number> {
  const [row] = await getDb().select({ n: count() }).from(appSignInCodes);
  return row.n;
}
