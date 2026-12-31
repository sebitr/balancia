import { describe, expect, it } from "vitest";
import { createTranslator } from "use-intl/core";
import de from "../../../messages/de.json";
import en from "../../../messages/en.json";
import fr from "../../../messages/fr.json";
import type { ActivityEntry } from "@/modules/activity/service";
import {
  actorOf,
  describeActivity,
  wordActivity,
  type ActivityReader,
  type ActivityTranslate,
  type ActivityWords,
} from "./describe";

/**
 * The words of an activity line, against the real catalogues.
 *
 * Most of what is asserted here is the line as it is read out: the act, what
 * it was about, what that came to and what it was, with commas between. That
 * one string holds every part in order. The parts themselves are asserted
 * where a part has something of its own to get right: an arrow, a strike.
 */

const SAM = "8f0b6e3c-9a4d-4e0a-b9a1-000000000001";
const MARTA = "8f0b6e3c-9a4d-4e0a-b9a1-000000000002";
const ADA = "8f0b6e3c-9a4d-4e0a-b9a1-000000000003";
const OTTO = "8f0b6e3c-9a4d-4e0a-b9a1-000000000004";
const NINA = "8f0b6e3c-9a4d-4e0a-b9a1-000000000005";
const GONE = "8f0b6e3c-9a4d-4e0a-b9a1-0000000000ff";

const NAMES = new Map([
  [SAM, "Sam"],
  [MARTA, "Marta"],
  [ADA, "Ada"],
]);

type Locale = "en" | "fr" | "de";
const MESSAGES = { en, fr, de };
const NOTATION = { en: "en-GB", fr: "fr-FR", de: "de-DE" };

function translator(locale: Locale) {
  return createTranslator({
    locale,
    messages: MESSAGES[locale],
    namespace: "activity",
  }) as unknown as ActivityTranslate;
}

function repayment(
  overrides: Partial<ActivityEntry> = {},
  metadata: Record<string, unknown> = {},
): ActivityEntry {
  return {
    id: "a1",
    action: "settlement.created",
    entityType: "settlement",
    entityId: "s1",
    metadata: {
      amount: "3000",
      currency: "EUR",
      from: SAM,
      to: MARTA,
      ...metadata,
    },
    actorLabel: "Ada",
    actorType: "user",
    actorParticipantId: OTTO,
    createdAt: new Date("2026-09-01T10:00:00Z"),
    ...overrides,
  };
}

/** An event with only what a test is about written down. */
function event(
  action: ActivityEntry["action"],
  metadata: Record<string, unknown> | null,
  overrides: Partial<ActivityEntry> = {},
): ActivityEntry {
  return {
    id: "a1",
    action,
    entityType: action.split(".")[0] ?? "expense",
    entityId: "e1",
    metadata,
    actorLabel: "Ada",
    actorType: "user",
    actorParticipantId: ADA,
    createdAt: new Date("2026-09-01T10:00:00Z"),
    ...overrides,
  };
}

function reader(you: string | null, locale: Locale = "en"): ActivityReader {
  return { you, names: NAMES, locale: NOTATION[locale], language: locale };
}

const line = (
  entry: ActivityEntry,
  you: string | null = NINA,
  locale: Locale = "en",
) => describeActivity(entry, translator(locale), reader(you, locale));

const parts = (
  entry: ActivityEntry,
  you: string | null = NINA,
  locale: Locale = "en",
): ActivityWords =>
  wordActivity(entry, translator(locale), reader(you, locale));

/**
 * French typography, written plainly: a non-breaking space before `:` and
 * `€`, and a narrow one between thousands. The catalogue and the number format
 * both set them, and a test that typed them out would carry characters nobody
 * can see.
 */
function typeset(text: string): string {
  return text
    .replace(/ ([:€])/g, "\u00a0$1")
    .replace(/(\d) (\d{3})/g, "$1\u202f$2");
}

