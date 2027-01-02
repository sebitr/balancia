import { currencyExponent } from "@/modules/currencies/iso-4217";
import { THRESHOLDS } from "@/modules/categorization/confidence";
import type { CategorySuggestion } from "@/components/expenses/use-category-suggestion";
import type { EntryDirection } from "@/modules/expenses/direction";
import type { SplitMethod } from "@/modules/expenses/split";
import type { SplitNoteKey, SplitNote } from "./split-notes";

/**
 * Pure logic behind the add-entry screen.
 *
 * Same contract as `expense-form-logic`: no rendering, no display text. Copy
 * comes back as a key plus params for the component to run through `t()`, so
 * this module stays locale-agnostic and the tests assert on stable keys rather
 * than on English prose.
 *
 * The split arithmetic itself is *not* here — it already exists in
 * `expense-form-logic` and `modules/expenses/split`, and the whole point of
 * this screen is that it computes the same allocations the server will.
 */

export type EntryType = "expense" | "income" | "settle";

/**
 * The most digits an amount may have, its decimals among them.
 *
 * Eight before the point used to be the limit, chosen for euros, and dropped
 * the ninth without a word: a deposit of 150,000,000 dong was saved as
 * 15,000,000. Fifteen covers a trillion in any currency, stays far inside what
 * the server takes (`MAX_MINOR_UNITS`), and with its point is the longest
 * figure the field can still show whole on a narrow phone (`figure-fit.ts`).
 */
const MAX_DIGITS = 15;

/**
 * Reduces whatever the keyboard produced to an amount.
 *
 * The amount field is a plain text input driven by the platform's own numeric
 * keyboard, which is not a pad under our control: it offers a comma where the
 * locale wants one, a minus and an `e` on some desktop layouts, and none of it
 * stops a paste. So rather than police keystrokes, this takes the field's
 * whole value and keeps what is still a plausible amount.
 *
 * It never rejects — an unparseable edit yields the nearest thing that parses,
 * so typing is never silently dropped mid-word and the caller can set state
 * unconditionally. The one exception is a figure too long to hold. Shortened
 * it would be a different amount that looks like a right one, so the field
 * keeps `previous`, what it held before.
 *
 * Precision comes from the currency and not from a constant: yen has no minor
 * unit and keeps no decimal point at all, dinar keeps three. The form would
 * otherwise take ¥1200.50 and only find out it was impossible once the server
 * had refused it.
 */
export function sanitiseAmount(
  text: string,
  currency: string,
  previous = "",
): string {
  const marked = marksOnly(text);
  // A comma is what most of Europe gets under its thumb for the decimal.
  const cleaned =
    ungrouped(marked) ??
    (currencyExponent(currency) === 0 ? groupedOnce(marked) : null) ??
    marked.replace(/,/g, ".");
  return amountIn(cleaned, currency, previous);
}

/**
 * An amount pasted over the whole field: read as one written somewhere else.
 *
 * `1,234` cannot be told from a decimal while it is being typed, but nobody
 * writes a price with three decimals in a currency that has two. So a mark
 * before exactly three digits groups them. A currency with three decimals
 * really does write `1.234`, and is left to the ordinary rules.
 */
export function readPastedAmount(
  text: string,
  currency: string,
  previous: string,
): string {
  const thousands =
    currencyExponent(currency) < 3 ? groupedOnce(marksOnly(text)) : null;
  return sanitiseAmount(thousands ?? text, currency, previous);
}

/**
 * An amount already written our way, with a point for its decimal, held to a
 * currency's precision. For a figure the form has read before, where a point
 * is known to be a decimal: 1.234 dinars picked up again as yen is ¥1, not
 * ¥1,234.
 */
