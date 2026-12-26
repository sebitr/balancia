import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { getDb, getPool } from "@/lib/db/client";
import { passkeys, sessions, users } from "@/lib/db/schema";
import { resetEnvCache } from "@/lib/env";
import {
  AuthError,
  registerUser,
  requestPasswordReset,
  resetPassword,
  signInWithPassword,
} from "@/modules/auth/service";
import { createSession, pruneSessions } from "@/modules/auth/sessions";
import { startCodeSignup, verifySignupCode } from "@/modules/auth/signup";
import { createTestUser } from "../helpers/factories";

/**
 * A second signup at an address that was begun and never proved.
 *
 * Both paths that mail the address write the user row first, so "Send another
 * code" and "try again tomorrow" used to be answered with `emailTaken` — the
 * wrong sentence for the person who typed the address twice, and a door with
 * no way through for the one who closed the tab. The row is reclaimed instead,
 * on the same terms the sweep uses to decide nothing ever got into it.
 */

const sent: { to: string; subject: string; text: string }[] = [];

vi.mock("@/modules/auth/mailer", () => ({
  sendMail: vi.fn(async (message: (typeof sent)[number]) => {
    sent.push(message);
  }),
}));

/**
 * Two places a request can be stopped part-way, so that an overlap is
 * arranged rather than left to timing: just before a session is written, and
 * just after a password has been checked. Each holds the first caller only.
 */
const hold = vi.hoisted(() => ({
  beforeSession: null as (() => Promise<void>) | null,
  afterPassword: null as (() => Promise<void>) | null,
}));

vi.mock("@/modules/auth/sessions", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/modules/auth/sessions")>();
  return {
    ...actual,
    createSession: async (
      ...args: Parameters<typeof actual.createSession>
    ): ReturnType<typeof actual.createSession> => {
      const wait = hold.beforeSession;
      hold.beforeSession = null;
      await wait?.();
      return actual.createSession(...args);
    },
  };
});

vi.mock("@/modules/auth/passwords", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/modules/auth/passwords")>();
  return {
    ...actual,
    verifyPassword: async (
      ...args: Parameters<typeof actual.verifyPassword>
    ): ReturnType<typeof actual.verifyPassword> => {
      const matches = await actual.verifyPassword(...args);
      const wait = hold.afterPassword;
      hold.afterPassword = null;
      await wait?.();
      return matches;
    },
  };
});

const PASSWORD = "orchid-lantern-42";
const ANOTHER_PASSWORD = "velvet-harbour-77";
const DAY = 24 * 60 * 60 * 1000;

function withSmtp(enabled: boolean): void {
  if (enabled) {
    process.env.SMTP_HOST = "localhost";
    process.env.SMTP_PORT = "1025";
    process.env.SMTP_FROM = "balancia@example.test";
  } else {
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_PORT;
    delete process.env.SMTP_FROM;
  }
  resetEnvCache();
}

beforeEach(async () => {
  sent.length = 0;
  withSmtp(true);
  // Whoever set the instance up. Without them the first signup of each test
  // would be the first account, which the database makes the administrator —
  // and an administrator's row is never reclaimed.
  await createTestUser({ name: "Operator" });
});

afterEach(() => {
  hold.beforeSession = null;
  hold.afterPassword = null;
  withSmtp(false);
});

async function rowsFor(email: string) {
  return getDb()
    .select({
      id: users.id,
      name: users.name,
      passwordHash: users.passwordHash,
      emailVerifiedAt: users.emailVerifiedAt,
    })
    .from(users)
    .where(eq(sql`lower(${users.email})`, email.toLowerCase()));
}

