import { randomUUID } from "node:crypto";
import { inspect } from "node:util";
import { and, eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import {
  expensePayers,
  expenses,
  groupMembers,
  groups,
  guestInvitations,
  notificationPreferences,
  notifications,
  pushSubscriptions,
  reminders,
  users,
} from "@/lib/db/schema";
import { resetEnvCache } from "@/lib/env";
import { logger } from "@/lib/logger";
import type { UserActor } from "@/lib/security/authorization";
import { redeemInvitation } from "@/lib/security/guest-session";
import { createSession } from "@/modules/auth/sessions";
import { addComment } from "@/modules/comments/service";
import { createExpense, deleteExpense } from "@/modules/expenses/service";
import { expenseInputSchema } from "@/modules/expenses/schemas";
import {
  addKnownPerson,
  listKnownPeople,
  withdrawSeatLinkRequest,
} from "@/modules/groups/known-people";
import {
  declineMerge,
  startMergeAsOwner,
  startMergeFromDevice,
  undoDeclineMerge,
} from "@/modules/groups/merge";
import { createInvitation } from "@/modules/groups/service";
import { declineSeatRequest } from "@/modules/join/requests";
import { createMember } from "@/modules/join/service";
import {
  getPreferences,
  markRead,
  savePreferences,
  setGroupMuted,
  setGroupSnoozed,
} from "@/modules/notifications/service";
import { sendWaitingEmails } from "@/modules/notifications/waiting-emails";
import { sendReminder } from "@/modules/reminders/service";
import { createSettlement } from "@/modules/settlements/service";
import {
  addTestParticipant,
  createTestGroup,
  createTestUser,
  isoToday,
} from "../helpers/factories";

/**
 * Emailing somebody about what waits for them and they have not read.
 *
 * What matters is mostly what is not sent: nothing they have seen, nothing
 * already answered, nothing twice, and nothing to an address nobody proved.
 */

const mail = vi.hoisted(() => ({
  sent: [] as {
    to: string;
    subject: string;
    text: string;
    html?: string;
    headers?: Record<string, string>;
  }[],
  attempts: 0,
  fails: false,
}));

// The mail server, and not our own mailer: what it logs is part of this.
vi.mock("nodemailer", () => ({
  default: {
    createTransport: () => ({
      sendMail: async (message: (typeof mail.sent)[number]) => {
        mail.attempts += 1;
        // Long enough for a second run to arrive while this one is sending.
        await new Promise((resolve) => setTimeout(resolve, 20));
        if (mail.fails) throw new Error("the mail server is down");
        mail.sent.push(message);
      },
    }),
  },
}));

const cookieActor = vi.hoisted(() => ({ value: null as UserActor | null }));

vi.mock("@/lib/security/actor", () => ({
  getCurrentUser: async () => cookieActor.value,
  getCurrentActor: async () => cookieActor.value,
  getClientIp: async () => "127.0.0.1",
}));

const preferencesRoute =
  await import("@/app/api/notifications/preferences/route");

function switchMail(on: boolean) {
  if (on) {
    process.env.SMTP_HOST = "smtp.example.test";
    process.env.SMTP_FROM = "balancia@example.test";
  } else {
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_FROM;
  }
  resetEnvCache();
}

beforeEach(() => {
  mail.sent.length = 0;
  mail.attempts = 0;
  mail.fails = false;
  cookieActor.value = null;
  switchMail(true);
});

afterEach(() => {
  delete process.env.DEMO_MODE;
  switchMail(false);
  vi.restoreAllMocks();
});

/** The sweep, as it would run this many minutes from now. */
function sweep(minutes: number) {
  return sendWaitingEmails({ now: new Date(Date.now() + minutes * 60_000) });
}

async function join(user: UserActor, groupId: string): Promise<string> {
  const outcome = await createMember({
    groupId,
    userId: user.userId,
    displayName: user.name,
  });
  if (outcome.status === "taken") throw new Error("unexpected");
  return outcome.participantId;
}

/** Ada and Blaise share a flat, which is what lets either ask the other. */
async function flat() {
  const ada = await createTestUser({ name: "Ada" });
  const blaise = await createTestUser({ name: "Blaise" });
  const group = await createTestGroup(ada, { name: "Flat" });
  const seatId = await join(blaise, group.groupId);
  return { ada, blaise, group, seatId };
}

/** Ada picks Blaise for another group, which asks him to take a seat in it. */
async function askForSeat(ada: UserActor, groupName: string) {
  const group = await createTestGroup(ada, { name: groupName });
  const [person] = await listKnownPeople(ada.userId, {
    forGroupId: group.groupId,
  });
  const seat = await addKnownPerson(group.access, person!.handle);
  if (!seat.invitationId) throw new Error("no request was made");
  return { group, ...seat, invitationId: seat.invitationId };
}

/** Blaise owes Ada half of 84.34, and she nudges him about it. */
async function remind(f: Awaited<ReturnType<typeof flat>>) {
  await owe(f);
  await nudge(f);
}

async function owe(f: Awaited<ReturnType<typeof flat>>) {
  await createExpense(
    f.group.access,
    expenseInputSchema.parse({
      description: "Groceries",
      amount: "8434",
      currency: "EUR",
      expenseDate: isoToday(),
      payers: [{ participantId: f.group.ownerParticipantId, amount: "8434" }],
      splitMethod: "equal",
      splitEntries: [
        { participantId: f.group.ownerParticipantId },
        { participantId: f.seatId },
      ],
    }),
  );
}

async function nudge(f: Awaited<ReturnType<typeof flat>>) {
  await getDb()
    .insert(pushSubscriptions)
    .values({
      userId: f.blaise.userId,
      endpoint: `https://push.example.test/${f.blaise.userId}`,
      p256dh: "key",
      auth: "secret",
    });
  await sendReminder(f.group.access, {
    toParticipantId: f.seatId,
    message: "Pay up, you old goat",
    logToActivity: false,
  });
}

/** Ada writes about the one entry of the flat. */
async function say(f: Awaited<ReturnType<typeof flat>>, body: string) {
  const [expense] = await getDb()
    .select({ id: expenses.id })
    .from(expenses)
    .where(eq(expenses.groupId, f.group.groupId));
  await addComment(f.group.access, expense!.id, { id: randomUUID(), body });
}

async function settle(f: Awaited<ReturnType<typeof flat>>) {
  await createSettlement(f.group.access, {
    fromParticipantId: f.seatId,
    toParticipantId: f.group.ownerParticipantId,
    amount: "4217",
    currency: "EUR",
    exchangeRate: "",
    settledOn: isoToday(),
    notes: "",
  });
}

const dueRows = (userId: string) =>
  getDb()
    .select({ id: notifications.id, emailDueAt: notifications.emailDueAt })
    .from(notifications)
    .where(
      and(
        eq(notifications.userId, userId),
        sql`${notifications.emailDueAt} IS NOT NULL`,
      ),
    );

describe("what is emailed", () => {
  it("is a request nobody has read after ten minutes, and not before", async () => {
    const f = await flat();
    await askForSeat(f.ada, "Ski trip");

    await sweep(9);
    expect(mail.sent).toEqual([]);

    await sweep(11);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]).toMatchObject({
      to: f.blaise.email,
      subject: "Ada added you to Ski trip",
    });
    expect(mail.sent[0]!.text).toContain("Ada added you to Ski trip");
    expect(mail.sent[0]!.text).toContain("/notifications");

    // And once: not again when the hour is up.
    await sweep(90);
    expect(mail.sent).toHaveLength(1);
  });

  it("is a reminder, without the sender's words or the amount", async () => {
    const f = await flat();
    await remind(f);

    await sweep(11);
    expect(mail.sent).toHaveLength(1);
    const { subject, text, html } = mail.sent[0]!;
    expect(text).toContain("Ada sent you a reminder in Flat");
    for (const part of [subject, text, html!]) {
      expect(part).not.toContain("goat");
      expect(part).not.toMatch(/42[.,]17|€|EUR/);
    }
  });

  it("is a mention or a reply in a comment, and no other comment", async () => {
    const f = await flat();
    await owe(f);
    await say(f, "The secret word");
    await sweep(11);
    expect(mail.sent).toEqual([]);

    await say(f, `<@${f.seatId}> the secret word`);
    await sweep(11);
    expect(mail.sent).toHaveLength(1);
    const { subject, text, html } = mail.sent[0]!;
    expect(subject).toBe("Ada mentioned you in a comment in Flat");
    for (const part of [text, html!]) {
      expect(part).not.toMatch(/secret|Groceries/);
    }
  });

  it("leaves out a comment whose entry was deleted", async () => {
    const f = await flat();
    await owe(f);
    const [{ id: expenseId }] = await getDb()
      .select({ id: expenses.id })
      .from(expenses)
      .where(eq(expenses.groupId, f.group.groupId));
    await say(f, `<@${f.seatId}> hello`);
    await deleteExpense(f.group.access, expenseId!);
    await sweep(11);
    expect(mail.sent).toEqual([]);
  });

  it("leaves out comments for somebody who switched them off since", async () => {
    const f = await flat();
    await owe(f);
    await say(f, `<@${f.seatId}> hello`);
    await savePreferences(f.blaise.userId, {
      ...(await getPreferences(f.blaise.userId)),
      comments: false,
    });
    await sweep(11);
    expect(mail.sent).toEqual([]);
  });

  it("is a merge waiting for the account holder or for an owner", async () => {
    const f = await flat();
    const benjiId = await addTestParticipant(f.group.groupId, "Benji");
    await startMergeAsOwner(f.group.access, {
      placeId: benjiId,
      otherId: f.seatId,
    });

    await sweep(11);
    expect(mail.sent.map((one) => [one.to, one.subject])).toEqual([
      [f.blaise.email, "Ada asks if Benji is also you in Flat"],
    ]);
  });

  it("is a merge waiting for an owner to confirm", async () => {
    const f = await flat();
    const benjiId = await addTestParticipant(f.group.groupId, "Benji");
    // Both of Blaise's places are on one entry, so Ada has to agree.
    await createExpense(
      f.group.access,
      expenseInputSchema.parse({
        description: "Groceries",
        amount: "8434",
        currency: "EUR",
        expenseDate: isoToday(),
        payers: [{ participantId: f.group.ownerParticipantId, amount: "8434" }],
        splitMethod: "equal",
        splitEntries: [{ participantId: benjiId }, { participantId: f.seatId }],
      }),
    );
    const link = await createInvitation(f.group.access, {
      participantId: benjiId,
    });
    const device = await redeemInvitation(link.token);
    const outcome = await startMergeFromDevice(f.blaise, [device.token], {
      groupId: f.group.groupId,
    });
    expect(outcome.status).toBe("awaiting_owner");

    await sweep(11);
    expect(mail.sent.map((one) => [one.to, one.subject])).toEqual([
      [f.ada.email, "Blaise asks to merge Benji into their place in Flat"],
    ]);
  });

  it("is never an expense or a repayment", async () => {
    const f = await flat();
    await createExpense(
      f.group.access,
      expenseInputSchema.parse({
        description: "Groceries",
        amount: "8434",
        currency: "EUR",
        expenseDate: isoToday(),
        payers: [{ participantId: f.group.ownerParticipantId, amount: "8434" }],
        splitMethod: "equal",
        splitEntries: [
          { participantId: f.group.ownerParticipantId },
          { participantId: f.seatId },
        ],
      }),
    );
    await settle(f);

    await sweep(11);
    expect(mail.sent).toEqual([]);
  });

  it("is never a refusal", async () => {
    const f = await flat();
    const seat = await askForSeat(f.ada, "Ski trip");
    await declineSeatRequest({
      invitationId: seat.invitationId,
      userId: f.blaise.userId,
    });

    await sweep(11);
    expect(mail.sent).toEqual([]);
  });

  it("is never a notification from before the upgrade", async () => {
    const f = await flat();
    await askForSeat(f.ada, "Ski trip");
    // What the migration leaves on every row that already existed.
    await getDb().update(notifications).set({ emailDueAt: null });

    await sweep(11);
    expect(mail.sent).toEqual([]);
  });
});