export function amountIn(
  text: string,
  currency: string,
  previous = "",
): string {
  const exponent = currencyExponent(currency);
  const [whole = "", ...rest] = text.split(".");

  // Leading zeros carry no meaning: "05" is 5, while "0.5" keeps its zero.
  const digits = whole.replace(/^0+(?=\d)/, "");
  if (digits.length > MAX_DIGITS - exponent) return previous;

  // A currency without a minor unit has nothing to put after the point, so the
  // point goes too rather than sitting there doing nothing.
  if (exponent === 0 || !text.includes(".")) return digits;

  // Everything past the first point is one fraction: "1.2.3" is 1.23. The
  // point is kept even with nothing behind it yet — that is mid-typing, not an
  // error, and eating it would make a decimal impossible to enter.
  const fraction = rest.join("").slice(0, exponent);
  return `${digits === "" ? "0" : digits}.${fraction}`;
}

/**
 * Only digits and the two marks survive. A currency's sign or code goes, and
 * so do spaces and a Swiss apostrophe, which only ever group thousands.
 */
function marksOnly(text: string): string {
  return text.replace(/[^\d.,]/g, "");
}

/**
 * Thousands grouped under a single mark, `12,000`, with the mark taken out; or
 * null. Only for a caller that knows the mark cannot be a decimal.
 */
function groupedOnce(marked: string): string | null {
  return /^[1-9]\d{0,2}[.,]\d{3}$/.test(marked)
    ? marked.replace(/[.,]/, "")
    : null;
}

/**
 * Thousands grouped under one mark, in threes: `1.234.567`, `1,234,567`. At
 * least two marks, because one alone could just as well be a decimal.
 */
const GROUPED = /^\d{1,3}([.,])\d{3}(?:\1\d{3})+$/;

/**
 * The same grouping, then the other mark and a fraction behind it:
 * `1,234.56`, `1.234,56`, `1.234.567,89`.
 */
const GROUPED_WITH_FRACTION =
  /^(\d{1,3}([.,])\d{3}(?:\2\d{3})*)(?!\2)[.,](\d+)$/;

/**
 * A pasted figure with its thousands taken out and a point for its decimal —
 * or null when the grouping cannot be told from a decimal, which leaves the
 * text to the keystroke rules in `sanitiseAmount`.
 *
 * A banking app hands over "1.234,56 €", and reading every mark as a decimal
 * made that 1.23: a thousandfold short, on a figure plausible enough to be
 * saved. Two shapes are never ambiguous. The same mark twice between groups of
 * three is grouping, because no convention writes one mark for both jobs. And
 * where both marks appear, the last is the decimal and every earlier one
 * groups, whichever way round the writer's locale puts them.
 *
 * Both shapes insist on groups of exactly three and on a digit after the
 * decimal, and that is what keeps them out of typing. The field has rewritten
 * itself to a single point before the next key arrives, so a typed value only
 * holds a second mark because a key has just put it there: a second point
 * after "84.6", a comma inside "84.60", a comma after the third decimal of
 * "1.234" dinars. None of those is a grouped amount, and reading the old point
 * as a thousands mark would move the figure under the reader's finger. A single
 * mark — `1.234` — is one convention's decimal and the other's thousand; the
 * two callers that can tell which ask `groupedOnce`.
 */
function ungrouped(marked: string): string | null {
  if (GROUPED.test(marked)) return marked.replace(/[.,]/g, "");
  const match = GROUPED_WITH_FRACTION.exec(marked);
  if (match === null) return null;
  const [, whole = "", , fraction = ""] = match;
  return `${whole.replace(/[.,]/g, "")}.${fraction}`;
}

/** Whether the text is a real amount greater than zero. */
export function hasAmount(text: string): boolean {
  return /\d/.test(text) && Number.parseFloat(text) > 0;
}

/**
 * The sentence under "Seb paid", as a key and params.
 *
 * Deliberately not "3 people": the useful fact about an equal split is what
 * each person carries, and that number is what someone checks before saving.
 */