describe("the parts of a line", () => {
  const DINNER = { description: "Dinner", amount: "3000", currency: "EUR" };

  it("keeps the act, the entry and its amount apart", () => {
    expect(parts(event("expense.created", DINNER))).toEqual({
      sentence: "added an expense",
      detail: "Dinner",
      amount: "€30.00",
      note: null,
      struck: false,
      assistant: false,
    });
  });

  it("strikes what was deleted, and nothing else", () => {
    expect(parts(event("expense.deleted", DINNER)).struck).toBe(true);
    expect(parts(event("recurring.deleted", DINNER)).struck).toBe(true);
    expect(parts(repayment({ action: "settlement.deleted" })).struck).toBe(
      true,
    );
    expect(parts(event("expense.restored", DINNER)).struck).toBe(false);
  });

  it("draws an arrow between two people, and reads a word", () => {
    expect(parts(repayment())).toMatchObject({
      detail: "Sam → Marta",
      spokenDetail: "Sam to Marta",
    });
  });

  it("names the action itself for one it has no words for", () => {
    const unknown = event(
      "expense.teleported" as ActivityEntry["action"],
      null,
    );
    expect(line(unknown)).toBe("expense.teleported");
  });
});

/**
 * Whose repayment, in the sentence; who paid whom, under it. "recorded a
 * repayment" alone said nothing a reader could use.
 */
describe("a repayment", () => {
  it("names who paid whom, and how much", () => {
    expect(line(repayment())).toBe(
      "recorded a repayment, Sam to Marta, €30.00",
    );
    expect(line(repayment(), MARTA)).toBe(
      "recorded a repayment, Sam to you, €30.00",
    );
  });

  it("says your where the reader paid, whoever wrote it down", () => {
    expect(line(repayment(), SAM)).toBe(
      "recorded your repayment, You to Marta, €30.00",
    );
  });

  /** "Sam recorded Sam's repayment" is the sentence this avoids. */
  it("says their when the payer recorded it themselves", () => {
    const own = repayment({ actorLabel: "Sam", actorParticipantId: SAM });

    expect(line(own)).toBe("recorded their repayment, Sam to Marta, €30.00");
    expect(line(own, SAM)).toBe(
      "recorded your repayment, You to Marta, €30.00",
    );
    expect(line(own, SAM, "fr")).toBe(
      typeset("as enregistré ton remboursement, Toi à Marta, 30,00 €"),
    );
    expect(line(own, NINA, "de")).toBe(
      typeset("hat die eigene Rückzahlung erfasst, Sam an Marta, 30,00 €"),
    );
  });

  it("names nobody when one of the two cannot be found", () => {
    expect(line(repayment({}, { to: GONE }))).toBe(
      "recorded a repayment, €30.00",
    );
    const old = repayment({ metadata: { amount: "3000", currency: "EUR" } });
    expect(line(old)).toBe("recorded a repayment, €30.00");
  });

  it("leaves out an amount that will not read", () => {
    expect(line(repayment({}, { amount: 30 }))).toBe(
      "recorded a repayment, Sam to Marta",
    );
    expect(line(repayment({}, { currency: "QQQ" }))).toBe(
      "recorded a repayment, Sam to Marta",
    );
  });

  it("says it of an edit, a deletion and a restore too", () => {
    expect(line(repayment({ action: "settlement.updated" }))).toBe(
      "edited a repayment, Sam to Marta, €30.00",
    );
    expect(line(repayment({ action: "settlement.deleted" }), MARTA)).toBe(
      "deleted a repayment, Sam to you, €30.00",
    );
    expect(line(repayment({ action: "settlement.restored" }), SAM)).toBe(
      "restored your repayment, You to Marta, €30.00",
    );
  });

  it("says what an edited one was, and not when it is that still", () => {
    const edited = repayment(
      { action: "settlement.updated" },
      { amount: "4000", before: { amount: "3000", currency: "EUR" } },
    );
    expect(parts(edited).note).toBe("was €30.00");
    expect(parts(edited, NINA, "fr").note).toBe(typeset("avant : 30,00 €"));

    const touched = repayment(
      { action: "settlement.updated" },
      { before: { amount: "3000", currency: "EUR" } },
    );
    expect(parts(touched).note).toBeNull();
  });
});

/**
 * The scheduler and the import worker store a label where a name goes, and the
 * feed printed it: "Scheduled generated a recurring expense". The app did that
 * work, so the app is named, in its own words for what it did.
 */