describe("what has stopped being true is not emailed", () => {
  it("leaves out what was read", async () => {
    const f = await flat();
    await askForSeat(f.ada, "Ski trip");
    await markRead(f.blaise.userId);

    await sweep(11);
    expect(mail.sent).toEqual([]);
    expect(await dueRows(f.blaise.userId)).toEqual([]);
  });

  it("leaves out a request that was withdrawn, has run out, or whose group was archived", async () => {
    const f = await flat();
    const withdrawn = await askForSeat(f.ada, "Ski trip");
    await withdrawSeatLinkRequest(
      withdrawn.group.access,
      withdrawn.participantId,
    );
    // These two leave their notification behind: only the inbox's own rule
    // says they are over.
    const expired = await askForSeat(f.ada, "Camping");
    await getDb()
      .update(guestInvitations)
      .set({ expiresAt: new Date(Date.now() + 60_000) })
      .where(eq(guestInvitations.id, expired.invitationId));
    const archived = await askForSeat(f.ada, "Boat");
    await getDb()
      .update(groups)
      .set({ archivedAt: new Date() })
      .where(eq(groups.id, archived.group.groupId));

    await sweep(11);
    expect(mail.sent).toEqual([]);
  });

  it("leaves out a merge that was answered", async () => {
    const f = await flat();
    const benjiId = await addTestParticipant(f.group.groupId, "Benji");
    const merge = await startMergeAsOwner(f.group.access, {
      placeId: benjiId,
      otherId: f.seatId,
    });
    await declineMerge(f.blaise, merge.mergeId);

    await sweep(11);
    expect(mail.sent).toEqual([]);
  });

  it("leaves out a reminder once the debt is settled", async () => {
    const f = await flat();
    await remind(f);
    await settle(f);

    await sweep(11);
    expect(mail.sent).toEqual([]);
  });

  it("leaves out a reminder from somebody since repaid, whoever else is owed", async () => {
    const f = await flat();
    const carlId = await addTestParticipant(f.group.groupId, "Carl");
    await owe(f);
    await createExpense(
      f.group.access,
      expenseInputSchema.parse({
        description: "Bread",
        amount: "1000",
        currency: "EUR",
        expenseDate: isoToday(),
        payers: [{ participantId: carlId, amount: "1000" }],
        splitMethod: "exact",
        splitEntries: [{ participantId: f.seatId, value: "1000" }],
      }),
    );
    await nudge(f);
    await settle(f);

    await sweep(11);
    expect(mail.sent).toEqual([]);
  });

  it("keeps a reminder whose sender's place was merged into another", async () => {
    const f = await flat();
    await remind(f);
    // What a merge does to the reminders of the place it folds away.
    const keptId = await addTestParticipant(f.group.groupId, "Ada L.");
    await getDb().update(reminders).set({ fromParticipantId: keptId });
    await getDb()
      .update(expensePayers)
      .set({ participantId: keptId })
      .where(eq(expensePayers.participantId, f.group.ownerParticipantId));

    await sweep(11);
    expect(mail.sent).toHaveLength(1);
  });

  it("leaves out a group the reader is no longer in, whatever they owe", async () => {
    const f = await flat();
    await remind(f);
    // Written here, since the app refuses to remove somebody who owes: the
    // debt has to be there still, or it is what keeps the email back.
    await getDb()
      .delete(groupMembers)
      .where(eq(groupMembers.userId, f.blaise.userId));

    await sweep(11);
    expect(mail.sent).toEqual([]);
  });

  it.each([
    [
      "muted",
      (f: Awaited<ReturnType<typeof flat>>) =>
        setGroupMuted(f.blaise.userId, f.group.groupId, true),
    ],
    [
      "snoozed",
      (f: Awaited<ReturnType<typeof flat>>) =>
        setGroupSnoozed(
          f.blaise.userId,
          f.group.groupId,
          new Date(Date.now() + 24 * 60 * 60_000),
        ),
    ],
    [
      "without reminders",
      (f: Awaited<ReturnType<typeof flat>>) =>
        savePreferences(f.blaise.userId, {
          expenses: true,
          settlements: true,
          recurring: true,
          imports: true,
          reminders: false,
        }),
    ],
  ])("leaves out a group since %s", async (_label, quieten) => {
    const f = await flat();
    await remind(f);
    await quieten(f);

    await sweep(11);
    expect(mail.sent).toEqual([]);
  });
});