export type SplitSummaryKey =
  | "nobody"
  | "equalEach"
  | "equalAbout"
  | "exactAmounts"
  | "percentages"
  | "shares"
  | "adjustments"
  | "byItem"
  | "justOne"
  | "exactLeft"
  | "exactOver"
  | "percentagesOff"
  | "sharesZero"
  | "adjustmentsOver"
  | "adjustmentBelowZero"
  | "unreadable";

export interface SplitSummary {
  readonly key: SplitSummaryKey;
  readonly params: Readonly<Record<string, string | number>>;
  /** A split that cannot be saved as it stands. Set only when it is true. */
  readonly warning?: true;
}

/**
 * The sheet's own sentence for what is wrong, as the row says it.
 *
 * Keyed by the note rather than worded here, so the row cannot tell a
 * different story from the sheet it opens: "€20.00 over the total" in one is
 * "Exact amounts · €20.00 over the total" in the other.
 */
const WARNINGS: Partial<Record<SplitNoteKey, SplitSummaryKey>> = {
  stillToAssign: "exactLeft",
  overTheTotal: "exactOver",
  percentagesOff: "percentagesOff",
  sharesAllZero: "sharesZero",
  adjustmentsOver: "adjustmentsOver",
  adjustmentBelowZero: "adjustmentBelowZero",
  unreadable: "unreadable",
};

/**
 * What each person carries on an equal split, as the row can say it.
 *
 * An equal split that does not divide hands its spare minor units out one
 * each, so €100 three ways is €33.34 beside two €33.33s. The row used to print
 * the first allocation — "€33.34 each" — which is true of one person in
 * three. This is the figure most people carry instead, the first of them on a
 * tie, with whether everybody carries exactly that: when they do not, the row
 * says "about", and the sheet's own note says who pays the cent.
 */
export function equalShare(
  allocations: readonly {
    readonly amount: bigint;
    readonly formatted: string;
  }[],
): { readonly formatted: string; readonly exact: boolean } | null {
  const [first] = allocations;
  if (first === undefined) return null;

  const counts = new Map<bigint, number>();
  for (const { amount } of allocations) {
    counts.set(amount, (counts.get(amount) ?? 0) + 1);
  }
  const most = allocations.reduce(
    (best, candidate) =>
      (counts.get(candidate.amount) ?? 0) > (counts.get(best.amount) ?? 0)
        ? candidate
        : best,
    first,
  );
  return { formatted: most.formatted, exact: counts.size === 1 };
}

export function summariseSplit(input: {
  method: SplitMethod;
  participantCount: number;
  /** The per-person amount, already formatted, on an equal split. */
  eachFormatted?: string | null;
  /**
   * False when the people in an equal split do not all carry exactly
   * `eachFormatted`, a minor unit apart by rounding. See `equalShare`.
   */
  eachExact?: boolean;
  /** True once per-item assignment has written exact values. */
  byItem?: boolean;
  /**
   * What `describeSplit` says is wrong, if anything.
   *
   * The sheet can be closed on a split that does not add up — people leave it
   * to look at the total — so the row is where that has to stay visible. It
   * used to read "Split by exact amounts · 3 people" over a split €20 out, and
   * the first anybody heard of it was a refusal at the top of the form.
   */
  problem?: SplitNote | null;
}): SplitSummary {
  const {
    method,
    participantCount,
    eachFormatted,
    eachExact = true,
    byItem,
    problem,
  } = input;

  // An empty split is a state somebody chose, and it says so rather than
  // borrowing the one-person wording — "nobody else's balance moves" is true
  // of a split with nobody in it, and completely the wrong thing to tell them.
  if (participantCount === 0) {
    return { key: "nobody", params: {}, warning: true };
  }
  const warning = problem?.tone === "error" ? WARNINGS[problem.key] : undefined;
  if (warning) {
    return {
      key: warning,
      // The one warning that is not about a single method's arithmetic names
      // the method it happened in.
      params: warning === "unreadable" ? { method } : { ...problem?.params },
      warning: true,
    };
  }
  if (participantCount === 1) {
    return { key: "justOne", params: { count: participantCount } };
  }
  if (byItem) {
    return { key: "byItem", params: { count: participantCount } };
  }
  switch (method) {
    case "equal":
      return {
        key: eachExact ? "equalEach" : "equalAbout",
        params: { count: participantCount, amount: eachFormatted ?? "" },
      };
    case "exact":
      return { key: "exactAmounts", params: { count: participantCount } };
    case "percentage":
      return { key: "percentages", params: { count: participantCount } };
    case "shares":
      return { key: "shares", params: { count: participantCount } };
    case "adjustment":
      return { key: "adjustments", params: { count: participantCount } };
  }
}