describe("work the app does on its own", () => {
  const byTheApp = {
    actorLabel: "Scheduled",
    actorType: "system" as const,
    actorParticipantId: null,
  };

  it("names Balancia for an expense a recurring rule added", () => {
    const rent = event(
      "recurring.generated",
      { description: "Rent", occurrenceDate: "2026-09-01" },
      byTheApp,
    );
    expect(actorOf(rent, translator("en"))).toBe("Balancia");
    expect(line(rent)).toBe("added an expense automatically, Rent");
    expect(line(rent, NINA, "fr")).toBe(
      "a ajouté automatiquement une dépense, Rent",
    );
  });

  it("names Balancia for an import, which the worker finishes", () => {
    const run = event(
      "import.completed",
      { imported: 12, skipped: 0, failed: 0 },
      { ...byTheApp, actorLabel: "Import", actorType: "user" },
    );
    expect(actorOf(run, translator("en"))).toBe("Balancia");
    expect(line(run)).toBe("imported a file");
  });
});

/**
 * Somebody arriving with an account writes `member.added` as their own actor,
 * and its plain phrase made "Ada added someone to the group" of Ada joining.
 */
describe("somebody joining with an account", () => {
  const joined = (metadata: Record<string, unknown> | null) =>
    event("member.added", metadata, { entityId: ADA });

  it("says which way they came in", () => {
    expect(line(joined({ via: "join_link", claimed: true }))).toBe(
      "joined through the group link",
    );
    expect(line(joined({ via: "guest_link" }))).toBe(
      "replaced their personal link with an account",
    );
    for (const via of ["address", "request"]) {
      expect(line(joined({ via }))).toBe(
        "connected their account to the group",
      );
    }
  });

  it("agrees with the reader when it was them", () => {
    expect(line(joined({ via: "guest_link" }), ADA)).toBe(
      "replaced your personal link with an account",
    );
    expect(line(joined({ via: "join_link" }), ADA, "de")).toBe(
      "bist über den Gruppenlink beigetreten",
    );
  });

  it("keeps the plain phrase for an event that never said how", () => {
    expect(line(joined(null))).toBe("added someone to the group");
  });
});

/**
 * Turning an expense into a repayment, or back, is one act and two events.
 * `listGroupActivity` folds the pair into the entry that still stands, carrying
 * the deleted one as `replaces`; the line says what it is, over what it was.
 */
describe("a change of type", () => {
  const dinner = {
    action: "expense.deleted" as const,
    entityType: "expense",
    entityId: "e1",
    metadata: { description: "Dinner", amount: "6000", currency: "EUR" },
  };

  it("says an expense became a repayment, and between whom", () => {
    const folded = repayment({ replaces: dinner });
    expect(line(folded, MARTA)).toBe(
      "turned an expense into a repayment, Sam to you, €30.00, was Dinner",
    );
    expect(line(folded, NINA, "fr")).toBe(
      typeset(
        "a transformé une dépense en remboursement, Sam à Marta, 30,00 €, avant : Dinner",
      ),
    );
  });

  it("says a repayment became an entry, with what it was", () => {
    const folded = event(
      "expense.created",
      { description: "Taxi", amount: "2500", currency: "EUR" },
      {
        replaces: {
          action: "settlement.deleted",
          entityType: "settlement",
          entityId: "s1",
          metadata: { amount: "3000", currency: "EUR", replacedBy: "e1" },
        },
      },
    );
    expect(line(folded)).toBe(
      "turned a repayment into an expense, Taxi, €25.00, was €30.00",
    );
  });

  it("says the same of an entry that was changed back", () => {
    expect(
      line({
        ...repayment({ replaces: dinner }),
        action: "settlement.restored",
      }),
    ).toMatch(/^turned an expense into a repayment,/);
    expect(
      line(
        event(
          "expense.restored",
          { description: "Taxi", amount: "2500", currency: "EUR" },
          {
            replaces: {
              action: "settlement.deleted",
              entityType: "settlement",
              entityId: "s1",
              metadata: { amount: "2500", currency: "EUR", replacedBy: "e1" },
            },
          },
        ),
      ),
    ).toBe("turned a repayment into an expense, Taxi, €25.00");
  });

  it("does not call an income an expense", () => {
    const salary = repayment({
      replaces: {
        ...dinner,
        metadata: { ...dinner.metadata, direction: "in" },
      },
    });
    expect(line(salary)).toMatch(/^turned an income entry into a repayment,/);
  });

  it("still names the entry when the two people cannot be named", () => {
    expect(line(repayment({ replaces: dinner }, { to: GONE }))).toBe(
      "turned an expense into a repayment, Dinner, €30.00",
    );
  });
});