describe("a second code signup at an unproved address", () => {
  it("mails a fresh code to the same row instead of refusing", async () => {
    const email = `resend-${Date.now()}@example.test`;

    const first = await startCodeSignup({ email, name: "First try" });
    const second = await startCodeSignup({ email, name: "Second try" });

    expect(second.userId).toBe(first.userId);
    expect(sent.map((m) => m.to)).toEqual([email, email]);
    const rows = await rowsFor(email);
    expect(rows).toHaveLength(1);
    // The latest attempt's name wins: it is the one about to prove the inbox.
    expect(rows[0]!.name).toBe("Second try");
  });

  it("drops a password an earlier, unproved attempt chose", async () => {
    const email = `squatted-${Date.now()}@example.test`;
    await registerUser({
      email,
      name: "Squatter",
      password: "orchid-lantern-42",
    });
    expect((await rowsFor(email))[0]!.passwordHash).not.toBeNull();

    await startCodeSignup({ email, name: "Owner" });

    const [row] = await rowsFor(email);
    expect(row!.passwordHash).toBeNull();
    expect(row!.name).toBe("Owner");
  });

  it("lets a password signup reclaim the row too", async () => {
    const email = `again-${Date.now()}@example.test`;
    await startCodeSignup({ email, name: "By code" });

    const result = await registerUser({
      email,
      name: "By password",
      password: "orchid-lantern-42",
    });

    const rows = await rowsFor(email);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe(result.user.userId);
    expect(rows[0]!.name).toBe("By password");
    expect(rows[0]!.passwordHash).not.toBeNull();
  });

  it("still refuses an address that somebody got into", async () => {
    const email = `taken-${Date.now()}@example.test`;
    const { userId } = await startCodeSignup({ email, name: "Owner" });
    // A session is what getting in looks like; the address is spoken for.
    await createSession(userId);

    await expect(
      startCodeSignup({ email, name: "Somebody else" }),
    ).rejects.toMatchObject({ code: "emailTaken" });
    expect((await rowsFor(email))[0]!.name).toBe("Owner");
  });

  it("still refuses a verified address, whatever else is true of it", async () => {
    const email = `verified-${Date.now()}@example.test`;
    const { userId } = await startCodeSignup({ email, name: "Owner" });
    await getDb()
      .update(users)
      .set({ emailVerifiedAt: new Date() })
      .where(eq(users.id, userId));

    await expect(
      startCodeSignup({ email, name: "Somebody else" }),
    ).rejects.toBeInstanceOf(AuthError);
  });
});

/** Lets every session there is run out, and the maintenance job clear them. */
async function goIdle(): Promise<void> {
  await pruneSessions(new Date(Date.now() + 31 * DAY));
  expect(await getDb().select({ id: sessions.id }).from(sessions)).toEqual([]);
}

/** An account made where there is no mail server, whose sessions have gone. */
async function idleAccount(email: string): Promise<string> {
  withSmtp(false);
  const { user, session } = await registerUser({
    email,
    name: "Owner",
    password: PASSWORD,
  });
  expect(session).not.toBeNull();
  await goIdle();
  return user.userId;
}

describe("a signup at the address of an idle account", () => {
  it("is refused without a mail server, long after the last session", async () => {
    const email = `idle-${Date.now()}@example.test`;
    await idleAccount(email);
    const [before] = await rowsFor(email);

    await expect(
      registerUser({
        email,
        name: "Somebody else",
        password: ANOTHER_PASSWORD,
      }),
    ).rejects.toMatchObject({ code: "emailTaken" });

    expect(await rowsFor(email)).toEqual([before]);
    expect(await getDb().select().from(sessions)).toEqual([]);
    // And the account still opens for the person whose it is.
    await signInWithPassword({ email, password: PASSWORD });
  });

  it("is refused for the administrator's account too", async () => {
    const email = `idle-admin-${Date.now()}@example.test`;
    const userId = await idleAccount(email);
    await getDb()
      .update(users)
      .set({ isAdmin: true })
      .where(eq(users.id, userId));
    const [before] = await rowsFor(email);

    await expect(
      registerUser({
        email,
        name: "Somebody else",
        password: ANOTHER_PASSWORD,
      }),
    ).rejects.toMatchObject({ code: "emailTaken" });
    expect(await rowsFor(email)).toEqual([before]);
  });

  it("leaves the password and the name alone once mail is on", async () => {
    const email = `idle-smtp-${Date.now()}@example.test`;
    await idleAccount(email);
    const [before] = await rowsFor(email);
    withSmtp(true);

    await expect(
      registerUser({
        email,
        name: "Somebody else",
        password: ANOTHER_PASSWORD,
      }),
    ).rejects.toMatchObject({ code: "emailTaken" });
    await expect(
      startCodeSignup({ email, name: "Somebody else" }),
    ).rejects.toMatchObject({ code: "emailTaken" });

    expect(await rowsFor(email)).toEqual([before]);
    expect(sent).toEqual([]);
  });
});

describe("a signup at an address nobody got into", () => {
  it("is refused when the account has been disabled", async () => {
    const email = `disabled-${Date.now()}@example.test`;
    const { userId } = await startCodeSignup({ email, name: "Owner" });
    await getDb()
      .update(users)
      .set({ disabledAt: new Date() })
      .where(eq(users.id, userId));

    await expect(
      registerUser({
        email,
        name: "Somebody else",
        password: ANOTHER_PASSWORD,
      }),
    ).rejects.toMatchObject({ code: "emailTaken" });
    const [row] = await rowsFor(email);
    expect(row).toMatchObject({ name: "Owner", passwordHash: null });
  });
});

