import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import {
  activityEvents,
  groupJoinLinks,
  groupMembers,
  notificationGroupMutes,
  notificationPreferences,
  participants,
  pushSubscriptions,
  reminders,
} from "@/lib/db/schema";
import { authorizeGroup, type UserActor } from "@/lib/security/authorization";
import { createJoinLink, joinLinkUrl } from "@/lib/security/join-link";
import { createExpense } from "@/modules/expenses/service";
import { listNotifications } from "@/modules/notifications/service";
import { replacePayoutMethods } from "@/modules/payouts/service";
import type { ReminderPayload } from "@/modules/notifications/types";
import {
  listRemindRecipients,
  ReminderError,
  sendReminder,
} from "@/modules/reminders/service";
import {
  createTestGroup,
  createTestUser,
  addTestParticipant,
  isoToday,
} from "../helpers/factories";

/**
 * Reminders, end to end.
 *
 * The rules worth proving are the ones a screen cannot enforce: only debts to
 * the caller can be nudged, only once a day, a silenced group is never pushed
 * to, and every reminder leaves a trace in the activity log.
 */

async function addTestMember(
  groupId: string,
  name: string,
): Promise<{ actor: UserActor; participantId: string }> {
  const db = getDb();
  const actor = await createTestUser({ name });
  const [participant] = await db
    .insert(participants)
    .values({
      groupId,
      displayName: name,
      email: actor.email,
      userId: actor.userId,
    })
    .returning({ id: participants.id });
  await db.insert(groupMembers).values({
    groupId,
    userId: actor.userId,
    participantId: participant.id,
    role: "member",
  });
  return { actor, participantId: participant.id };
}

/** A device the push sender could reach, which is what makes a channel "push". */
async function subscribeDevice(userId: string): Promise<void> {
  await getDb()
    .insert(pushSubscriptions)
    .values({
      userId,
      endpoint: `https://push.example/${userId}`,
      p256dh: "key",
      auth: "secret",
    });
}

interface Fixture {
  owner: UserActor;
  group: Awaited<ReturnType<typeof createTestGroup>>;
  debtor: { actor: UserActor; participantId: string };
}

let fixture: Fixture;

/** The owner pays for everyone, so everyone else ends up owing them. */
async function spend(amount: string, currency = "EUR"): Promise<void> {
  await createExpense(fixture.group.access, {
    description: "Dinner",
    notes: "",
    category: "",
    amount,
    currency,
    exchangeRate: "",
    payers: [{ participantId: fixture.group.ownerParticipantId, amount }],
    splitMethod: "equal" as const,
    splitEntries: [
      { participantId: fixture.group.ownerParticipantId },
      { participantId: fixture.debtor.participantId },
    ],
    expenseDate: isoToday(),
  });
}

beforeEach(async () => {
  const owner = await createTestUser({ name: "Seb" });
  const group = await createTestGroup(owner, { name: "Portugal, March" });
  const debtor = await addTestMember(group.groupId, "Jonas");
  fixture = { owner, group, debtor };
});