/**
 * An edit says what it changed. The event records which parts moved, and what
 * the figure and the name were.
 */
describe("an edited expense", () => {
  const edit = (
    metadata: Record<string, unknown>,
    overrides: Partial<ActivityEntry> = {},
  ) =>
    event(
      "expense.updated",
      { description: "Dinner", amount: "3600", currency: "EUR", ...metadata },
      overrides,
    );
  const before = { description: "Dinner", amount: "3000", currency: "EUR" };

  it("says what the amount is and was when it moved", () => {
    const moved = edit({ changed: ["amount"], before });
    expect(line(moved)).toBe("changed the amount, Dinner, €36.00, was €30.00");
    expect(line(moved, ADA, "fr")).toBe(
      typeset("as changé le montant, Dinner, 36,00 €, avant : 30,00 €"),
    );
  });

  it("has a verb of its own for each field, and no amount beside it", () => {
    const said = (field: string, direction = "out") =>
      line(edit({ changed: [field], direction }));
    expect(said("date")).toBe("changed the date, Dinner");
    expect(said("category")).toBe("changed the category, Dinner");
    expect(said("payers")).toBe("changed who paid, Dinner");
    expect(said("payers", "in")).toBe("changed who received the money, Dinner");
    expect(said("split")).toBe("changed the split, Dinner");
    expect(said("notes")).toBe("edited the notes, Dinner");
    expect(said("receipts")).toBe("updated the receipts, Dinner");
  });

  it("says a rename as one, over what it was called", () => {
    const renamed = edit({
      description: "Dinner at Luigi's",
      changed: ["description"],
      before,
    });
    expect(line(renamed)).toBe(
      "renamed an expense, Dinner at Luigi's, was Dinner",
    );
  });

  it("says which way a change of direction went", () => {
    expect(line(edit({ changed: ["direction"], direction: "in" }))).toBe(
      "turned an expense into income, Dinner, €36.00",
    );
    expect(line(edit({ changed: ["direction"], direction: "out" }))).toBe(
      "turned income into an expense, Dinner, €36.00",
    );
  });

  it("lists two or three, in the language's own list", () => {
    const several = edit({ changed: ["date", "amount", "payers"], before });
    expect(line(several)).toBe(
      "changed the amount, who paid, and the date, Dinner, €36.00, was €30.00",
    );
    expect(parts(several, NINA, "fr").sentence).toBe(
      "a modifié le montant, le payeur et la date",
    );
    expect(parts(several, NINA, "de").sentence).toBe(
      "hat Betrag, Zahler und Datum geändert",
    );
  });

  it("names two and counts the rest from four", () => {
    const many = edit({
      changed: ["description", "amount", "date", "category", "notes"],
      before,
    });
    expect(parts(many).sentence).toBe(
      "changed the amount, the date, and 3 other details",
    );
    expect(parts(many, NINA, "fr").sentence).toBe(
      "a modifié le montant, la date et 3 autres détails",
    );
  });

  it("keeps to the plain line for an edit that recorded nothing", () => {
    expect(line(edit({}))).toBe("edited an expense, Dinner, €36.00");
    expect(line(edit({ changed: [] }))).toBe(
      "edited an expense, Dinner, €36.00",
    );
  });

  it("ignores a field a newer version recorded and this one cannot word", () => {
    expect(line(edit({ changed: ["somethingNew", "date"] }))).toBe(
      "changed the date, Dinner",
    );
  });
});

