import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { passkeys, users } from "@/lib/db/schema";
import { resetEnvCache } from "@/lib/env";
import {
  changePassword,
  requestPasswordReset,
  resetPassword,
  setFirstPassword,
} from "@/modules/auth/service";
import { hashPassword } from "@/modules/auth/passwords";
import { finishPasskeySignup, startPasskeySignup } from "@/modules/auth/signup";
import {
  finishPasskeyRegistration,
  startPasskeyRegistration,
} from "@/modules/auth/webauthn";
import { register } from "../helpers/webauthn";

/**
 * Telling an account's owner that a way into it changed.
 *
 * Only a change of address used to be announced. Whoever held a session for
 * five minutes could add a passkey of their own, and whoever knew the password
 * could replace it, and the owner's inbox said nothing about either.
 */

const mail = vi.hoisted(() => ({
  sent: [] as { to: string; subject: string; text: string }[],
  fails: false,
}));

vi.mock("@/modules/auth/mailer", () => ({
  sendMail: vi.fn(async (message: (typeof mail.sent)[number]) => {
    if (mail.fails) throw new Error("the mail server is down");
    mail.sent.push(message);
  }),
  isMailEnabled: () => true,
  resetMailer: () => {},
}));

const PASSWORD = "quiet-lantern-drifts-42";
const NEXT_PASSWORD = "a-brand-new-password";

function switchMailOn() {
  process.env.SMTP_HOST = "smtp.example.test";
  process.env.SMTP_FROM = "balancia@example.test";
  resetEnvCache();
}

function switchMailOff() {
  delete process.env.SMTP_HOST;
  delete process.env.SMTP_FROM;
  resetEnvCache();
}

beforeEach(() => {
  mail.sent.length = 0;
  mail.fails = false;
  switchMailOn();
});

afterEach(switchMailOff);

async function account(
  over: Partial<typeof users.$inferInsert> = {},
): Promise<{ userId: string; email: string }> {
  const email = `owner-${randomUUID()}@example.test`;
  const [row] = await getDb()
    .insert(users)
    .values({
      email,
      name: "Owner",
      passwordHash: await hashPassword(PASSWORD),
      emailVerifiedAt: new Date(),
      ...over,
    })
    .returning({ id: users.id });
  return { userId: row!.id, email };
}

/** The signed-in ceremony, start to finish, against a software authenticator. */
async function addPasskey(userId: string) {
  const options = await startPasskeyRegistration(userId);
  const { response } = register(options, { userVerified: true });
  return finishPasskeyRegistration(userId, response, undefined);
}

const subjectsTo = (email: string) =>
  mail.sent.filter((one) => one.to === email).map((one) => one.subject);

describe("a new password", () => {
  const SUBJECT = "A new password was set on your Balancia account";

  it("is announced when it was changed from settings", async () => {
    const { userId, email } = await account();
    await changePassword(userId, PASSWORD, NEXT_PASSWORD);

    expect(subjectsTo(email)).toEqual([SUBJECT]);
    expect(mail.sent[0]!.text).toContain("/forgot-password");
  });

  it("is announced when it is the account's first", async () => {
    const { userId, email } = await account({ passwordHash: null });
    await setFirstPassword(userId, NEXT_PASSWORD);

    expect(subjectsTo(email)).toEqual([SUBJECT]);
  });

  it("is announced when it came from a reset link", async () => {
    const { email } = await account();
    await requestPasswordReset(email);
    const token = /[?&]token=([A-Za-z0-9_-]+)/.exec(mail.sent[0]!.text)![1]!;
    mail.sent.length = 0;

    expect(await resetPassword(token, NEXT_PASSWORD)).toBe(true);
    expect(subjectsTo(email)).toEqual([SUBJECT]);
  });

  it("is not announced when the change was refused", async () => {
    const { userId } = await account();
    await expect(
      changePassword(userId, "not-the-password", NEXT_PASSWORD),
    ).rejects.toThrow();
    expect(await resetPassword("not-a-token", NEXT_PASSWORD)).toBe(false);

    expect(mail.sent).toEqual([]);
  });
});

describe("a new passkey", () => {
  it("is announced, and sends the owner to where it can be removed", async () => {
    const { userId, email } = await account();
    await addPasskey(userId);

    expect(subjectsTo(email)).toEqual([
      "A passkey was added to your Balancia account",
    ]);
    // Not to a reset: that leaves passkeys where they are, by design.
    expect(mail.sent[0]!.text).toContain("/settings/security");
    expect(mail.sent[0]!.text).not.toContain("/forgot-password");
  });

  it("is not announced when it is what the account was made with", async () => {
    const options = await startPasskeySignup({
      email: `new-${randomUUID()}@example.test`,
      name: "New",
    });
    const { response } = register(options, { userVerified: true });
    await finishPasskeySignup(response);

    expect(mail.sent.filter((one) => /passkey/i.test(one.subject))).toEqual([]);
  });
});

describe("the notice itself", () => {
  it("is written in the account's language, before the reader's", async () => {
    const german = await account({ locale: "de" });
    await changePassword(german.userId, PASSWORD, NEXT_PASSWORD, {
      locale: "fr",
    });
    const unset = await account({ locale: null });
    await changePassword(unset.userId, PASSWORD, NEXT_PASSWORD, {
      locale: "fr",
    });

    expect(subjectsTo(german.email)[0]).toMatch(/Passwort/);
    expect(subjectsTo(unset.email)[0]).toMatch(/mot de passe/);
  });

  it("is not sent to an address nobody has proved is theirs", async () => {
    // Anybody can sign up with somebody else's address. Every passkey they
    // then added would be a mail to a stranger about an account not theirs.
    const { userId } = await account({ emailVerifiedAt: null });
    await addPasskey(userId);

    expect(mail.sent).toEqual([]);
  });

  it("never undoes the change when it cannot be delivered", async () => {
    mail.fails = true;
    const { userId } = await account();
    await changePassword(userId, PASSWORD, NEXT_PASSWORD);
    await addPasskey(userId);

    // The new password is the one that works now.
    mail.fails = false;
    await changePassword(userId, NEXT_PASSWORD, PASSWORD);
    expect(await getDb().$count(passkeys, eq(passkeys.userId, userId))).toBe(1);
  });

  it("is not attempted on an instance with no mail", async () => {
    switchMailOff();
    const { userId } = await account();
    await changePassword(userId, PASSWORD, NEXT_PASSWORD);

    expect(mail.sent).toEqual([]);
  });

  it("goes out through `deliver`, so nobody waits on a mail server", async () => {
    const { userId, email } = await account();
    const queued: (() => Promise<void>)[] = [];
    await changePassword(userId, PASSWORD, NEXT_PASSWORD, {
      deliver: (work) => void queued.push(work),
    });
    expect(mail.sent).toEqual([]);

    for (const work of queued) await work();
    expect(subjectsTo(email)).toHaveLength(1);
  });
});