describe("an unproved address that a signup may not reclaim", () => {
  it("still opens for whoever reads its inbox, password or not", async () => {
    // What the upgrade leaves of a signup that was pending when it ran: it
    // counts as entered, has no password and was never proved.
    const email = `pending-${Date.now()}@example.test`;
    const { userId } = await startCodeSignup({ email, name: "Owner" });
    await getDb()
      .update(users)
      .set({ firstSessionAt: new Date() })
      .where(eq(users.id, userId));
    await expect(
      startCodeSignup({ email, name: "Owner" }),
    ).rejects.toMatchObject({ code: "emailTaken" });

    await requestPasswordReset(email);
    const token = /[?&]token=([A-Za-z0-9_-]+)/.exec(sent.at(-1)!.text)![1]!;
    expect(await resetPassword(token, ANOTHER_PASSWORD)).toBe(true);

    const { user } = await signInWithPassword({
      email,
      password: ANOTHER_PASSWORD,
    });
    expect(user).toMatchObject({ userId, emailVerified: true });
  });
});

/** A point one request stops at until the test lets it go on. */
function gate() {
  let open!: () => void;
  let arrive!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  const reached = new Promise<void>((resolve) => (arrive = resolve));
  const wait = async () => {
    arrive();
    await opened;
  };
  return { wait, reached, open };
}

/** Waits until `pending` has settled or is queued behind a row lock. */
async function settledOrWaiting(pending: Promise<unknown>): Promise<void> {
  let settled = false;
  pending.then(
    () => (settled = true),
    () => (settled = true),
  );
  await vi.waitFor(
    async () => {
      const { rows } = await getPool().query<{ waiting: number }>(
        "SELECT count(*)::int AS waiting FROM pg_locks WHERE NOT granted",
      );
      expect(settled || rows[0]!.waiting > 0).toBe(true);
    },
    { timeout: 10_000, interval: 20 },
  );
}

/** Which of the two passwords open the account now. */
async function whoHolds(email: string): Promise<string[]> {
  const owners: string[] = [];
  for (const password of [PASSWORD, ANOTHER_PASSWORD]) {
    await signInWithPassword({ email, password }).then(
      () => owners.push(password),
      () => undefined,
    );
  }
  return owners;
}

describe("a signup that overlaps somebody getting in", () => {
  it("does not take over a registration about to be signed in", async () => {
    withSmtp(false);
    const email = `overlap-${Date.now()}@example.test`;
    const stop = gate();
    hold.beforeSession = stop.wait;

    const first = registerUser({ email, name: "First", password: PASSWORD });
    await stop.reached;
    const second = registerUser({
      email,
      name: "Second",
      password: ANOTHER_PASSWORD,
    });
    await settledOrWaiting(second).finally(stop.open);

    const outcomes = await Promise.allSettled([first, second]);
    expect(outcomes.map((outcome) => outcome.status)).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(await getDb().select().from(sessions)).toHaveLength(1);
    expect(await whoHolds(email)).toEqual([PASSWORD]);
  });

  it("does not leave a session with the password it replaced", async () => {
    // Registered while mail was on and never confirmed, then mail was
    // switched off: the row has a password and nobody has got in.
    const email = `replaced-${Date.now()}@example.test`;
    await registerUser({ email, name: "First", password: PASSWORD });
    withSmtp(false);
    const stop = gate();
    hold.afterPassword = stop.wait;

    const signIn = signInWithPassword({ email, password: PASSWORD });
    signIn.catch(() => undefined);
    await stop.reached;
    await registerUser({
      email,
      name: "Second",
      password: ANOTHER_PASSWORD,
    }).finally(stop.open);

    await expect(signIn).rejects.toMatchObject({ code: "invalidCredentials" });
    expect(await getDb().select().from(sessions)).toHaveLength(1);
    expect(await whoHolds(email)).toEqual([ANOTHER_PASSWORD]);
  });

  it("is refused once that first sign-in has begun writing", async () => {
    const email = `first-in-${Date.now()}@example.test`;
    await registerUser({ email, name: "First", password: PASSWORD });
    withSmtp(false);
    const stop = gate();
    hold.beforeSession = stop.wait;

    const signIn = signInWithPassword({ email, password: PASSWORD });
    await stop.reached;
    const signup = registerUser({
      email,
      name: "Second",
      password: ANOTHER_PASSWORD,
    });
    await settledOrWaiting(signup).finally(stop.open);

    await signIn;
    await expect(signup).rejects.toMatchObject({ code: "emailTaken" });
    expect(await whoHolds(email)).toEqual([PASSWORD]);
  });
});