describe("to whom", () => {
  it.each([
    ["an address nobody has proved", { emailVerifiedAt: null }],
    ["a disabled account", { disabledAt: new Date() }],
  ])("never to %s", async (_label, state) => {
    const f = await flat();
    await askForSeat(f.ada, "Ski trip");
    await getDb().update(users).set(state).where(eq(users.id, f.blaise.userId));

    await sweep(11);
    expect(mail.sent).toEqual([]);
  });

  it("not to somebody who switched it off, nor later when they switch it on", async () => {
    const f = await flat();
    await askForSeat(f.ada, "Ski trip");
    const stored = await getPreferences(f.blaise.userId);
    await savePreferences(f.blaise.userId, { ...stored, email: false });

    await sweep(11);
    await savePreferences(f.blaise.userId, { ...stored, email: true });
    await sweep(20);
    expect(mail.sent).toEqual([]);
  });

  it("to nobody on an instance without a mail server", async () => {
    const f = await flat();
    await askForSeat(f.ada, "Ski trip");
    switchMail(false);

    await sweep(11);
    expect(mail.attempts).toBe(0);
  });

  it("to nobody in a demo, even one with a mail server", async () => {
    const f = await flat();
    await askForSeat(f.ada, "Ski trip");
    process.env.DEMO_MODE = "true";
    resetEnvCache();

    await sweep(11);
    expect(mail.attempts).toBe(0);
  });

  it("in the language the app was last shown in, until one is chosen", async () => {
    const f = await flat();
    await createSession(f.blaise.userId, { locale: "fr" });
    await askForSeat(f.ada, "Ski");
    await sweep(11);
    expect(mail.sent[0]!.subject).toBe("Ada t’ajoute à Ski");

    await getDb()
      .update(users)
      .set({ locale: "de" })
      .where(eq(users.id, f.blaise.userId));
    await askForSeat(f.ada, "Boot");
    await sweep(90);
    expect(mail.sent[1]!.subject).toBe("Ada hat dich zu Boot hinzugefügt");
  });

  it("in the language of the account", async () => {
    const f = await flat();
    await askForSeat(f.ada, "Ski");
    await getDb()
      .update(users)
      .set({ locale: "fr" })
      .where(eq(users.id, f.blaise.userId));

    await sweep(11);
    expect(mail.sent[0]!.subject).toBe("Ada t’ajoute à Ski");
    expect(mail.sent[0]!.html).toContain('<html lang="fr"');
  });
});