/**
 * Which way the money moved, for the screen rather than for the ledger.
 *
 * `settle` is not a direction — a repayment is neither spending nor income —
 * so it never reaches the entry writer. This exists so the amount colour, the
 * "paid"/"received" verb and the saved entry all read from one decision.
 */
export function directionOf(type: EntryType): EntryDirection | null {
  if (type === "expense") return "out";
  if (type === "income") return "in";
  return null;
}

/** The label on the primary button. */
export type PrimaryActionKey =
  | "addExpense"
  | "addIncome"
  | "saveRecurringExpense"
  | "saveRecurringIncome"
  | "saveFutureExpenses"
  | "saveFutureIncome"
  | "recordPayment"
  | "saveChanges";

/**
 * An edit says the same thing whatever it is editing.
 *
 * "Add expense" is worth spelling out because the button is the moment the
 * entry comes into existence and the type it comes into existence as is the
 * one fact worth confirming. Reopening one is not that moment: the entry is
 * already there, the type is already whatever the tabs say, and three verbs
 * for one act of saving would only invite a reader to look for a difference
 * between them.
 */
export function primaryActionKey(
  type: EntryType,
  repeats: boolean,
  editing = false,
  /**
   * A recurring expense is being changed. Its button says the change is for
   * the entries still to come, which is all it touches — "Save changes" would
   * leave the reader wondering about the ten rents already in the group.
   */
  editingRule = false,
): PrimaryActionKey {
  if (editingRule) {
    return type === "income" ? "saveFutureIncome" : "saveFutureExpenses";
  }
  if (editing) return "saveChanges";
  if (type === "settle") return "recordPayment";
  if (type === "income") {
    return repeats ? "saveRecurringIncome" : "addIncome";
  }
  return repeats ? "saveRecurringExpense" : "addExpense";
}

/**
 * The confirmation's title, for anything but a recurring entry.
 *
 * A recurring one is not a single fact: it may have added an entry already,
 * several, or none until a later day, and its title says which — see
 * `savedSeriesMessage`.
 */
export type ConfirmationKey =
  "expenseAdded" | "incomeAdded" | "paymentRecorded" | "changesSaved";

export function confirmationKey(
  type: EntryType,
  editing = false,
): ConfirmationKey {
  if (editing) return "changesSaved";
  if (type === "settle") return "paymentRecorded";
  return type === "income" ? "incomeAdded" : "expenseAdded";
}

/**
 * What switching entry type has to throw away.
 *
 * Income and settlement have no receipt behind them, and a settlement is a
 * single movement that cannot recur, carry files, or be denominated in
 * anything but the group's base currency. Leaving that state behind would let
 * someone record a repayment that silently carried a scanned receipt's line
 * items — or hold on to an upload the settlement writer would quietly drop.
 */
export interface TypeSwitchReset {
  readonly clearScan: boolean;
  readonly clearRecurrence: boolean;
  readonly clearAttachments: boolean;
  readonly resetCurrency: boolean;
  /** The two vocabularies share no codes. See `resetsForType`. */
  readonly clearCategory: boolean;
}