describe("an income", () => {
  const salary = {
    description: "Salary",
    amount: "300000",
    currency: "EUR",
    direction: "in",
  };

  it("is never called an expense", () => {
    expect(line(event("expense.created", salary))).toBe(
      "added income, Salary, €3,000.00",
    );
    expect(line(event("expense.deleted", salary), NINA, "fr")).toBe(
      typeset("a supprimé un revenu, Salary, 3 000,00 €"),
    );
    expect(
      line(event("recurring.generated", salary, { actorType: "system" })),
    ).toBe("added income automatically, Salary, €3,000.00");
  });
});

describe("the same action id, said for what it was", () => {
  it("tells pausing a recurring expense from resuming it", () => {
    expect(
      line(event("recurring.updated", { description: "Rent", paused: true })),
    ).toBe("paused a recurring expense, Rent");
    expect(
      line(
        event("recurring.updated", { description: "Rent", paused: false }),
        NINA,
        "fr",
      ),
    ).toBe("a repris une dépense récurrente, Rent");
  });

  it("does not say a group was archived when it was taken out of the archive", () => {
    expect(line(event("group.archived", { archived: true }))).toBe(
      "archived the group",
    );
    expect(line(event("group.archived", { archived: false }))).toBe(
      "unarchived the group",
    );
  });
});

describe("the group's own lines", () => {
  it("names the group it created", () => {
    expect(line(event("group.created", { name: "Lisbon" }))).toBe(
      "created the group, Lisbon",
    );
    expect(line(event("group.created", null))).toBe("created the group");
  });

  it("says what a restored group was made from, and as of when", () => {
    const restored = event("group.created", {
      name: "Lisbon (9 Oct 2026)",
      restoredFrom: { name: "Lisbon", asOf: "2026-10-09" },
    });
    // With the reader's own notation for the day, when the caller has it.
    expect(
      describeActivity(restored, translator("en"), {
        ...reader(NINA),
        day: (plain) => `<${plain}>`,
      }),
    ).toBe(
      "made this group from an earlier version, Lisbon, as it was on <2026-10-09>",
    );
    // Without, the day written out in the screen's language.
    expect(line(restored, NINA, "fr")).toBe(
      "a créé ce groupe à partir d’une version précédente, Lisbon, tel qu’il était le 9 octobre 2026",
    );
    // A restore whose source is unreadable is still the group's creation.
    expect(
      line(event("group.created", { name: "Lisbon", restoredFrom: "x" })),
    ).toBe("created the group, Lisbon");
  });

  it("says, in the original, that a copy was made and of which day (S6)", () => {
    const copied = event("group.copied", { asOf: "2026-03-03" });
    expect(line(copied, NINA, "fr")).toBe(
      "a fait une copie du groupe, tel qu’il était le 3 mars 2026",
    );
    // "Tu a fait" is what this line once said.
    expect(line(copied, ADA, "fr")).toMatch(/^as fait une copie/);
    expect(line(copied, ADA, "de")).toMatch(/^hast eine Kopie/);
    expect(line(event("group.copied", {}))).toBe("made a copy of the group");
  });

  it("says one changed setting by name, and a rename with what it was", () => {
    expect(
      line(
        event("group.updated", {
          name: "Lisbon 2027",
          changed: ["name"],
          previousName: "Lisbon",
        }),
      ),
    ).toBe("renamed the group, Lisbon 2027, was Lisbon");
    expect(
      line(
        event("group.updated", {
          name: "Lisbon",
          timezone: "Europe/Lisbon",
          changed: ["timezone"],
        }),
      ),
    ).toBe("changed the group’s time zone, Europe/Lisbon");
  });

  it("lists several settings, and falls back for an old save", () => {
    const both = event("group.updated", {
      name: "Lisbon 2027",
      changed: ["name", "icon"],
    });
    expect(line(both)).toBe("updated the group settings, Name and icon");
    expect(line(both, NINA, "fr")).toBe(
      "a mis à jour les paramètres du groupe, Nom et icône",
    );
    expect(line(event("group.updated", { name: "Lisbon" }))).toBe(
      "updated the group settings",
    );
  });
});

