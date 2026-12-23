import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import {
  guestInvitations,
  participants,
  users,
  verificationTokens,
} from "@/lib/db/schema";
import { resetEnvCache } from "@/lib/env";
import {
  GUEST_COOKIE_NAME,
  redeemInvitation,
  resolveGuestSession,
} from "@/lib/security/guest-session";
import { enforcePasswordSignInLimits } from "@/lib/security/rate-limit";
import { hashToken } from "@/lib/security/tokens";
import { MAILED_LINK_COOKIE_NAME } from "@/modules/auth/mailed-link";
import { REGISTRATION_COOKIE_NAME } from "@/modules/auth/registration-browser";
import {
  reclaimUnclaimedAccount,
  registerUser,
  requestPasswordReset,
  resetPassword,
  signInWithPassword,
  verifyEmail,
} from "@/modules/auth/service";
import { resolveSession, SESSION_COOKIE_NAME } from "@/modules/auth/sessions";
import { createInvitation } from "@/modules/groups/service";
import {
  addTestParticipant,
  createTestGroup,
  createTestUser,
} from "../helpers/factories";

/**
 * The confirmation link, and what spending it is worth.
 *
 * The link proved control of the inbox — the same proof a password reset
 * turns into a session and the six-digit code turns into one on the spot. It
 * used to land on an empty sign-in form, asking for the proof a second time.
 * The route now signs the person in, so what it needs from the service is
 * whose address was just proved.
 *
 * It does so only in the browser that registered, and the second half of this
 * file is why: a link is a URL, and a URL opened in somebody else's browser
 * used to sign that browser into the sender's account — taking the guest seat
 * its cookie held along with it. Every other browser is asked for the password
 * chosen at sign-up, and nothing is written until it is given.
 */

const sent = vi.hoisted(() => [] as { to: string; text: string }[]);

vi.mock("@/modules/auth/mailer", () => ({
  sendMail: vi.fn(async (message: (typeof sent)[number]) => {
    sent.push(message);
  }),
}));

/**
 * One browser's cookie jar, standing in for `next/headers`. The route, the
 * action and the cookie helpers all run for real against it; only the request
 * scope Next would have given them is simulated.
 */
const browser = vi.hoisted(() => {
  const jar = new Map<string, string>();
  return {
    jar,
    /** A new one for each test, so none spends another's sign-in attempts. */
    address: "203.0.113.0",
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
      "accept-language": "en",
      "x-forwarded-for": browser.address,
    }),
}));

const { GET: openLink, POST: postForm } =
  await import("@/app/verify-email/route");
const { registerAction } = await import("@/modules/auth/actions");
const { readGuestOffer } = await import("@/modules/auth/cookies");
const { bringSeatsIntoAccount } = await import("@/modules/guests/bring");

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
  browser.jar.clear();
  browser.address = randomUUID();
  withSmtp(true);
  // The first account on an instance is its administrator, and a second
  // signup does not take that one over. These tests are about everybody else.
  await createTestUser({ name: "Operator" });
});

afterEach(() => {
  withSmtp(false);
});

function linkToken(body: string): string {
  const match = /[?&]token=([A-Za-z0-9_-]+)/.exec(body);
  if (!match) throw new Error("No token in the mail");
  return match[1]!;
}

