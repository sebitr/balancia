import type { ActivityEntry } from "@/modules/activity/service";
import {
  byReader,
  editedFields,
  isIncome,
  textOf,
  type ActivityReader,
  type ActivityTranslate,
  type ActivityWords,
  type EditedField,
} from "./describe";
import { glyphOf, type ActivityGlyph } from "./glyph";

/**
 * Small edits in a row, told as one line that opens.
 *
 * Somebody tidying up a trip changes the category of nine expenses in two
 * minutes, and an assistant asked to do it changes thirty. Listed one by one
 * they fill the screen, and the deletion or the repayment between them is what
 * the reader scrolls past.
 *
 * Only edits fold, and only ones that left every balance as it was: what was
 * added, deleted, restored or repaid is news of its own however close together
 * it came, and so is an amount, a payer or a split that changed. An edit that
 * never recorded what it changed might have been one of those, so it stands
 * alone too.
 */

/** Neighbours further apart than this are two sittings. */
const WITHIN_MS = 10 * 60_000;

/** What changes who owes whom: how much, which way, by whom and for whom. */
const NEVER_FOLDED: ReadonlySet<EditedField> = new Set([
  "amount",
  "direction",
  "payers",
  "split",
]);

/** One line of the feed: an event, or several read as one, newest first. */
export type ActivityRun = readonly [ActivityEntry, ...ActivityEntry[]];

function folds(entry: ActivityEntry): boolean {
  const fields = editedFields(entry);
  const changed = entry.metadata?.changed;
  return (
    fields.length > 0 &&
    // A field this version has no words for might be the one that matters.
    Array.isArray(changed) &&
    changed.length === fields.length &&
    !fields.some((field) => NEVER_FOLDED.has(field))
  );
}

function sameHand(a: ActivityEntry, b: ActivityEntry): boolean {
  return (
    a.actorType === b.actorType &&
    a.actorParticipantId === b.actorParticipantId &&
    // Nobody in the group by id: the label is all there is to go by.
    (a.actorParticipantId !== null || a.actorLabel === b.actorLabel) &&
    (a.viaAssistant === true) === (b.viaAssistant === true)
  );
}

/**
 * The lines `entries` make, in the order they came. Given one day at a time,
 * so a run never crosses midnight.
 */
export function foldRuns(entries: readonly ActivityEntry[]): ActivityRun[] {
  const runs: [ActivityEntry, ...ActivityEntry[]][] = [];
  for (const entry of entries) {
    const run = runs.at(-1);
    const last = run?.at(-1);
    if (
      run &&
      last &&
      folds(last) &&
      folds(entry) &&
      sameHand(last, entry) &&
      Math.abs(last.createdAt.getTime() - entry.createdAt.getTime()) <=
        WITHIN_MS
    ) {
      run.push(entry);
    } else {
      runs.push([entry]);
    }
  }
  return runs;
}

/** The one field every edit of a run changed, and only it; else null. */
export function sharedField(run: ActivityRun): EditedField | null {
  const [field] = editedFields(run[0]);
  return field !== undefined &&
    run.every((entry) => {
      const fields = editedFields(entry);
      return fields.length === 1 && fields[0] === field;
    })
    ? field
    : null;
}

/** The icon of a run: its field's own when it has one, else an edit's. */
export function runGlyph(run: ActivityRun): ActivityGlyph {
  return sharedField(run) === null ? "edit" : glyphOf(run[0]);
}

/** One edit per entry, the newest, in the order they are listed. */
function entriesOf(run: ActivityRun): ActivityEntry[] {
  const seen = new Set<string>();
  return run.filter((entry) => {
    const id = entry.entityId ?? entry.id;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/** What a folded run says, for a run of more than one. */
export function wordRun(
  run: ActivityRun,
  translate: ActivityTranslate,
  reader: ActivityReader,
): ActivityWords {
  const t = byReader(run[0], translate, reader.you);
  const entries = entriesOf(run);
  const income = entries.filter(isIncome).length;
  const field = sharedField(run);

  const sentence = (): string => {
    if (entries.length === 1) {
      // One entry gone back to: what was changed on it says more than how
      // many times, as long as it was one thing.
      if (field === "description" && income > 0) {
        return t("expenseEdited.incomeDescription");
      }
      if (field !== null) return t(`expenseEdited.${field}`);
      return t(income > 0 ? "folded.sameIncome" : "folded.sameExpense", {
        count: run.length,
      });
    }
    const kind =
      income === 0
        ? "expenses"
        : income === entries.length
          ? "income"
          : "entries";
    const counted = t(`foldedCount.${kind}`, { count: entries.length });
    return t(`folded.${field ?? "edited"}`, { entries: counted });
  };

  const titles = entries.flatMap((entry) => {
    const title = textOf(entry.metadata?.description);
    return title ? [title] : [];
  });
  const [first] = titles;

  return {
    sentence: sentence(),
    detail:
      first === undefined
        ? null
        : titles.length > 2
          ? t("foldedTitles", { title: first, count: titles.length - 1 })
          : titles.join(", "),
    amount: null,
    note: null,
    struck: false,
    assistant: run[0].viaAssistant === true,
  };
}
