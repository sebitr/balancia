import { describe, expect, it } from "vitest";
import { IntlMessageFormat } from "intl-messageformat";
import { reminderDebtOf, renderNotification } from "./render";
import type {
  ExpensePayload,
  NotificationEntry,
  ReminderPayload,
} from "./types";
import en from "../../../messages/en.json";
import fr from "../../../messages/fr.json";

/**
 * What a notification says when it arrives.
 *
 * The facts are the title, rendered in the reader's language; a reminder's
 * body is the sender's own words, and the only thing taken out of it is the
 * link back to the screen the notification already opens. These tests run
 * against the shipped catalogue, so the sentence people actually receive is
 * the one being asserted.
 */

const translateIn =
  (catalogue: typeof en | typeof fr) =>
  (key: string, values?: Record<string, string | number>) => {
    const template = (catalogue.notifications as Record<string, string>)[key];
    return String(
      new IntlMessageFormat(template, catalogue === fr ? "fr" : "en").format(
        values,
      ),
    );
  };
const translate = translateIn(en);

function entry(payload: ReminderPayload): NotificationEntry {
  return {
    id: "n1",
    groupId: "g1",
    type: "reminder.received",
    category: "reminders",
    entityType: "participant",
    entityId: "p1",
    actorLabel: "Seb",
    payload,
    createdAt: new Date("2026-08-14T09:00:00Z"),
    readAt: null,
  };
}

function reminder(debts: ReminderPayload["debts"]): ReminderPayload {
  return {
    kind: "reminder",
    groupName: "Portugal, March",
    debts,
    creditorName: "Seb",
    message: "Gentle nudge: €24.00 is quietly waiting to reach Seb.",
  };
}

describe("a reminder arriving", () => {
  /**
   * A title is the half a lock screen cuts mid-word, so the sender's sentence
   * — written to be read whole — goes in the body, and the two facts worth
   * having at a glance go above it.
   */
  it("puts the facts in the title and the sender's sentence in the body", () => {
    const rendered = renderNotification(
      entry(reminder([{ amount: "2400", currency: "EUR" }])),
      translate,
      "en",
    );

    expect(rendered.title).toBe("€24.00 from Portugal, March");
    expect(rendered.body).toBe(
      "Gentle nudge: €24.00 is quietly waiting to reach Seb.",
    );
  });

  /** Nothing the reader needs may live only in the line that gets truncated. */
  it("keeps the title short enough to survive a lock screen", () => {
    const rendered = renderNotification(
      entry(reminder([{ amount: "2400", currency: "EUR" }])),
      translate,
      "en",
    );

    expect(rendered.title.length).toBeLessThan(48);
  });

  /**
   * French said "24,00 € dans Portugal, March": a figure and a place, and not
   * what either has to do with the reader. It says what is theirs to settle,
   * and for which group.
   */
  it("says in French what is left to settle, and for which group", () => {
    const rendered = renderNotification(
      entry(reminder([{ amount: "2400", currency: "EUR" }])),
      translateIn(fr),
      "fr",
    );

    // Intl spaces the euro sign with a narrow non-breaking space.
    expect(rendered.title.replace(/[  ]/g, " ")).toBe(
      "24,00 € à régler pour Portugal, March",
    );
    expect(rendered.title.length).toBeLessThan(48);
  });

  /** Two currencies, two figures: there is no rate here to merge them with. */
  it("names every currency the debt is in", () => {
    const rendered = renderNotification(
      entry(
        reminder([
          { amount: "2400", currency: "EUR" },
          { amount: "700", currency: "JPY" },
        ]),
      ),
      translate,
      "en",
    );

    expect(rendered.title).toContain("€24.00 and ¥700");
  });

  /**
   * Each currency keeps its own exponent through the join: yen has no minor
   * unit at all and the dinar has three, and a list is exactly where a shared
   * "two decimal places" assumption would show up.
   */
  it("gives each currency the decimals it actually has", () => {
    const rendered = renderNotification(
      entry(
        reminder([
          { amount: "24000", currency: "KWD" },
          { amount: "700", currency: "JPY" },
        ]),
      ),
      translate,
      "en",
    );

    // Intl holds a currency code to its number with a non-breaking space,
    // which is right on screen and unreadable in an assertion.
    expect(rendered.title.replaceAll(" ", " ")).toContain(
      "KWD 24.000 and ¥700",
    );
  });

  /**
   * Reminders sent before a person's debts were grouped carry a single amount.
   * Those rows are still in inboxes, and must still read as they read then.
   */
  it("still renders a notification written in the old single-amount shape", () => {
    const legacy = {
      kind: "reminder",
      groupName: "Portugal, March",
      amount: "2400",
      currency: "EUR",
      creditorName: "Seb",
      message: "A nudge.",
    } as unknown as ReminderPayload;

    const rendered = renderNotification(entry(legacy), translate, "en");

    expect(rendered.title).toContain("€24.00");
  });
});