describe("how often", () => {
  it("puts everything that waits in one email, oldest first", async () => {
    const f = await flat();
    await askForSeat(f.ada, "Ski trip");
    await remind(f);

    await sweep(11);
    expect(mail.sent).toHaveLength(1);
    const { subject, text } = mail.sent[0]!;
    expect(subject).toBe("2 things are waiting for you in Balancia");
    expect(text.indexOf("added you to Ski trip")).toBeGreaterThan(-1);
    expect(text.indexOf("sent you a reminder in Flat")).toBeGreaterThan(
      text.indexOf("added you to Ski trip"),
    );
  });

  it("holds what comes within the hour until the hour is up", async () => {
    const f = await flat();
    await askForSeat(f.ada, "Ski trip");
    await sweep(11);
    await askForSeat(f.ada, "Boat");

    await sweep(60);
    expect(mail.sent).toHaveLength(1);

    await sweep(72);
    expect(mail.sent.map((one) => one.subject)).toEqual([
      "Ada added you to Ski trip",
      "Ada added you to Boat",
    ]);
  });

  it("sends one email when two processes sweep at once", async () => {
    const f = await flat();
    await askForSeat(f.ada, "Ski trip");

    await Promise.all([sweep(11), sweep(11), sweep(11)]);
    expect(mail.sent).toHaveLength(1);
  });

  it("does not write again about a merge whose answer was taken back", async () => {
    const f = await flat();
    const benjiId = await addTestParticipant(f.group.groupId, "Benji");
    const merge = await startMergeAsOwner(f.group.access, {
      placeId: benjiId,
      otherId: f.seatId,
    });
    await sweep(11);
    expect(mail.sent).toHaveLength(1);

    await declineMerge(f.blaise, merge.mergeId);
    await undoDeclineMerge(f.blaise, merge.mergeId);
    await sweep(90);
    expect(mail.sent).toHaveLength(1);
  });

  it("sends the rest when one of them cannot be read", async () => {
    const f = await flat();
    const broken = await askForSeat(f.ada, "Ski trip");
    await askForSeat(f.ada, "Boat");
    // A payload no version of the app ever wrote.
    await getDb()
      .update(notifications)
      .set({ payload: { kind: "invitation" } })
      .where(eq(notifications.entityId, broken.invitationId));

    await sweep(11);
    expect(mail.sent.map((one) => one.subject)).toEqual([
      "Ada added you to Boat",
    ]);
    expect(await dueRows(f.blaise.userId)).toEqual([]);
  });

  it("does not spend the hour on something that cannot be read", async () => {
    const f = await flat();
    const broken = await askForSeat(f.ada, "Ski trip");
    await getDb()
      .update(notifications)
      .set({ payload: { kind: "invitation" } })
      .where(eq(notifications.entityId, broken.invitationId));
    await sweep(11);
    await askForSeat(f.ada, "Boat");

    await sweep(12);
    expect(mail.sent).toHaveLength(1);
  });

  it("does not let one person's trouble keep the others waiting", async () => {
    const f = await flat();
    await askForSeat(f.ada, "Ski trip");
    const other = await flat();
    await askForSeat(other.ada, "Boat");
    // A payload no version of the app ever wrote.
    await getDb()
      .update(notifications)
      .set({ payload: { kind: "invitation" } })
      .where(eq(notifications.userId, f.blaise.userId));

    await sweep(11);
    expect(mail.sent.map((one) => one.to)).toEqual([other.blaise.email]);
  });
});