export function resetsForType(
  next: EntryType,
  from?: EntryType,
): TypeSwitchReset {
  return {
    clearScan: next !== "expense",
    clearRecurrence: next === "settle",
    clearAttachments: next === "settle",
    resetCurrency: next === "settle",
    /*
     * Expense and income keep separate category lists, so a code does not
     * survive the crossing between them — not because it would fail to
     * resolve (`rent` reads in both) but because it would silently change
     * meaning, from money paid to a landlord to money a tenant paid you.
     *
     * Only the crossing clears it. Going to Settle and back is a detour, not
     * a change of vocabulary, and dropping the category on the way out would
     * punish a reader for looking.
     */
    clearCategory:
      from !== undefined &&
      from !== next &&
      from !== "settle" &&
      next !== "settle",
  };
}

/**
 * What the note field holds after a type switch.
 *
 * The expense tabs keep the title in `description` and the settle tab has no
 * field for one, so switching to settle used to drop whatever had been typed:
 * the reader watched the single line they had written disappear, and a
 * repayment converted from an expense arrived with nothing saying what it had
 * been for. The title moves into the note instead, which is the only place on
 * a repayment that can hold it.
 *
 * Only into an empty note. An entry that came with a note of its own — an
 * import, mostly — is carrying something the expense tabs never had room to
 * show, and a title is not worth overwriting it with.
 *
 * The move is undone on the way back, so a reader who tries the settle tab and
 * returns does not leave a copy of their title behind in the expense's notes
 * column, where nothing on this screen would show it again. A note *edited*
 * while it was over there is no longer the title, and stays.
 */
export function noteAfterTypeSwitch(input: {
  from: EntryType;
  to: EntryType;
  description: string;
  notes: string;
}): string {
  const { from, to, description, notes } = input;
  if (from === to) return notes;
  const title = description.trim();
  if (to === "settle") return notes.trim() === "" ? title : notes;
  if (from === "settle") return notes === title ? "" : notes;
  return notes;
}

/** How many chips the category picker leads with before the full list. */
export const SUGGESTED_CATEGORIES = 3;

export interface CategoryShortlist {
  readonly categories: readonly string[];
  /**
   * Whether the description produced any of them — which is the difference
   * between "because it says…" and "most used", and therefore between a
   * heading that is true and one that is not.
   */
  readonly fromDescription: boolean;
}

/**
 * The few categories the picker offers before the alphabet.
 *
 * Two sources, in the order a person would think of them. What the description
 * says comes first, because they have just typed it and the answer is about
 * *this* entry. What the group usually picks fills the rest, because before
 * anything is typed there is nothing else to go on — and it beats the top of an
 * alphabetical list, which is a fact about spelling.
 *
 * Only candidates the classifier would have been willing to *offer* are taken.
 * Below that threshold its ranking is noise, and a chip is a recommendation:
 * three plausible categories help, whereas three arbitrary ones cost a reader
 * more than the full list would, because they look like they mean something.
 *
 * An already-decided answer contributes its one category and no alternatives —
 * when the classifier is that sure, the runners-up are what it rejected.
 */
export function categoryShortlist(input: {
  suggestion: CategorySuggestion | null;
  frequent: readonly string[];
  limit?: number;
}): CategoryShortlist {
  const { suggestion, frequent, limit = SUGGESTED_CATEGORIES } = input;

  const described: string[] = [];
  if (suggestion && suggestion.category) {
    described.push(suggestion.category);
    if (suggestion.decision === "suggested") {
      for (const alternative of suggestion.alternatives) {
        if (alternative.confidence >= THRESHOLDS.suggestMinScore) {
          described.push(alternative.category);
        }
      }
    }
  }

  const ordered: string[] = [];
  for (const category of [...described, ...frequent]) {
    if (ordered.length >= limit) break;
    if (!ordered.includes(category)) ordered.push(category);
  }

  return { categories: ordered, fromDescription: described.length > 0 };
}