describe("who can be reminded", () => {
  it("lists the people who owe the reader, largest debt first", async () => {
    const other = await addTestMember(fixture.group.groupId, "Padi");
    await spend("4800");
    await createExpense(fixture.group.access, {
      description: "Taxi",
      notes: "",
      category: "",
      amount: "10000",
      currency: "EUR",
      exchangeRate: "",
      payers: [
        { participantId: fixture.group.ownerParticipantId, amount: "10000" },
      ],
      splitMethod: "equal" as const,
      splitEntries: [
        { participantId: fixture.group.ownerParticipantId },
        { participantId: other.participantId },
      ],
      expenseDate: isoToday(),
    });

    const recipients = await listRemindRecipients(fixture.group.access);

    expect(recipients.map((recipient) => recipient.name)).toEqual([
      "Padi",
      "Jonas",
    ]);
    expect(recipients[0].debts).toEqual([{ amount: "5000", currency: "EUR" }]);
    expect(recipients[1].debts).toEqual([{ amount: "2400", currency: "EUR" }]);
  });

  /**
   * A separate-currency group simplifies each currency on its own, so one
   * person can owe the reader twice over. They are still one person: one row,
   * one 24-hour limit, and both amounts named — never a total, because these
   * two figures have no exchange rate between them.
   */
  it("gathers what one person owes in several currencies into one row", async () => {
    await spend("4800");
    await spend("1400", "JPY");

    const recipients = await listRemindRecipients(fixture.group.access);

    expect(recipients).toHaveLength(1);
    expect(recipients[0].name).toBe("Jonas");
    expect(recipients[0].debts).toEqual([
      { amount: "2400", currency: "EUR" },
      { amount: "700", currency: "JPY" },
    ]);
  });

  /**
   * Reminding is not a general-purpose message: it is attached to a debt owed
   * to the person sending it. Someone who owes money has nobody to remind.
   */
  it("gives a debtor nobody to remind", async () => {
    await spend("4800");
    const access = await authorizeGroup(
      fixture.debtor.actor,
      fixture.group.groupId,
    );

    expect(await listRemindRecipients(access)).toEqual([]);
  });

  it("routes through the sender when the debtor has no device", async () => {
    await spend("4800");
    const [recipient] = await listRemindRecipients(fixture.group.access);
    expect(recipient.channel).toBe("share");
  });

  it("routes through Balancia when the debtor has one", async () => {
    await subscribeDevice(fixture.debtor.actor.userId);
    await spend("4800");
    const [recipient] = await listRemindRecipients(fixture.group.access);
    expect(recipient.channel).toBe("push");
  });

  it("never pushes to a group the debtor silenced", async () => {
    await subscribeDevice(fixture.debtor.actor.userId);
    await getDb().insert(notificationGroupMutes).values({
      userId: fixture.debtor.actor.userId,
      groupId: fixture.group.groupId,
    });
    await spend("4800");

    const [recipient] = await listRemindRecipients(fixture.group.access);
    expect(recipient.channel).toBe("share");
    expect(recipient.muted).toBe(true);
  });

  it("honours the reminders switch being off", async () => {
    await subscribeDevice(fixture.debtor.actor.userId);
    await getDb().insert(notificationPreferences).values({
      userId: fixture.debtor.actor.userId,
      remindersEnabled: false,
    });
    await spend("4800");

    const [recipient] = await listRemindRecipients(fixture.group.access);
    expect(recipient.channel).toBe("share");
  });
});

/**
 * The reader's own payout methods, read with their own id and attached to
 * every row — so a reminder can carry the way to pay it rather than only the
 * figure. There is no permission question here, which is what distinguishes
 * this from `listPayoutsOwed`: these are the asker's own details, going into
 * the asker's own message.
 */
describe("how the debt could be paid", () => {
  it("offers nothing before the reader has said how to pay them", async () => {
    await spend("4800");

    const [recipient] = await listRemindRecipients(fixture.group.access);
    expect(recipient.payWith).toEqual([]);
  });

  it("carries the reader's own account, with this debt's figure in the code", async () => {
    await replacePayoutMethods({ userId: fixture.owner.userId }, [
      { method: "bank", detail: "DE89370400440532013000" },
    ]);
    await spend("4800");

    const [recipient] = await listRemindRecipients(fixture.group.access);

    expect(recipient.payWith).toHaveLength(1);
    const [option] = recipient.payWith;
    expect(option.method).toBe("bank");
    expect(option.text).toBe("DE89370400440532013000");
    // Half of a €48 dinner, written into the Girocode the message attaches.
    expect(option.code?.standard).toBe("epc");
    expect(option.code?.payload).toContain("EUR24.00");
  });

  /**
   * The details belong to whoever is asking, so a second person reminding the
   * same debtor sends their own account and never the first person's.
   */
  it("never hands one person's account to another person's reminder", async () => {
    await replacePayoutMethods({ userId: fixture.owner.userId }, [
      { method: "bank", detail: "DE89370400440532013000" },
    ]);
    const other = await addTestMember(fixture.group.groupId, "Padi");
    await createExpense(fixture.group.access, {
      description: "Taxi",
      notes: "",
      category: "",
      amount: "6000",
      currency: "EUR",
      exchangeRate: "",
      payers: [{ participantId: other.participantId, amount: "6000" }],
      splitMethod: "equal" as const,
      splitEntries: [
        { participantId: other.participantId },
        { participantId: fixture.debtor.participantId },
      ],
      expenseDate: isoToday(),
    });

    const access = await authorizeGroup(other.actor, fixture.group.groupId);
    const [recipient] = await listRemindRecipients(access);

    expect(recipient.name).toBe("Jonas");
    expect(recipient.payWith).toEqual([]);
  });
});

/**
 * The address a reminder that leaves the app ends with.
 *
 * Somebody with no account who opened the group's page met a sign-in form, so
 * their message carries the group's invite link instead — but only from a
 * sender who may read that link already, only while it works, and never by
 * making one. `links.test.ts` holds the rule; this is the read behind it.
 */