/**
 * The figure the inbox's card sets apart from `lg`, in the debt's tone. The
 * same words as the title's, so the two drawings of one reminder agree.
 */
describe("what a reminder asks for, on its own", () => {
  it("names every currency, as the title does", () => {
    const one = entry(
      reminder([
        { amount: "2400", currency: "EUR" },
        { amount: "700", currency: "JPY" },
      ]),
    );

    expect(reminderDebtOf(one, "en")).toBe("€24.00 and ¥700");
    expect(renderNotification(one, translate, "en").title).toContain(
      reminderDebtOf(one, "en")!,
    );
  });

  it("writes the figure in the reader's own notation", () => {
    const one = entry(reminder([{ amount: "2400", currency: "EUR" }]));

    expect(
      reminderDebtOf(one, "en", { numberLocale: "de-CH" })?.replaceAll(
        " ",
        " ",
      ),
    ).toBe("EUR 24.00");
  });

  it("is nothing on any other kind, or on a reminder naming no amount", () => {
    const expense: NotificationEntry = {
      ...entry(reminder([])),
      type: "expense.created",
      payload: {
        kind: "expense",
        groupName: "Portugal, March",
        description: "Dinner",
        amount: "2400",
        currency: "EUR",
      } satisfies ExpensePayload,
    };

    expect(reminderDebtOf(expense, "en")).toBeNull();
    expect(reminderDebtOf(entry(reminder([])), "en")).toBeNull();
  });
});

/**
 * Where a notification says it came from.
 *
 * The group name alone is the whole title on every kind but a reminder, which
 * is enough inside the app and not enough on a lock screen among cards from
 * every other app on the phone.
 */
describe("naming the app in the title", () => {
  const expense: ExpensePayload = {
    kind: "expense",
    groupName: "Chalet",
    description: "Groceries",
    amount: "2400",
    currency: "EUR",
  };

  const expenseEntry: NotificationEntry = {
    id: "n2",
    groupId: "g1",
    type: "expense.created",
    category: "expenses",
    entityType: "expense",
    entityId: "e1",
    actorLabel: "Seb",
    payload: expense,
    createdAt: new Date("2026-08-14T09:00:00Z"),
    readAt: null,
  };

  it("joins the app's name to the group on a push", () => {
    const rendered = renderNotification(expenseEntry, translate, "en", {
      brand: "Balancia",
    });

    expect(rendered.title).toBe("Chalet - Balancia");
  });

  /** In the inbox the answer to "which app" is the page the reader is on. */
  it("leaves the title as the group name where the app is the context", () => {
    const rendered = renderNotification(expenseEntry, translate, "en");

    expect(rendered.title).toBe("Chalet");
  });

  /**
   * A reminder's title is already a sentence about a debt, not a bare label,
   * so it is the one kind the brand is not welded onto.
   */
  it("leaves a reminder's title alone", () => {
    const rendered = renderNotification(
      entry(reminder([{ amount: "2400", currency: "EUR" }])),
      translate,
      "en",
      { brand: "Balancia" },
    );

    expect(rendered.title).toBe("€24.00 from Portugal, March");
  });
});