describe("the first account on an instance, before its address is proved", () => {
  beforeEach(async () => {
    // Nobody set this one up yet: the first signup below is the first account,
    // and the database makes it the administrator's.
    await getDb().delete(users);
  });

  async function wholeRow(userId: string) {
    const [row] = await getDb()
      .select()
      .from(users)
      .where(eq(users.id, userId));
    return row!;
  }

  /** The six digits out of the last code mailed. */
  function lastCode(): string {
    return /^(\d{6})\b/.exec(sent.at(-1)!.subject)![1]!;
  }

  it("is mailed another code, and nothing on the account changes", async () => {
    const email = `setup-${Date.now()}@example.test`;
    const first = await startCodeSignup({ email, name: "Operator" });
    const earlier = lastCode();
    const before = await wholeRow(first.userId);
    expect(before.isAdmin).toBe(true);

    const again = await startCodeSignup({ email, name: "Somebody else" });

    expect(again).toEqual(first);
    expect(sent.map((message) => message.to)).toEqual([email, email]);
    expect(await wholeRow(first.userId)).toEqual(before);
    // One live code at a time, as on any resend. One chance in a million that
    // the two are the same six digits, and then there is nothing to refuse.
    if (earlier !== lastCode()) {
      await expect(
        verifySignupCode({ email, code: earlier }),
      ).rejects.toMatchObject({ code: "invalidCode" });
    }
    const { user, session } = await verifySignupCode({
      email,
      code: lastCode(),
    });
    expect(user).toMatchObject({ userId: first.userId, name: "Operator" });
    expect(session.token).toBeTruthy();
    expect((await wholeRow(first.userId)).isAdmin).toBe(true);
  });

  it("loses a password chosen before the proof when the code is spent", async () => {
    const email = `setup-password-${Date.now()}@example.test`;
    const { user } = await registerUser({
      email,
      name: "First try",
      password: PASSWORD,
    });
    const before = await wholeRow(user.userId);
    expect(before.passwordHash).not.toBeNull();

    await startCodeSignup({ email, name: "Operator" });
    expect(await wholeRow(user.userId)).toEqual(before);

    await verifySignupCode({ email, code: lastCode() });
    const after = await wholeRow(user.userId);
    expect(after).toMatchObject({ passwordHash: null, isAdmin: true });
    expect(after.emailVerifiedAt).not.toBeNull();
    await expect(
      signInWithPassword({ email, password: PASSWORD }),
    ).rejects.toMatchObject({ code: "invalidCredentials" });
  });

  it("is never taken over by a password signup", async () => {
    const email = `setup-again-${Date.now()}@example.test`;
    const { userId } = await startCodeSignup({ email, name: "Operator" });
    const before = await wholeRow(userId);

    for (const smtp of [true, false]) {
      withSmtp(smtp);
      await expect(
        registerUser({ email, name: "Somebody else", password: PASSWORD }),
      ).rejects.toMatchObject({ code: "emailTaken" });
    }
    expect(await wholeRow(userId)).toEqual(before);
    expect(sent).toHaveLength(1);
  });

  it.each([
    ["has been entered", { firstSessionAt: new Date() }],
    ["has been proved", { emailVerifiedAt: new Date() }],
    ["has been disabled", { disabledAt: new Date() }],
  ])("is mailed nothing once it %s", async (_, change) => {
    const email = `setup-refused-${Date.now()}@example.test`;
    const { userId } = await startCodeSignup({ email, name: "Operator" });
    await getDb().update(users).set(change).where(eq(users.id, userId));

    await expect(
      startCodeSignup({ email, name: "Operator" }),
    ).rejects.toMatchObject({ code: "emailTaken" });
    expect(sent).toHaveLength(1);
  });

  it("is mailed nothing once it holds a passkey", async () => {
    const email = `setup-passkey-${Date.now()}@example.test`;
    const { userId } = await startCodeSignup({ email, name: "Operator" });
    await getDb().insert(passkeys).values({
      userId,
      credentialId: "credential-id",
      publicKey: "public-key",
    });

    await expect(
      startCodeSignup({ email, name: "Operator" }),
    ).rejects.toMatchObject({ code: "emailTaken" });
    expect(sent).toHaveLength(1);
  });

  it("is mailed nothing when somebody is getting in at that moment", async () => {
    const email = `setup-overlap-${Date.now()}@example.test`;
    const { userId } = await startCodeSignup({ email, name: "Operator" });
    const stop = gate();

    // A first session written and not yet committed.
    const arrival = getDb().transaction(async (tx) => {
      await createSession(userId, undefined, { db: tx });
      await stop.wait();
    });
    await stop.reached;
    const resend = startCodeSignup({ email, name: "Operator" });
    await settledOrWaiting(resend).finally(stop.open);

    await arrival;
    await expect(resend).rejects.toMatchObject({ code: "emailTaken" });
    expect(sent).toHaveLength(1);
  });
});