describe("a person's line", () => {
  const renamed = event("participant.updated", {
    displayName: "Robert",
    previousName: "Bob",
  });

  it("says a rename as one when the event kept the old name", () => {
    expect(line(renamed)).toBe("renamed Bob to Robert");
    expect(line(renamed, NINA, "fr")).toBe("a renommé Bob en Robert");
    expect(line(event("participant.updated", { displayName: "Bob" }))).toBe(
      "updated Bob’s details",
    );
  });

  it("does not name somebody twice who changed their own", () => {
    const own = { ...renamed, entityId: ADA };
    expect(line(own)).toBe("changed their name, Robert, was Bob");
    expect(line(own, ADA)).toBe("changed your name, Robert, was Bob");
    expect(line({ ...own, metadata: { displayName: "Ada" } }, ADA, "fr")).toBe(
      "as mis à jour tes informations",
    );
  });

  it("tells leaving from being removed", () => {
    const removed = event("participant.removed", { displayName: "Bob" });
    expect(line(removed)).toBe("removed Bob from the group");
    expect(line({ ...removed, entityId: ADA })).toBe("left the group");
    expect(line({ ...removed, entityId: ADA }, ADA, "fr")).toBe(
      "as quitté le groupe",
    );
  });

  it("names who was reminded, as the group knows them now", () => {
    const reminded = event(
      "reminder.sent",
      { recipient: "Marta (old)" },
      { entityType: "participant", entityId: MARTA },
    );
    expect(line(reminded)).toBe("sent Marta a reminder");
    expect(line(reminded, MARTA)).toBe("sent you a reminder");
    expect(line(reminded, NINA, "fr")).toBe("a relancé Marta");
    expect(line(reminded, MARTA, "fr")).toBe("t’a envoyé une relance");
  });

  it("says who agreed to a merge, and your to whoever made it", () => {
    const merged = event("participant.merged", {
      displayName: "Benji",
      ownerName: "Sam",
      ownerParticipantId: SAM,
    });
    expect(line(merged)).toBe(
      "merged Benji into their place, confirmed by Sam",
    );
    expect(line(merged, SAM)).toBe(
      "merged Benji into their place, confirmed by you",
    );
    expect(line(merged, ADA)).toBe(
      "merged Benji into your place, confirmed by Sam",
    );
  });
});

describe("an import", () => {
  const run = (metadata: Record<string, unknown>) =>
    event("import.completed", metadata, { entityType: "import_run" });

  it("says how many entries came in, from what, and what did not", () => {
    expect(line(run({ fileName: "trip.csv", imported: 42, failed: 0 }))).toBe(
      "imported 42 entries, trip.csv",
    );
    expect(line(run({ fileName: "trip.csv", imported: 1, failed: 0 }))).toBe(
      "imported 1 entry, trip.csv",
    );
    expect(line(run({ fileName: "trip.csv", imported: 0, failed: 2 }))).toBe(
      "imported nothing, trip.csv, 2 could not be imported",
    );
    expect(
      line(run({ fileName: "a.csv", imported: 40, failed: 1 }), NINA, "fr"),
    ).toBe("a importé 40 transactions, a.csv, 1 n’a pas pu être importée");
  });

  it("keeps the plain phrase for one that never recorded its file", () => {
    expect(line(run({ imported: 12 }))).toBe("imported a file");
  });
});

/**
 * Who did it.
 *
 * An event keeps the label its actor had when it was written — the name on
 * their account. The group knows them by the name on their row in it, which
 * is what every other screen prints, and a person whose account had no name at
 * all was "Someone". The feed prints the group's name for them, and the label
 * only when it has no seat to look up.
 */