describe("verifyEmail", () => {
  it("says whose address was proved, and marks it so", async () => {
    const email = `confirm-${Date.now()}@example.test`;
    const registered = await registerUser({
      email,
      name: "Grace",
      password: "orchid-lantern-42",
    });
    expect(registered.verificationRequired).toBe(true);
    const token = linkToken(sent[0]!.text);

    const verified = await verifyEmail(token, registered.credential);

    expect(verified).toEqual({ userId: registered.user.userId });
    const [row] = await getDb()
      .select({ verifiedAt: users.emailVerifiedAt })
      .from(users)
      .where(eq(users.id, registered.user.userId));
    expect(row!.verifiedAt).not.toBeNull();
  });

  it("spends the link once", async () => {
    const email = `once-${Date.now()}@example.test`;
    const { credential } = await registerUser({
      email,
      name: "Grace",
      password: "orchid-lantern-42",
    });
    const token = linkToken(sent[0]!.text);

    expect(await verifyEmail(token, credential)).not.toBeNull();
    expect(await verifyEmail(token, credential)).toBeNull();
  });

  it("answers nothing for a token nobody issued", async () => {
    expect(await verifyEmail("not-a-token", "no-credential")).toBeNull();
  });

  it("leaves the link and the account alone when the password is not the one vouched for", async () => {
    // Whoever checked the password did so a moment ago, and the account can
    // have been begun again since.
    const email = `replaced-${Date.now()}@example.test`;
    const first = await registerUser({
      email,
      name: "Grace",
      password: "orchid-lantern-42",
    });
    const second = await registerUser({
      email,
      name: "Somebody else",
      password: "marble-harbour-77",
    });
    const token = linkToken(sent[1]!.text);

    expect(await verifyEmail(token, first.credential)).toBeNull();
    expect(await verifiedAt(email)).toBeNull();
    expect(await verifyEmail(token, second.credential)).not.toBeNull();
  });
});

/** A group with a guest whose cookie this browser holds, as after their link. */
async function guestInThisBrowser() {
  const owner = await createTestUser();
  const group = await createTestGroup(owner);
  const seat = await addTestParticipant(group.groupId, "Grace");
  const invitation = await createInvitation(group.access, {
    participantId: seat,
  });
  const redeemed = await redeemInvitation(invitation.token);
  browser.jar.set(GUEST_COOKIE_NAME, redeemed.token);
  return {
    groupId: group.groupId,
    seat,
    invitationId: invitation.invitationId,
    guestToken: redeemed.token,
  };
}

async function openInThisBrowser(token: string) {
  return landing(
    await openLink(
      new Request(`http://localhost:3000/verify-email?token=${token}`),
    ),
  );
}

/** The page's form: the token it was drawn for, and the password typed. */
async function answerInThisBrowser(
  token: string,
  password = "orchid-lantern-42",
) {
  return landing(
    await postForm(
      new Request("http://localhost:3000/verify-email", {
        method: "POST",
        body: new URLSearchParams({ token, password }),
      }),
    ),
  );
}

function landing(response: Response) {
  const location = new URL(response.headers.get("location") ?? "/", "http://x");
  return {
    status: response.status,
    location: `${location.pathname}${location.search}`,
  };
}

async function verifiedAt(email: string): Promise<Date | null> {
  const [row] = await getDb()
    .select({ verifiedAt: users.emailVerifiedAt })
    .from(users)
    .where(eq(users.email, email));
  return row!.verifiedAt;
}

async function seatOf(participantId: string) {
  const [seat] = await getDb()
    .select({ userId: participants.userId })
    .from(participants)
    .where(eq(participants.id, participantId));
  const [invitation] = await getDb()
    .select({ revokedAt: guestInvitations.revokedAt })
    .from(guestInvitations)
    .where(eq(guestInvitations.participantId, participantId));
  return { userId: seat!.userId, linkRevokedAt: invitation!.revokedAt };
}

