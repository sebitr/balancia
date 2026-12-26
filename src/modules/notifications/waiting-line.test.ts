import { describe, expect, it } from "vitest";
import { LOCALES } from "@/i18n/locales";
import type { NotificationEntry } from "./types";
import { waitingLine } from "./waiting-line";

/**
 * The one sentence an email spends on each thing that waits: who asks and
 * which group, in the reader's language, and nothing a sender could use to
 * say something else in this server's name.
 */

function entry(over: Partial<NotificationEntry>): NotificationEntry {
  return {
    id: "n",
    groupId: "g",
    type: "invitation.received",
    category: "invitations",
    entityType: "guest_invitation",
    entityId: "i",
    actorLabel: "Ada",
    payload: { kind: "invitation", groupName: "Flat", seatName: "Ben" },
    createdAt: new Date(0),
    readAt: null,
    ...over,
  };
}

const reminder = entry({
  type: "reminder.received",
  payload: {
    kind: "reminder",
    groupName: "Flat",
    debts: [{ amount: "4217", currency: "EUR" }],
    creditorName: "Ada",
    message: "Pay up, you old goat",
  },
});
const merge = {
  kind: "merge",
  groupName: "Flat",
  keptName: "Ben",
  mergedName: "Benji",
} as const;
const EMAILED = [
  reminder,
  entry({}),
  entry({
    payload: {
      kind: "invitation",
      groupName: "Flat",
      seatName: "Ben",
      existingSeat: true,
    },
  }),
  entry({ type: "merge.requested", payload: merge }),
  entry({ type: "merge.confirm_requested", payload: merge }),
];

describe("waitingLine", () => {
  it.each(LOCALES)("names who asks and the group, in %s", (locale) => {
    for (const one of EMAILED) {
      const line = waitingLine(one, locale);
      expect(line).toContain("Ada");
      expect(line).toContain("Flat");
    }
  });

  it.each(LOCALES)(
    "never repeats a reminder or its amount, in %s",
    (locale) => {
      const line = waitingLine(reminder, locale);
      expect(line).not.toContain("goat");
      expect(line).not.toMatch(/\d|€|EUR/);
    },
  );

  it("keeps a name on one line, in its own order, and no longer than a name", () => {
    const line = waitingLine(
      entry({
        actorLabel: "Ada\r\nBcc: x@example.test\u202e",
        payload: {
          kind: "invitation",
          groupName: "F".repeat(200),
          seatName: "Ben",
        },
      }),
      "en",
    );
    expect(line).toBe(
      `Ada Bcc: x@example.test added you to ${"F".repeat(59)}…`,
    );
  });

  it("says somebody when the name is nothing but spaces", () => {
    expect(waitingLine(entry({ actorLabel: " \n " }), "en")).toBe(
      "Someone added you to Flat",
    );
  });
});
