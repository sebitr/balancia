import { describe, expect, it } from "vitest";
import { createTranslator } from "use-intl/core";
import en from "../../../messages/en.json";
import fr from "../../../messages/fr.json";
import type { ActivityEntry } from "@/modules/activity/service";
import { speak, type ActivityTranslate } from "./describe";
import { foldRuns, runGlyph, wordRun, type ActivityRun } from "./runs";

/** Which edits are told as one line, and what that line says. */

const NOON = Date.parse("2026-09-01T12:00:00Z");
let made = 0;

/** An edit `minutes` before noon. */
function edit(
  changed: string[] | undefined,
  minutes = 0,
  metadata: Record<string, unknown> = {},
  overrides: Partial<ActivityEntry> = {},
): ActivityEntry {
  made += 1;
  return {
    id: `a${made}`,
    action: "expense.updated",
    entityType: "expense",
    entityId: `e${made}`,
    metadata: { description: `Item ${made}`, changed, ...metadata },
    actorLabel: "Ada",
    actorType: "user",
    actorParticipantId: "p-ada",
    createdAt: new Date(NOON - minutes * 60_000),
    ...overrides,
  };
}

const sizes = (entries: ActivityEntry[]) =>
  foldRuns(entries).map((run) => run.length);

function said(
  run: ActivityEntry[],
  you: string | null = null,
  locale: "en" | "fr" = "en",
): string {
  const t = createTranslator({
    locale,
    messages: locale === "en" ? en : fr,
    namespace: "activity",
  }) as unknown as ActivityTranslate;
  const reader = { you, names: new Map<string, string>(), locale };
  return speak(wordRun(run as unknown as ActivityRun, t, reader), t);
}

describe("what folds", () => {
  it("is edits in a row by one person, in the order they came", () => {
    const entries = [
      edit(["category"]),
      edit(["category"], 1),
      edit(["notes"], 2),
    ];
    expect(foldRuns(entries)).toEqual([entries]);
  });

  it("is neighbours up to ten minutes apart, however long the run", () => {
    expect(
      sizes([edit(["date"]), edit(["date"], 10), edit(["date"], 20)]),
    ).toEqual([3]);
    expect(sizes([edit(["date"]), edit(["date"], 10.1)])).toEqual([1, 1]);
  });

  it("is never an edit that changed who owes whom, or might have", () => {
    for (const changed of [
      ["amount"],
      ["category", "amount"],
      ["direction"],
      ["payers"],
      ["split"],
      ["notes", "split"],
      [],
      undefined,
      // One field this version cannot word.
      ["category", "somethingNew"],
    ]) {
      expect(sizes([edit(["category"]), edit(changed, 1)])).toEqual([1, 1]);
    }
  });

  it("is never what is not an edit of an expense", () => {
    for (const action of [
      "expense.created",
      "expense.deleted",
      "settlement.updated",
    ] as const) {
      const other = edit(["category"], 1, {}, { action });
      expect(sizes([edit(["category"]), other, edit(["category"], 2)])).toEqual(
        [1, 1, 1],
      );
    }
  });

  it("is never two people's, nor a person's beside their assistant's", () => {
    const mine = edit(["category"]);
    expect(
      sizes([mine, edit(["category"], 1, {}, { actorParticipantId: "p-bob" })]),
    ).toEqual([1, 1]);
    expect(
      sizes([mine, edit(["category"], 1, {}, { viaAssistant: true as const })]),
    ).toEqual([1, 1]);
    // Neither has a seat in the group: their labels are all there is.
    const seatless = { actorParticipantId: null };
    expect(
      sizes([
        edit(["category"], 0, {}, seatless),
        edit(["category"], 1, {}, { ...seatless, actorLabel: "Bob" }),
      ]),
    ).toEqual([1, 1]);
  });
});

describe("what a folded run says", () => {
  const named = (description: string) => ({ description });

  it("names the field, how many, and which", () => {
    const two = [
      edit(["category"], 0, named("Lunch")),
      edit(["category"], 1, named("Taxi")),
    ];
    expect(said(two)).toBe("changed the category of 2 expenses, Lunch, Taxi");
    expect(said(two, "p-ada", "fr")).toBe(
      "as changé la catégorie de 2 dépenses, Lunch, Taxi",
    );
  });

  it("names the first and counts the rest from three", () => {
    const three = ["Lunch", "Taxi", "Museum"].map((title, at) =>
      edit(["receipts"], at, named(title)),
    );
    expect(said(three)).toBe(
      "updated the receipts of 3 expenses, Lunch and 2 more",
    );
  });

  it("says edited when the fields differ", () => {
    expect(
      said([
        edit(["category"], 0, named("Lunch")),
        edit(["notes"], 1, named("Taxi")),
      ]),
    ).toBe("edited 2 expenses, Lunch, Taxi");
  });

  it("counts entries, not edits", () => {
    const again = edit(["notes"], 2, named("Lunch"));
    const other = edit(["notes"], 1, named("Taxi"));
    const first = { ...edit(["notes"], 0, named("Lunch")) };
    first.entityId = again.entityId;
    expect(said([first, other, again])).toBe(
      "edited the notes of 2 expenses, Lunch, Taxi",
    );
  });

  it("says what was changed on one entry gone back to", () => {
    const twice = (one: string[], two: string[], more = {}) => {
      const last = edit(one, 0, { ...named("Taxi"), ...more });
      const before = edit(two, 1, { ...named("Taxi"), ...more });
      return said([last, { ...before, entityId: last.entityId }]);
    };
    expect(twice(["receipts"], ["receipts"])).toBe(
      "updated the receipts, Taxi",
    );
    expect(twice(["description"], ["description"], { direction: "in" })).toBe(
      "renamed an income entry, Taxi",
    );
    expect(twice(["notes"], ["date"])).toBe("edited an expense 2 times, Taxi");
  });

  it("does not call an income an expense", () => {
    const wages = edit(["notes"], 0, { ...named("Wages"), direction: "in" });
    const bonus = edit(["notes"], 1, { ...named("Bonus"), direction: "in" });
    const lunch = edit(["notes"], 2, named("Lunch"));
    expect(said([wages, bonus])).toBe(
      "edited the notes of 2 income entries, Wages, Bonus",
    );
    expect(said([wages, lunch])).toBe(
      "edited the notes of 2 entries, Wages, Lunch",
    );
  });

  it("says an assistant did it", () => {
    const by = { viaAssistant: true as const };
    expect(
      said([
        edit(["date"], 0, named("Lunch"), by),
        edit(["date"], 1, named("Taxi"), by),
      ]),
    ).toMatch(/, via an AI assistant$/);
  });

  it("wears its field's icon when it has one", () => {
    const run = (...fields: string[]) =>
      runGlyph(fields.map((field) => edit([field])) as unknown as ActivityRun);
    expect(run("category", "category")).toBe("category");
    expect(run("notes", "notes")).toBe("edit");
    expect(run("category", "receipts")).toBe("edit");
  });
});