/**
 * One wording, two shapes.
 *
 * The inbox gives the amount a column of its own so a screenful of them can be
 * read down as figures; a lock screen has no columns and needs the whole line.
 * Both come out of the same call, which is what stops the two surfaces
 * describing one event differently.
 */
describe("splitting the line for a surface that has a column for the amount", () => {
  const expense: ExpensePayload = {
    kind: "expense",
    groupName: "Chalet",
    description: "Raclette",
    amount: "2500",
    currency: "CHF",
  };

  function expenseEntry(type: NotificationEntry["type"]): NotificationEntry {
    return {
      id: "n3",
      groupId: "g1",
      type,
      category: "expenses",
      entityType: "expense",
      entityId: "e1",
      actorLabel: "Hervé",
      payload: expense,
      createdAt: new Date("2026-08-14T09:00:00Z"),
      readAt: null,
    };
  }

  it("keeps the amount out of the sentence and beside it instead", () => {
    const rendered = renderNotification(
      expenseEntry("expense.created"),
      translate,
      "en",
    );

    expect(rendered.sentence).toBe("Hervé added Raclette");
    // Intl holds the code to its number with a space of its own choosing.
    expect(rendered.amount?.replace(/\s/g, " ")).toBe("CHF 25.00");
  });

  /** The push message is the two halves joined, never a third phrasing. */
  it("writes the whole line into the body a push message sends", () => {
    const rendered = renderNotification(
      expenseEntry("expense.created"),
      translate,
      "en",
    );

    expect(rendered.body).toBe(`${rendered.sentence} · ${rendered.amount}`);
  });

  /**
   * A deleted expense has no figure to report. Naming what it was worth only
   * invites the reader to go looking for something that is not there.
   */
  it("gives a deletion no amount at all", () => {
    const rendered = renderNotification(
      expenseEntry("expense.deleted"),
      translate,
      "en",
    );

    expect(rendered.amount).toBeNull();
    expect(rendered.body).toBe("Hervé deleted Raclette");
  });

  /** A reminder's sentence is the sender's own, and carries no column. */
  it("leaves a reminder's authored message as the whole of it", () => {
    const rendered = renderNotification(
      entry(reminder([{ amount: "2400", currency: "EUR" }])),
      translate,
      "en",
    );

    expect(rendered.amount).toBeNull();
    expect(rendered.sentence).toBe(rendered.body);
  });
});

/**
 * The link the sender's message ends on.
 *
 * A reminder is composed to be handed to a chat app, so the group's address
 * rides on the last line. Arriving as a notification it has made no such
 * journey — the card opens that very group when tapped — and the URL is left
 * standing under two sentences as the only thing on the screen a person has to
 * read past. It comes off here, which is also what cleans up every reminder
 * already stored with one.
 */
describe("a reminder that ends on a link home", () => {
  const withLink = (message: string): ReminderPayload => ({
    ...reminder([{ amount: "2400", currency: "EUR" }]),
    message,
  });

  it("drops the address of the screen it already opens", () => {
    const rendered = renderNotification(
      entry(
        withLink(
          "Scientific fact: settling is quick.\nhttps://balancia.app/groups/g1",
        ),
      ),
      translate,
      "en",
    );

    expect(rendered.sentence).toBe("Scientific fact: settling is quick.");
    expect(rendered.body).toBe("Scientific fact: settling is quick.");
  });

  it("drops it written as a path, the way the composer writes it", () => {
    const rendered = renderNotification(
      entry(withLink("Still open.\n/groups/g1")),
      translate,
      "en",
    );

    expect(rendered.sentence).toBe("Still open.");
  });

  /** Somebody else's link is something the sender chose to say. */
  it("keeps a link that points somewhere else", () => {
    const message = "The receipt is here.\nhttps://example.com/receipt.pdf";
    const rendered = renderNotification(
      entry(withLink(message)),
      translate,
      "en",
    );

    expect(rendered.sentence).toBe(message);
  });

  /** A message that is only a link still has to say something. */
  it("keeps it when the link is the whole message", () => {
    const rendered = renderNotification(
      entry(withLink("https://balancia.app/groups/g1")),
      translate,
      "en",
    );

    expect(rendered.sentence).toBe("https://balancia.app/groups/g1");
  });
});