describe("opening the link", () => {
  it("signs in the browser that registered, and offers its guest seat there (board B4)", async () => {
    const guest = await guestInThisBrowser();
    const email = `grace-${Date.now()}@example.test`;

    const registered = await registerAction({
      name: "Grace",
      email,
      password: "orchid-lantern-42",
    });
    expect(registered).toMatchObject({
      ok: true,
      data: { verificationRequired: true },
    });
    expect(browser.jar.has(REGISTRATION_COOKIE_NAME)).toBe(true);
    expect(browser.jar.has(SESSION_COOKIE_NAME)).toBe(false);

    const opened = await openInThisBrowser(linkToken(sent[0]!.text));

    // Home, which opens on the checklist: the seat was offered, not linked.
    expect(opened).toEqual({ status: 303, location: "/dashboard" });
    expect(browser.jar.has(SESSION_COOKIE_NAME)).toBe(true);
    // Spent with the link: it vouched for one confirmation, not for ever.
    expect(browser.jar.has(REGISTRATION_COOKIE_NAME)).toBe(false);
    expect(browser.jar.get(GUEST_COOKIE_NAME)).toBe(guest.guestToken);
    expect(await readGuestOffer()).toBe(true);
    expect(await seatOf(guest.seat)).toEqual({
      userId: null,
      linkRevokedAt: null,
    });

    // Confirmed on the checklist, it comes across and its link is retired.
    const [account] = await getDb()
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, email));
    expect(await bringSeatsIntoAccount(account!.id, [guest.groupId])).toEqual([
      { status: "claimed", groupId: guest.groupId },
    ]);
    const seat = await seatOf(guest.seat);
    expect(seat.userId).toBe(account!.id);
    expect(seat.linkRevokedAt).not.toBeNull();
    expect(browser.jar.has(GUEST_COOKIE_NAME)).toBe(false);
  });

  it("asks first in any other browser, and changes nothing by being opened", async () => {
    // The person reading the mail may never have asked for the account: all
    // it takes to have one mailed to an address is to type the address.
    const email = `inbox-${Date.now()}@example.test`;
    await registerUser({ email, name: "Grace", password: "orchid-lantern-42" });
    const token = linkToken(sent[0]!.text);

    // Twice, as a mail scanner and then a person would.
    for (let opened = 0; opened < 2; opened += 1) {
      expect(await openInThisBrowser(token)).toEqual({
        status: 303,
        // The token has left the address by the time there is a page.
        location: "/verify-email/confirm",
      });
    }

    expect(await verifiedAt(email)).toBeNull();
    expect(browser.jar.has(SESSION_COOKIE_NAME)).toBe(false);
    expect(browser.jar.get(MAILED_LINK_COOKIE_NAME)).toBe(token);
    await expect(
      signInWithPassword({ email, password: "orchid-lantern-42" }),
    ).rejects.toMatchObject({ code: "emailUnverified" });
  });

  it("does nothing for somebody the link was forwarded to", async () => {
    // Somebody registers their own address and forwards the link, unopened,
    // to a guest. Before this, one click signed the guest's browser into the
    // sender's account and moved the guest's seat across to it.
    const sender = `sender-${Date.now()}@example.test`;
    const registered = await registerAction({
      name: "Mallory",
      email: sender,
      password: "orchid-lantern-42",
    });
    expect(registered.ok).toBe(true);
    const token = linkToken(sent[0]!.text);

    browser.jar.clear();
    const guest = await guestInThisBrowser();

    expect((await openInThisBrowser(token)).location).toBe(
      "/verify-email/confirm",
    );
    await answerInThisBrowser(token, "a-guess-at-it-99");

    expect(browser.jar.has(SESSION_COOKIE_NAME)).toBe(false);
    expect(await verifiedAt(sender)).toBeNull();
    // The guest is exactly where they were: unlinked seat, live link, live
    // session, cookie still in the browser.
    expect(await seatOf(guest.seat)).toEqual({
      userId: null,
      linkRevokedAt: null,
    });
    await expect(resolveGuestSession(guest.guestToken)).resolves.toMatchObject({
      participantId: guest.seat,
    });
    expect(browser.jar.get(GUEST_COOKIE_NAME)).toBe(guest.guestToken);
  });

  it("confirms and signs in on another device, for the password chosen at sign-up", async () => {
    const guest = await guestInThisBrowser();
    const email = `phone-${Date.now()}@example.test`;
    await registerUser({ email, name: "Grace", password: "orchid-lantern-42" });
    const token = linkToken(sent[0]!.text);
    await openInThisBrowser(token);

    // A wrong one changes nothing, and does not cost them the link.
    expect(await answerInThisBrowser(token, "orchid-lantern-24")).toEqual({
      status: 303,
      location: "/verify-email/confirm?problem=password",
    });
    expect((await answerInThisBrowser(token, "")).location).toBe(
      "/verify-email/confirm?problem=password",
    );
    expect(await verifiedAt(email)).toBeNull();
    expect(browser.jar.has(SESSION_COOKIE_NAME)).toBe(false);
    expect(browser.jar.get(MAILED_LINK_COOKIE_NAME)).toBe(token);

    expect(await answerInThisBrowser(token)).toEqual({
      status: 303,
      location: "/dashboard",
    });
    expect(await verifiedAt(email)).not.toBeNull();
    const session = await resolveSession(browser.jar.get(SESSION_COOKIE_NAME));
    expect(session?.email).toBe(email);
    expect(browser.jar.has(MAILED_LINK_COOKIE_NAME)).toBe(false);
    // As on the sign-in form: the seats held here are offered, not taken.
    expect(await readGuestOffer()).toBe(true);
    expect((await seatOf(guest.seat)).userId).toBeNull();
  });

  it("has a sensible answer for a second press, even when both arrive at once", async () => {
    const email = `twice-${Date.now()}@example.test`;
    await registerUser({ email, name: "Grace", password: "orchid-lantern-42" });
    const token = linkToken(sent[0]!.text);

    const pressed = await Promise.all([
      answerInThisBrowser(token),
      answerInThisBrowser(token),
    ]);
    pressed.push(await answerInThisBrowser(token));

    expect(pressed.map(({ location }) => location).sort()).toEqual([
      "/dashboard",
      "/sign-in?verified=1",
      "/sign-in?verified=1",
    ]);
  });

  it("counts attempts with the sign-in form's, on the address", async () => {
    const email = `guessed-${Date.now()}@example.test`;
    await registerUser({ email, name: "Grace", password: "orchid-lantern-42" });
    const token = linkToken(sent[0]!.text);
    for (let spent = 0; spent < 20; spent += 1) {
      await enforcePasswordSignInLimits(`198.51.100.${spent}`, email);
    }

    // Refused before the password is looked at, the right one included.
    expect((await answerInThisBrowser(token)).location).toBe(
      "/verify-email/confirm?problem=tooMany",
    );
    expect(await verifiedAt(email)).toBeNull();
    // The link is as good as it was.
    expect((await openInThisBrowser(token)).location).toBe(
      "/verify-email/confirm",
    );
  });

  it("has nothing left to ask once the address was proved some other way", async () => {
    const email = `proved-${Date.now()}@example.test`;
    await registerUser({ email, name: "Grace", password: "orchid-lantern-42" });
    const token = linkToken(sent[0]!.text);
    await getDb()
      .update(users)
      .set({ emailVerifiedAt: new Date(), passwordHash: null })
      .where(eq(users.email, email));

    expect((await openInThisBrowser(token)).location).toBe(
      "/sign-in?verified=1",
    );
    expect((await answerInThisBrowser(token)).location).toBe(
      "/sign-in?verified=1",
    );
    expect(browser.jar.has(SESSION_COOKIE_NAME)).toBe(false);
  });

  it("refuses a link that is no good, opened or pressed", async () => {
    const email = `spent-${Date.now()}@example.test`;
    await registerUser({ email, name: "Grace", password: "orchid-lantern-42" });
    // The second attempt's mail replaces the first one's.
    await registerUser({ email, name: "Grace", password: "orchid-lantern-42" });
    const superseded = linkToken(sent[0]!.text);
    const expired = linkToken(sent[1]!.text);
    await getDb()
      .update(verificationTokens)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(verificationTokens.tokenHash, hashToken(expired)));

    for (const token of [superseded, expired, "not-a-token", ""]) {
      expect((await openInThisBrowser(token)).location).toBe(
        "/sign-in?error=confirmLinkInvalid",
      );
      expect((await answerInThisBrowser(token)).location).toBe(
        "/sign-in?error=confirmLinkInvalid",
      );
    }
    expect(browser.jar.has(MAILED_LINK_COOKIE_NAME)).toBe(false);
    expect(await verifiedAt(email)).toBeNull();
  });

  describe("when the account was begun again by somebody else", () => {
    /*
     * An address nobody has proved can be registered again, and the account
     * is then the second person's, name and password both, while the inbox is
     * still the first one's. Asked "was this you?" they would say yes, and
     * mean it. What tells the two attempts apart is the password.
     */
    const THEIRS = "marble-harbour-77";

    async function begunAgain() {
      const email = `again-${Date.now()}@example.test`;
      await registerAction({
        name: "Grace",
        email,
        password: "orchid-lantern-42",
      });
      await registerUser({ email, name: "Somebody else", password: THEIRS });
      return { email, token: linkToken(sent[1]!.text) };
    }

    async function expectNothingProved(email: string) {
      expect(await verifiedAt(email)).toBeNull();
      expect(browser.jar.has(SESSION_COOKIE_NAME)).toBe(false);
      await expect(
        signInWithPassword({ email, password: THEIRS }),
      ).rejects.toMatchObject({ code: "emailUnverified" });
    }

    it("the first person's own browser is asked like any other", async () => {
      const { email, token } = await begunAgain();
      expect(browser.jar.has(REGISTRATION_COOKIE_NAME)).toBe(true);

      expect((await openInThisBrowser(token)).location).toBe(
        "/verify-email/confirm",
      );
      await expectNothingProved(email);

      expect((await answerInThisBrowser(token)).location).toBe(
        "/verify-email/confirm?problem=password",
      );
      await expectNothingProved(email);
    });

    it("so is another device, and a reset gives the account to the inbox", async () => {
      const { email, token } = await begunAgain();
      browser.jar.clear();

      expect((await openInThisBrowser(token)).location).toBe(
        "/verify-email/confirm",
      );
      expect((await answerInThisBrowser(token)).location).toBe(
        "/verify-email/confirm?problem=password",
      );
      await expectNothingProved(email);

      await requestPasswordReset(email);
      expect(
        await resetPassword(linkToken(sent[2]!.text), "the-owners-own-42"),
      ).toBe(true);

      await expect(
        signInWithPassword({ email, password: THEIRS }),
      ).rejects.toMatchObject({ code: "invalidCredentials" });
      await expect(
        signInWithPassword({ email, password: "the-owners-own-42" }),
      ).resolves.toMatchObject({ user: { emailVerified: true } });
    });

    it("no password opens it once it was begun again with a code", async () => {
      const email = `code-${Date.now()}@example.test`;
      await registerUser({
        email,
        name: "Grace",
        password: "orchid-lantern-42",
      });
      const token = linkToken(sent[0]!.text);
      // What a sign-up by code leaves of a row it takes over.
      await reclaimUnclaimedAccount({ email, name: null });

      expect((await openInThisBrowser(token)).location).toBe(
        "/verify-email/confirm",
      );
      expect((await answerInThisBrowser(token)).location).toBe(
        "/verify-email/confirm?problem=password",
      );
      expect(await verifiedAt(email)).toBeNull();
    });
  });

  it("does not take one account's registration for another's", async () => {
    // This browser did register — somebody else. The cookie names that
    // account, and a link for a different one opens nothing here.
    await registerAction({
      name: "Grace",
      email: `grace-${Date.now()}@example.test`,
      password: "orchid-lantern-42",
    });
    await registerUser({
      email: `sender-${Date.now()}@example.test`,
      name: "Mallory",
      password: "orchid-lantern-42",
    });
    const guest = await guestInThisBrowser();

    const opened = await openInThisBrowser(linkToken(sent[1]!.text));

    expect(opened.location).toBe("/verify-email/confirm");
    expect(browser.jar.has(SESSION_COOKIE_NAME)).toBe(false);
    expect((await seatOf(guest.seat)).userId).toBeNull();
    // Still there for the link it does vouch for.
    expect(browser.jar.has(REGISTRATION_COOKIE_NAME)).toBe(true);
  });
});