describe("a mail server that is down", () => {
  it("is tried again, less and less often, and then sent once", async () => {
    const f = await flat();
    await askForSeat(f.ada, "Ski trip");
    mail.fails = true;

    const tries: number[] = [];
    for (let minute = 11; minute <= 50; minute += 1) {
      const before = mail.attempts;
      await sweep(minute);
      if (mail.attempts > before) tries.push(minute);
    }
    // Each wait is the notification's age by then, so it doubles.
    expect(tries).toHaveLength(3);
    const [first, second, third] = tries as [number, number, number];
    expect(first).toBe(11);
    expect(second - first).toBeGreaterThanOrEqual(10);
    expect(third - second).toBeGreaterThan(second - first + 5);

    mail.fails = false;
    await sweep(90);
    await sweep(200);
    expect(mail.sent).toHaveLength(1);
  });

  it("is given up on when the notification is a day old", async () => {
    const f = await flat();
    await askForSeat(f.ada, "Ski trip");
    mail.fails = true;
    for (let hour = 1; hour <= 23; hour += 1) await sweep(hour * 60);
    const tried = mail.attempts;
    expect(tried).toBeGreaterThan(5);
    // Never more than two hours apart, so never more than every other sweep.
    expect(tried).toBeLessThan(15);

    mail.fails = false;
    await sweep(24 * 60 + 1);
    expect(mail.sent).toEqual([]);
    expect(await dueRows(f.blaise.userId)).toEqual([]);
  });

  it("does not try again what was read meanwhile", async () => {
    const f = await flat();
    await askForSeat(f.ada, "Ski trip");
    mail.fails = true;
    await sweep(11);
    await markRead(f.blaise.userId);

    mail.fails = false;
    await sweep(60);
    expect(mail.sent).toEqual([]);
  });
});