describe("where the message points", () => {
  /** `payer` paid for themselves and `participantId`, who now owes half. */
  async function owedBy(
    participantId: string,
    payer = fixture.group.ownerParticipantId,
    access = fixture.group.access,
  ): Promise<void> {
    await createExpense(access, {
      description: "Dinner",
      notes: "",
      category: "",
      amount: "4800",
      currency: "EUR",
      exchangeRate: "",
      payers: [{ participantId: payer, amount: "4800" }],
      splitMethod: "equal" as const,
      splitEntries: [{ participantId: payer }, { participantId }],
      expenseDate: isoToday(),
    });
  }

  /** Every link the group has ever had, as it stands. */
  const linksOf = (groupId: string) =>
    getDb()
      .select({
        id: groupJoinLinks.id,
        expiresAt: groupJoinLinks.expiresAt,
        revokedAt: groupJoinLinks.revokedAt,
      })
      .from(groupJoinLinks)
      .where(eq(groupJoinLinks.groupId, groupId));

  it("gives somebody with no account the group's invite link", async () => {
    const padi = await addTestParticipant(fixture.group.groupId, "Padi");
    await owedBy(padi);
    const { token } = await createJoinLink(fixture.group.groupId, {
      createdByUserId: fixture.owner.userId,
    });

    const [recipient] = await listRemindRecipients(fixture.group.access);

    expect(recipient.name).toBe("Padi");
    expect(recipient.link).toEqual({
      kind: "invite",
      url: joinLinkUrl(token),
    });
  });

  it("keeps the group's page for somebody with an account", async () => {
    await spend("4800");
    await createJoinLink(fixture.group.groupId);

    const [recipient] = await listRemindRecipients(fixture.group.access);

    expect(recipient.name).toBe("Jonas");
    expect(recipient.link).toEqual({ kind: "group" });
  });

  /** A member is never shown the link, so their reminders never carry it. */
  it("never puts the link in a member's reminder", async () => {
    const padi = await addTestParticipant(fixture.group.groupId, "Padi");
    const member = await authorizeGroup(
      fixture.debtor.actor,
      fixture.group.groupId,
    );
    await owedBy(padi, fixture.debtor.participantId, member);
    await createJoinLink(fixture.group.groupId);

    const [recipient] = await listRemindRecipients(member);

    expect(recipient.name).toBe("Padi");
    expect(recipient.link).toEqual({ kind: "group" });
  });

  it("never sends an expired link, nor brings it back to life", async () => {
    const padi = await addTestParticipant(fixture.group.groupId, "Padi");
    await owedBy(padi);
    await createJoinLink(fixture.group.groupId, {
      expiresAt: new Date(Date.now() - 60_000),
    });
    const before = await linksOf(fixture.group.groupId);

    const [recipient] = await listRemindRecipients(fixture.group.access);

    expect(recipient.link).toEqual({ kind: "group" });
    expect(await linksOf(fixture.group.groupId)).toEqual(before);
  });

  it("makes no link for a group that has none", async () => {
    const padi = await addTestParticipant(fixture.group.groupId, "Padi");
    await owedBy(padi);

    const [recipient] = await listRemindRecipients(fixture.group.access);

    expect(recipient.link).toEqual({ kind: "group" });
    expect(await linksOf(fixture.group.groupId)).toEqual([]);
  });
});

