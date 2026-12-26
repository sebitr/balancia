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
const comment = {
  kind: "comment",
  groupName: "Flat",
  expenseId: "e",
  description: "Call 0900 1234",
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
  entry({ type: "comment.mentioned", payload: comment }),
  entry({ type: "comment.replied", payload: comment }),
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

  it.each(LOCALES)("never repeats what an entry is called, in %s", (locale) => {
    const said = (["comment.mentioned", "comment.replied"] as const).map(
      (type) => waitingLine(entry({ type, payload: comment }), locale),
    );
    expect(said.join()).not.toContain("0900");
    expect(new Set(said).size).toBe(2);
  });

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

  it.each([
    ["spaces", " \n "],
    ["an Arabic letter mark", "\u061c"],
    ["zero-width characters", "\u200b\u200c\u200d\u2060\ufeff"],
    ["blank letters and variation selectors", "\u3164\ufe0f"],
  ])("says somebody when the name is nothing but %s", (_label, actorLabel) => {
    expect(waitingLine(entry({ actorLabel }), "en")).toBe(
      "Someone added you to Flat",
    );
  });

  it("takes invisible characters out of a name without parting it", () => {
    expect(
      waitingLine(entry({ actorLabel: "\u200dA\u200bd\u061ca\u200d" }), "en"),
    ).toBe("Ada added you to Flat");
  });

  it.each([
    ["a family", "Ada 👩‍👩‍👧"],
    ["a flag made of tags", "Ada 🏴󠁧󠁢󠁳󠁣󠁴󠁿"],
    ["a heart with its colour", "Ada ❤️"],
    ["a Persian name", "علی\u200cرضا"],
  ])("leaves %s whole", (_label, actorLabel) => {
    expect(waitingLine(entry({ actorLabel }), "en")).toBe(
      `${actorLabel} added you to Flat`,
    );
  });
});