describe("the names people typed", () => {
  it("are escaped in the HTML, cut to a length, and never break the subject", async () => {
    const f = await flat();
    const seat = await askForSeat(f.ada, "Boat");
    await getDb()
      .update(notifications)
      .set({
        actorLabel: "Ada\r\nBcc: everyone@example.test",
        payload: {
          kind: "invitation",
          groupName: `<img src=x onerror="alert(1)">${"x".repeat(200)}`,
          seatName: "Blaise",
        },
      })
      .where(eq(notifications.entityId, seat.invitationId));

    await sweep(11);
    const { subject, text, html } = mail.sent[0]!;
    expect(subject).not.toMatch(/[\r\n]/);
    expect(subject.length).toBeLessThan(160);
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(text).not.toContain("x".repeat(61));
  });
});

describe("what surrounds the email", () => {
  it("is marked as sent by a machine, so nobody's holiday answers it", async () => {
    const f = await flat();
    await askForSeat(f.ada, "Ski trip");
    await sweep(11);
    expect(mail.sent[0]!.headers).toEqual({
      "Auto-Submitted": "auto-generated",
    });
  });

  it("leaves no name in the log, sent, refused or unreadable", async () => {
    const lines: unknown[] = [];
    for (const level of ["info", "warn", "error"] as const) {
      vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => {
        lines.push(args);
      });
    }
    const f = await flat();
    await askForSeat(f.ada, "Ski trip");
    mail.fails = true;
    await sweep(11);
    mail.fails = false;
    await sweep(30);
    expect(mail.sent[0]!.subject).toContain("Ada");
    const broken = await askForSeat(f.ada, "Boat");
    await getDb()
      .update(notifications)
      .set({ payload: { kind: "nonsense", groupName: "Boat" } })
      .where(eq(notifications.entityId, broken.invitationId));
    await sweep(100);

    // Refused twice over, by the mailer and by the job; sent; unreadable.
    const written = lines.map((line) => inspect(line, { depth: 10 }));
    expect(written.length).toBeGreaterThanOrEqual(4);
    expect(written.join("\n")).toContain("invitation.received");
    expect(written.join("\n")).not.toMatch(/Ada|Blaise|Ski trip|Boat|Flat/);
  });
});