describe("sending one", () => {
  it("records the debt as it stood, and logs that it happened", async () => {
    await spend("4800");
    const result = await sendReminder(fixture.group.access, {
      toParticipantId: fixture.debtor.participantId,
      message: "Still open from Portugal, March: €24.00 owed to Seb.",
      logToActivity: true,
    });

    expect(result.channel).toBe("share");
    expect(result.shareText).toContain("Portugal");

    const rows = await getDb()
      .select()
      .from(reminders)
      .where(eq(reminders.groupId, fixture.group.groupId));
    expect(rows).toHaveLength(1);
    expect(rows[0].amount).toBe(2400n);
    expect(rows[0].currency).toBe("EUR");
    expect(rows[0].channel).toBe("share");

    const events = await getDb()
      .select()
      .from(activityEvents)
      .where(
        and(
          eq(activityEvents.groupId, fixture.group.groupId),
          eq(activityEvents.action, "reminder.sent"),
        ),
      );
    expect(events).toHaveLength(1);
    expect(events[0].metadata).toMatchObject({ recipient: "Jonas" });
  });

  /**
   * One asking, two debts: the table keeps a row per currency because that is
   * what was owed, while the limit — which reads the latest row for the pair —
   * still counts it as the single reminder it was.
   */
  it("records each currency of a debt it asked about at once", async () => {
    await subscribeDevice(fixture.debtor.actor.userId);
    await spend("4800");
    await spend("1400", "JPY");

    await sendReminder(fixture.group.access, {
      toParticipantId: fixture.debtor.participantId,
      message: "Still open from Portugal, March: €24.00 and ¥700 owed to Seb.",
      logToActivity: true,
    });

    const rows = await getDb()
      .select()
      .from(reminders)
      .where(eq(reminders.groupId, fixture.group.groupId));
    expect(
      rows
        .map((row) => ({ amount: row.amount, currency: row.currency }))
        .sort((a, b) => a.currency.localeCompare(b.currency)),
    ).toEqual([
      { amount: 2400n, currency: "EUR" },
      { amount: 700n, currency: "JPY" },
    ]);

    // Asked about together, logged once: the group learns that a nudge went
    // out, not how many currencies it happened to cover.
    const events = await getDb()
      .select()
      .from(activityEvents)
      .where(eq(activityEvents.action, "reminder.sent"));
    expect(events).toHaveLength(1);

    const inbox = await listNotifications(fixture.debtor.actor.userId);
    const reminder = inbox.find((entry) => entry.type === "reminder.received");
    expect(reminder!.payload as ReminderPayload).toMatchObject({
      debts: [
        { amount: "2400", currency: "EUR" },
        { amount: "700", currency: "JPY" },
      ],
    });
  });

  it("leaves activity alone when the sender turns logging off", async () => {
    await spend("4800");
    await sendReminder(fixture.group.access, {
      toParticipantId: fixture.debtor.participantId,
      message: "A nudge.",
      logToActivity: false,
    });

    const events = await getDb()
      .select()
      .from(activityEvents)
      .where(eq(activityEvents.action, "reminder.sent"));
    expect(events).toHaveLength(0);
  });

  it("delivers a notification carrying the sender's own words", async () => {
    await subscribeDevice(fixture.debtor.actor.userId);
    await spend("4800");
    await sendReminder(fixture.group.access, {
      toParticipantId: fixture.debtor.participantId,
      message: "Gentle nudge: €24.00 is quietly waiting to reach Seb.",
      logToActivity: true,
    });

    const inbox = await listNotifications(fixture.debtor.actor.userId);
    const reminder = inbox.find((entry) => entry.type === "reminder.received");
    expect(reminder).toBeDefined();
    expect(reminder!.payload as ReminderPayload).toMatchObject({
      kind: "reminder",
      groupName: "Portugal, March",
      creditorName: "Seb",
      message: "Gentle nudge: €24.00 is quietly waiting to reach Seb.",
    });
  });

  it("writes no notification when the message goes out by hand", async () => {
    await spend("4800");
    await sendReminder(fixture.group.access, {
      toParticipantId: fixture.debtor.participantId,
      message: "A nudge.",
      logToActivity: true,
    });

    const inbox = await listNotifications(fixture.debtor.actor.userId);
    expect(inbox.filter((entry) => entry.type === "reminder.received")).toEqual(
      [],
    );
  });
});

describe("the limits", () => {
  it("refuses a second reminder inside a day", async () => {
    await spend("4800");
    const send = () =>
      sendReminder(fixture.group.access, {
        toParticipantId: fixture.debtor.participantId,
        message: "A nudge.",
        logToActivity: false,
      });

    await send();
    await expect(send()).rejects.toThrow(ReminderError);

    const rows = await getDb().select().from(reminders);
    expect(rows).toHaveLength(1);
  });

  it("allows another once the day has passed", async () => {
    await spend("4800");
    const yesterday = new Date(Date.now() - 25 * 60 * 60 * 1000);
    await sendReminder(
      fixture.group.access,
      {
        toParticipantId: fixture.debtor.participantId,
        message: "A nudge.",
        logToActivity: false,
      },
      { now: yesterday },
    );

    await expect(
      sendReminder(fixture.group.access, {
        toParticipantId: fixture.debtor.participantId,
        message: "Another nudge.",
        logToActivity: false,
      }),
    ).resolves.toMatchObject({ recipientName: "Jonas" });
  });

  /**
   * The recipient list is rebuilt inside the service, so a participant id that
   * never appeared on the sender's screen cannot be talked into a reminder.
   */
  it("refuses to remind somebody who owes nothing", async () => {
    const stranger = await addTestParticipant(fixture.group.groupId, "Robin");
    await spend("4800");

    await expect(
      sendReminder(fixture.group.access, {
        toParticipantId: stranger,
        message: "A nudge.",
        logToActivity: false,
      }),
    ).rejects.toThrow(ReminderError);
  });

  it("refuses an empty message", async () => {
    await spend("4800");
    await expect(
      sendReminder(fixture.group.access, {
        toParticipantId: fixture.debtor.participantId,
        message: "   ",
        logToActivity: false,
      }),
    ).rejects.toThrow(ReminderError);
  });
});