/**
 * Where a settlement lands.
 *
 * `/balances` is not a route and never has been, so every payment notification
 * opened a 404 on a screen that says nothing went wrong.
 */
describe("the destination of a payment notification", () => {
  it("opens the screen that lists the balances", () => {
    const rendered = renderNotification(
      {
        id: "n4",
        groupId: "g1",
        type: "settlement.created",
        category: "settlements",
        entityType: "settlement",
        entityId: "s1",
        actorLabel: "Alice",
        payload: {
          kind: "settlement",
          groupName: "Chalet",
          amount: "12000",
          currency: "CHF",
          direction: "incoming",
          counterpartName: "Alice",
        },
        createdAt: new Date("2026-08-14T09:00:00Z"),
        readAt: null,
      },
      translate,
      "en",
    );

    expect(rendered.url).toBe("/groups/g1/settle");
  });
});

/**
 * Who a changed or deleted payment was between.
 *
 * The counterpart is the reader's opposite number, so on an incoming payment
 * it is the payer — and the payer is usually also the one who touches it.
 * Naming them produced "Adrien removed a payment with Adrien", which reads as
 * two people and tells the reader nothing about which side they were on.
 */
describe("a payment being changed or deleted", () => {
  function touched(
    type: "settlement.updated" | "settlement.deleted",
    direction: "incoming" | "outgoing",
    counterpartName: string,
  ): NotificationEntry {
    return {
      id: "n5",
      groupId: "g1",
      type,
      category: "settlements",
      entityType: "settlement",
      entityId: "s1",
      actorLabel: "Adrien",
      payload: {
        kind: "settlement",
        groupName: "Maroc 2026",
        amount: "38500",
        currency: "AED",
        direction,
        counterpartName,
      },
      createdAt: new Date("2026-08-25T19:46:00Z"),
      readAt: null,
    };
  }

  it("says a deletion took money that was coming to the reader", () => {
    const rendered = renderNotification(
      touched("settlement.deleted", "incoming", "Adrien"),
      translate,
      "en",
    );

    expect(rendered.sentence).toBe("Adrien removed a repayment to you");
  });

  it("names the counterpart when the reader was the one paying", () => {
    const rendered = renderNotification(
      touched("settlement.deleted", "outgoing", "Chloé"),
      translate,
      "en",
    );

    expect(rendered.sentence).toBe("Adrien removed your repayment to Chloé");
  });

  it("says a change touched money that was coming to the reader", () => {
    const rendered = renderNotification(
      touched("settlement.updated", "incoming", "Adrien"),
      translate,
      "en",
    );

    expect(rendered.sentence).toBe("Adrien changed a repayment to you");
  });

  it("names the counterpart when a change was to the reader's own payment", () => {
    const rendered = renderNotification(
      touched("settlement.updated", "outgoing", "Chloé"),
      translate,
      "en",
    );

    expect(rendered.sentence).toBe("Adrien changed your repayment to Chloé");
  });
});

/**
 * French wrote "{description} a été ajoutée automatiquement", agreeing with a
 * "dépense" the sentence never named — and "Loyer a été ajoutée" is wrong for
 * the commonest recurring expense there is. A noun phrase agrees with nothing.
 */