describe("who did it", () => {
  const t = translator("en");

  it("prefers the name the group has for them to the label the event kept", () => {
    const lunch = event("expense.created", null, {
      actorLabel: "Ada Lovelace-Byron",
    });

    expect(actorOf(lunch, t, NAMES)).toBe("Ada");
    expect(actorOf(lunch, t)).toBe("Ada Lovelace-Byron");
  });

  it("names somebody whose event kept no label at all", () => {
    const nameless = event("expense.created", null, { actorLabel: null });

    expect(actorOf(nameless, t, NAMES)).toBe("Ada");
    expect(actorOf(nameless, t)).toBe("Someone");
  });

  it("names the person who started an import, not the worker that finished it", () => {
    const run = event(
      "import.completed",
      { fileName: "a.csv", imported: 1 },
      { actorLabel: "Import", actorParticipantId: SAM },
    );

    expect(actorOf(run, t, NAMES)).toBe("Sam");
    expect(
      actorOf(
        { ...run, actorParticipantId: null, actorType: "system" },
        t,
        NAMES,
      ),
    ).toBe("Balancia");
    expect(actorOf({ ...run, actorParticipantId: null }, t, NAMES)).toBe(
      "Balancia",
    );
  });

  it("still says Balancia for what the schedule did", () => {
    const generated = event("recurring.generated", null, {
      actorLabel: "Scheduled",
      actorType: "system",
      actorParticipantId: null,
    });

    expect(actorOf(generated, t, NAMES)).toBe("Balancia");
  });
});

describe("a line the reader wrote", () => {
  const lunch = event("expense.created", { description: "Lunch" });

  it("is called You, and Tu in French, where the verb agrees", () => {
    expect(actorOf(lunch, translator("en"), NAMES, ADA)).toBe("You");
    expect(actorOf(lunch, translator("fr"), NAMES, ADA)).toBe("Tu");
    expect(line(lunch, ADA, "fr")).toBe("as ajouté une dépense, Lunch");
    expect(line(lunch, SAM, "fr")).toBe("a ajouté une dépense, Lunch");
  });

  it("is never You for the app's own work", () => {
    const system = { ...lunch, actorType: "system" as const };
    expect(actorOf(system, translator("en"), NAMES, ADA)).toBe("Balancia");
    expect(line(system, ADA, "fr")).toBe("a ajouté une dépense, Lunch");
  });

  /**
   * "Tu a fait une copie": a phrase with no second person of its own falls back
   * to the third, and nothing says so. So every phrase that follows the actor's
   * name has one, in every finished language.
   */
  it.each(["en", "fr", "de"] as const)(
    "has a second person for every phrase, in %s",
    (locale) => {
      const all = MESSAGES[locale].activity as unknown as Tree;
      const own = keysOf(all.self as Tree);
      const verb = {
        en: /^$/,
        fr: /^(a|n’a) |\{(a|n’a) /,
        de: /^(hat|ist) |\{(hat|ist) /,
      };
      const third = keysOf(all).filter(
        (key) =>
          !key.startsWith("self.") &&
          // Said only of somebody else: about the reader, or by the payer.
          !key.startsWith("actionsYou.") &&
          !key.startsWith("theirRepayment.") &&
          key !== "importFailed" &&
          (key.startsWith("actions") || verb[locale].test(at(all, key))),
      );
      expect(third.length).toBeGreaterThan(40);
      expect(third.filter((key) => !own.includes(key))).toEqual([]);
      for (const key of own) {
        expect(at(all.self as Tree, key), key).not.toMatch(verb[locale]);
      }
    },
  );
});

interface Tree {
  [key: string]: string | Tree;
}

function keysOf(tree: Tree, prefix = ""): string[] {
  return Object.entries(tree).flatMap(([key, value]) =>
    typeof value === "string"
      ? [prefix + key]
      : keysOf(value, `${prefix}${key}.`),
  );
}

function at(tree: Tree, key: string): string {
  const found = key
    .split(".")
    .reduce<string | Tree>(
      (node, step) => (typeof node === "string" ? node : (node[step] ?? "")),
      tree,
    );
  return typeof found === "string" ? found : "";
}

describe("a change made through an AI assistant", () => {
  const added = event("expense.created", { description: "Dinner" });

  it("is marked, and read out without naming the client", () => {
    const byIt = { ...added, viaAssistant: true as const };
    expect(parts(byIt).assistant).toBe(true);
    expect(line(byIt)).toBe("added an expense, Dinner, via an AI assistant");
    expect(line(byIt, ADA, "fr")).toBe(
      "as ajouté une dépense, Dinner, via un assistant IA",
    );
  });

  it("is not when the person did it", () => {
    expect(parts(added).assistant).toBe(false);
    expect(line(added)).not.toContain("assistant");
  });
});