describe("/api/notifications/preferences", () => {
  const FIVE = {
    expenses: true,
    settlements: false,
    recurring: true,
    imports: true,
    reminders: true,
  };
  const put = (body: unknown) =>
    preferencesRoute.PUT(
      new Request("http://localhost/api/notifications/preferences", {
        method: "PUT",
        body: JSON.stringify(body),
      }),
    );
  const get = async () => {
    const response = await preferencesRoute.GET(
      new Request("http://localhost/api/notifications/preferences"),
    );
    return (await response.json()) as { preferences: unknown };
  };

  it("takes the five switches an older app sends, and leaves the later two alone", async () => {
    const user = await createTestUser();
    cookieActor.value = user;

    expect((await put(FIVE)).status).toBe(200);
    expect(await getPreferences(user.userId)).toEqual({
      ...FIVE,
      comments: true,
      email: true,
    });

    const off = { comments: false, email: false };
    expect((await put({ ...FIVE, ...off })).status).toBe(200);
    expect((await put(FIVE)).status).toBe(200);
    expect((await get()).preferences).toEqual({ ...FIVE, ...off });

    expect((await put({ ...FIVE, email: "false" })).status).toBe(422);
    const [row] = await getDb()
      .select()
      .from(notificationPreferences)
      .where(eq(notificationPreferences.userId, user.userId));
    expect(row!.emailEnabled).toBe(false);
  });

  it("does not offer the switch where the server cannot send email", async () => {
    cookieActor.value = await createTestUser();
    expect((await get()).preferences).toHaveProperty("email", true);
    switchMail(false);
    expect((await get()).preferences).not.toHaveProperty("email");
  });
});