describe("a recurring expense added on its own", () => {
  const rent: NotificationEntry = {
    id: "n5",
    groupId: "g1",
    type: "recurring.generated",
    category: "recurring",
    entityType: "expense",
    entityId: "e9",
    actorLabel: null,
    payload: {
      kind: "recurring",
      groupName: "Coloc",
      description: "Loyer",
      amount: "120000",
      currency: "EUR",
    },
    createdAt: new Date("2026-08-14T09:00:00Z"),
    readAt: null,
  };

  it("says so in either language without agreeing with the rule's name", () => {
    expect(renderNotification(rent, translate, "en").sentence).toBe(
      "Loyer was added automatically",
    );
    expect(renderNotification(rent, translateIn(fr), "fr").sentence).toBe(
      "Ajout automatique : Loyer",
    );
  });
});

describe("a recurring expense that has stopped", () => {
  const stopped = (names: string[]): NotificationEntry => ({
    id: "n6",
    groupId: "g1",
    type: "recurring.stopped",
    category: "recurring",
    entityType: "recurring_expense",
    entityId: "r1",
    actorLabel: null,
    payload: {
      kind: "recurringStopped",
      groupName: "Coloc",
      description: "Loyer",
      names,
    },
    createdAt: new Date("2026-08-14T09:00:00Z"),
    readAt: null,
  });

  it("says who left, and opens the screen that can fix it", () => {
    const line = renderNotification(stopped(["Quentin"]), translate, "en");
    expect(line.sentence).toBe(
      "Loyer has stopped, because Quentin has left. Edit who shares it.",
    );
    expect(line.amount).toBeNull();
    expect(line.url).toBe("/groups/g1/recurring");
  });

  it("agrees with two people, in the reader's language", () => {
    expect(
      renderNotification(stopped(["Ada", "Léa"]), translateIn(fr), "fr")
        .sentence,
    ).toBe(
      "Plus d’ajout automatique pour Loyer\u00a0: Ada et Léa ont quitté le groupe. Modifie le partage.",
    );
  });
});

describe("a request for a seat, and the answer to one", () => {
  function request(
    type: "invitation.received" | "invitation.declined",
  ): NotificationEntry {
    return {
      id: "n2",
      groupId: "g-ski",
      type,
      category: "invitations",
      entityType: "guest_invitation",
      entityId: "inv-1",
      actorLabel: type === "invitation.received" ? "Ada" : "Blaise",
      payload:
        type === "invitation.received"
          ? { kind: "invitation", groupName: "Ski trip", seatName: "Blaise" }
          : {
              kind: "invitationDeclined",
              groupName: "Ski trip",
              seatName: "Blaise",
            },
      createdAt: new Date("2026-12-14T09:00:00Z"),
      readAt: null,
    };
  }

  /**
   * A request can reach the wrong account, so it names the group and who
   * asked, and no money (§8, answer 7) — and it opens the inbox where its
   * Accept and Not me are, not a group the reader is not in yet.
   */
  it("asks without a figure, and lands on the inbox", () => {
    const rendered = renderNotification(
      request("invitation.received"),
      translate,
      "en",
    );

    expect(rendered.body).toBe("Ada added you to Ski trip");
    expect(rendered.amount).toBeNull();
    expect(rendered.url).toBe("/notifications");
  });

  it("asks about a place already in the group by its name, still without a figure", () => {
    const entry: NotificationEntry = {
      ...request("invitation.received"),
      payload: {
        kind: "invitation",
        groupName: "Flat",
        seatName: "Ben",
        existingSeat: true,
      },
    };

    const english = renderNotification(entry, translate, "en");
    const french = renderNotification(entry, translateIn(fr), "fr");

    expect(english.body).toBe("Ada asks if you are Ben in Flat");
    expect(french.body).toBe("Ada te demande si tu es Ben dans Flat");
    expect(english.amount).toBeNull();
    expect(english.url).toBe("/notifications");
  });

  it("names the group and day a copy was made from (S5)", () => {
    const entry: NotificationEntry = {
      ...request("invitation.received"),
      payload: {
        kind: "invitation",
        groupName: "Ski trip (3 Mar)",
        seatName: "Ben",
        existingSeat: true,
        copyOf: { name: "Ski trip", asOf: "2026-03-03" },
      },
    };

    const english = renderNotification(entry, translate, "en");
    const french = renderNotification(entry, translateIn(fr), "fr");

    expect(english.body).toBe(
      "Ada made a copy of Ski trip as on March 3. Take your place as Ben?",
    );
    expect(french.body).toBe(
      "Ada a fait une copie du groupe Ski trip tel qu’il était le 3 mars. Reprendre ta place, Ben\u00a0?",
    );
    expect(english.amount).toBeNull();
    expect(english.url).toBe("/notifications");
  });

  it("tells the inviter, in French too, and opens the group's people", () => {
    const english = renderNotification(
      request("invitation.declined"),
      translate,
      "en",
    );
    const french = renderNotification(
      request("invitation.declined"),
      translateIn(fr),
      "fr",
    );

    expect(english.body).toBe(
      "Blaise says the invitation to Ski trip wasn't for them",
    );
    expect(french.body).toBe(
      "Blaise indique que l’invitation à Ski trip ne lui était pas destinée",
    );
    expect(english.url).toBe("/groups/g-ski/members");
  });
});

/*
 * The two merge requests (the owner's ruling of 2026-12-15): each a kind of
 * its own, opening the inbox where its card is, and naming the two places by
 * the names the group has for them — never an account.
 */
describe("a request to merge two places", () => {
  function merge(
    type: "merge.requested" | "merge.confirm_requested",
    actorLabel: string,
  ): NotificationEntry {
    return {
      id: "n3",
      groupId: "g1",
      type,
      category: "invitations",
      entityType: "place_merge",
      entityId: "m1",
      actorLabel,
      payload: {
        kind: "merge",
        groupName: "Flat",
        keptName: "Ben",
        mergedName: "Benji",
      },
      createdAt: new Date("2026-12-15T09:00:00Z"),
      readAt: null,
    };
  }

  it("asks the account holder whether the other place is them too", () => {
    const rendered = renderNotification(
      merge("merge.requested", "Ada"),
      translate,
      "en",
    );
    expect(rendered.title).toBe("Flat");
    expect(rendered.body).toBe("Ada asks if Benji is also you in Flat");
    expect(rendered.url).toBe("/notifications");
    expect(rendered.amount).toBeNull();
  });

  it("asks an owner to confirm, in French too", () => {
    expect(
      renderNotification(
        merge("merge.confirm_requested", "Ben"),
        translate,
        "en",
      ).body,
    ).toBe("Ben asks to merge Benji into their place");
    expect(
      renderNotification(
        merge("merge.confirm_requested", "Ben"),
        translateIn(fr),
        "fr",
      ).body,
    ).toBe(
      fr.notifications.mergeConfirmRequested
        .replace("{actor}", "Ben")
        .replace("{from}", "Benji"),
    );
  });
});

/**
 * A comment names who and on what, and leads to it. Its words stay in the app:
 * they can be edited or taken back, and a lock screen cannot.
 */
describe("a comment", () => {
  const comment = (
    type: "comment.created" | "comment.mentioned" | "comment.replied",
  ): NotificationEntry => ({
    id: "n5",
    groupId: "g1",
    type,
    category: "comments",
    entityType: "comment",
    entityId: "c1",
    actorLabel: "Grace",
    payload: {
      kind: "comment",
      groupName: "Lisbon",
      expenseId: "e1",
      description: "Hotel",
    },
    createdAt: new Date("2026-12-26T09:00:00Z"),
    readAt: null,
  });

  it.each([
    ["comment.created", "Grace commented on Hotel"],
    ["comment.mentioned", "Grace mentioned you in a comment on Hotel"],
    ["comment.replied", "Grace replied to your comment on Hotel"],
  ] as const)("says what %s is to the reader", (type, sentence) => {
    const rendered = renderNotification(comment(type), translate, "en");
    expect(rendered).toMatchObject({
      sentence,
      body: sentence,
      amount: null,
      url: "/groups/g1/expenses/e1#comments",
    });
  });
});
