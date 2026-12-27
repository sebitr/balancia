import { isSupportedTimezone } from "@/lib/timezones";

/**
 * Which days a recurring rule falls on.
 *
 * Calendar dates (`YYYY-MM-DD`) in and calendar dates out. The day after the
 * 31st of March is the 1st of April in every zone, so none of this needs one:
 * a rule carries its zone for `schedule.ts`, which knows what day it is there
 * and turns a date into the instant it comes due.
 *
 * Apart from that file so that the repeat sheet can show the dates the
 * scheduler will keep, from the same code, without sending the browser a time
 * zone library. The entry form shows them, and is the largest download in the
 * app: keep luxon out of here. `schedule.test.ts` sees to it.
 */

/** The frequencies, in the order the sheet offers them. */
export const RECURRENCE_FREQUENCIES = [
  "daily",
  "weekly",
  "monthly",
  "yearly",
] as const;

export type RecurrenceFrequency = (typeof RECURRENCE_FREQUENCIES)[number];

/** The weeks an nth-weekday rule can name. */
export const WEEKS_OF_MONTH = [1, 2, 3, 4, "last"] as const;

/**
 * Which week of the month an nth-weekday rule means.
 *
 * 1–4 count from the start. `last` counts from the end rather than being a
 * fifth week, because most months do not have five of a given weekday and
 * "the last Friday" is what people mean when they say it — a rule that
 * silently skipped February would be the same bug as a 31st that skipped it.
 */
export type WeekOfMonth = (typeof WEEKS_OF_MONTH)[number];

export interface RecurrenceRule {
  readonly frequency: RecurrenceFrequency;
  /** Every N periods; 2 + weekly = fortnightly. */
  readonly interval: number;
  /**
   * ISO weekday 1 (Monday) – 7 (Sunday).
   *
   * Weekly, and monthly when `weekOfMonth` is set — "the second Tuesday" is
   * this plus that.
   */
  readonly weekday?: number | null;
  /**
   * Which occurrence of `weekday` within the month. Monthly only.
   *
   * When set it replaces `dayOfMonth`: a rule is either "on the 3rd" or "on
   * the second Tuesday", never both. `validateRule` refuses the pair rather
   * than picking a winner, because either choice would be a guess about what
   * somebody meant.
   */
  readonly weekOfMonth?: WeekOfMonth | null;
  /** 1–31, clamped to the last day of short months. Monthly and yearly. */
  readonly dayOfMonth?: number | null;
  /** 1–12. Yearly only. */
  readonly monthOfYear?: number | null;
  /** IANA timezone the schedule is interpreted in. */
  readonly timezone: string;
  /** First eligible date, inclusive (YYYY-MM-DD). */
  readonly startDate: string;
  /** Last eligible date, inclusive (YYYY-MM-DD). */
  readonly endDate?: string | null;
  /**
   * Stop after this many occurrences, counting from the first.
   *
   * The other way a schedule ends, and it cannot be expressed as a date: "12
   * times" over a monthly rule is a year, over a daily one is a fortnight, and
   * resolving it to an end date at creation would freeze an answer that the
   * interval is still free to change.
   *
   * It is a property of the whole series, so a function that sees one
   * occurrence cannot enforce it — `nextOccurrence` deliberately ignores it,
   * and `occurrencesUpTo` is where it is applied. See `remainingOf`.
   */
  readonly count?: number | null;
}

export class RecurrenceError extends Error {
  /**
   * A reason a reader is told about, as a key under `serverErrors`, with the
   * values its sentence needs. Absent on the ones only a malformed request can
   * reach, whose English message is answer enough — see `describeError`.
   */
  readonly code?: string;
  readonly params?: Record<string, string>;

  constructor(
    message: string,
    reason?: { code: string; params?: Record<string, string> },
  ) {
    super(message);
    this.name = "RecurrenceError";
    this.code = reason?.code;
    this.params = reason?.params;
  }
}

/**
 * A calendar day, as its midnight in UTC. Not an instant anybody lives through:
 * a number that days can be added to and compared by.
 */
type Day = number;

const DAY_MS = 86_400_000;

/** `month` is 1–12, and may run past either end into another year. */
function dayOf(year: number, month: number, day: number): Day {
  // Not `Date.UTC`, which reads the years 0–99 as 1900–1999.
  return new Date(0).setUTCFullYear(year, month - 1, day);
}

function parseDate(value: string): Day {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? Date.parse(`${value}T00:00:00Z`)
    : NaN;
  // Read back, because the 30th of February parses as the second of March.
  if (Number.isNaN(day) || toDate(day) !== value) {
    throw new RecurrenceError(`Invalid date "${value}"`);
  }
  return day;
}

function toDate(day: Day): string {
  return new Date(day).toISOString().slice(0, 10);
}

function plusDays(day: Day, days: number): Day {
  return day + days * DAY_MS;
}

/** 1 is Monday, 7 is Sunday. */
function weekdayOf(day: Day): number {
  return new Date(day).getUTCDay() || 7;
}

const yearOf = (day: Day) => new Date(day).getUTCFullYear();
const monthOf = (day: Day) => new Date(day).getUTCMonth() + 1;
const dayOfMonthOf = (day: Day) => new Date(day).getUTCDate();

/** The first of the month `months` after the one `day` is in. */
function monthsOn(day: Day, months: number): Day {
  return dayOf(yearOf(day), monthOf(day) + months, 1);
}

function validateRule(rule: RecurrenceRule): void {
  if (!Number.isInteger(rule.interval) || rule.interval < 1) {
    throw new RecurrenceError("Recurrence interval must be a positive integer");
  }
  if (rule.weekday != null && (rule.weekday < 1 || rule.weekday > 7)) {
    throw new RecurrenceError(
      "Weekday must be between 1 (Monday) and 7 (Sunday)",
    );
  }
  if (rule.weekOfMonth != null) {
    if (rule.frequency !== "monthly") {
      throw new RecurrenceError(
        "A week of the month only means something on a monthly rule",
      );
    }
    if (rule.weekday == null) {
      throw new RecurrenceError(
        "A week of the month needs the weekday it is counting",
      );
    }
    if (rule.dayOfMonth != null) {
      // Refused rather than resolved: "the 3rd" and "the second Tuesday" are
      // different rules, and picking one would be a guess about which was
      // meant.
      throw new RecurrenceError(
        "A rule is either on a day of the month or on a weekday of it, not both",
      );
    }
  }
  if (
    rule.dayOfMonth != null &&
    (rule.dayOfMonth < 1 || rule.dayOfMonth > 31)
  ) {
    throw new RecurrenceError("Day of month must be between 1 and 31");
  }
  if (rule.count != null && (!Number.isInteger(rule.count) || rule.count < 1)) {
    throw new RecurrenceError("An occurrence count must be a positive integer");
  }
  if (
    rule.monthOfYear != null &&
    (rule.monthOfYear < 1 || rule.monthOfYear > 12)
  ) {
    throw new RecurrenceError("Month must be between 1 and 12");
  }
  if (!isSupportedTimezone(rule.timezone)) {
    throw new RecurrenceError(`Unknown timezone "${rule.timezone}"`);
  }
}

/**
 * Clamps a day-of-month to a month's real length: a template set to the 31st
 * fires on the 30th in April and the 28th (or 29th) in February, rather than
 * skipping those months entirely.
 */
function withDayOfMonth(base: Day, dayOfMonth: number): Day {
  const last = plusDays(monthsOn(base, 1), -1);
  return Math.min(plusDays(monthsOn(base, 0), dayOfMonth - 1), last);
}

/**
 * The nth `weekday` of `base`'s month — "the second Tuesday", "the last
 * Friday".
 *
 * `last` walks back from the end of the month rather than taking the fifth,
 * which is the same clamping instinct `withDayOfMonth` follows: a rule must
 * not skip the months that are too short to satisfy it literally. Asking for
 * the 5th Tuesday of a month with four is the one case that cannot be
 * honoured, and it clamps to the fourth for the same reason.
 */
function withWeekdayOfMonth(
  base: Day,
  weekday: number,
  week: WeekOfMonth,
): Day {
  const first = monthsOn(base, 0);
  const last = plusDays(monthsOn(base, 1), -1);

  if (week === "last") {
    return plusDays(last, -((weekdayOf(last) - weekday + 7) % 7));
  }

  const offset = (weekday - weekdayOf(first) + 7) % 7;
  const candidate = plusDays(first, offset + (week - 1) * 7);
  // Clamp rather than roll into the next month.
  return candidate <= last ? candidate : plusDays(candidate, -7);
}

/** The day a monthly rule lands on within `base`'s month. */
function monthlyDayIn(
  base: Day,
  rule: RecurrenceRule,
  fallbackDay: number,
): Day {
  if (rule.weekOfMonth != null && rule.weekday != null) {
    return withWeekdayOfMonth(base, rule.weekday, rule.weekOfMonth);
  }
  return withDayOfMonth(base, rule.dayOfMonth ?? fallbackDay);
}

/**
 * The first occurrence on or after `startDate`, aligned to the rule's weekday
 * or day-of-month.
 */
export function firstOccurrence(rule: RecurrenceRule): string | null {
  validateRule(rule);
  const start = parseDate(rule.startDate);

  let candidate: Day;
  switch (rule.frequency) {
    case "daily":
      // Every day starting today: the start date is already the first one.
      candidate = start;
      break;
    case "weekly": {
      const targetWeekday = rule.weekday ?? weekdayOf(start);
      const delta = (targetWeekday - weekdayOf(start) + 7) % 7;
      candidate = plusDays(start, delta);
      break;
    }
    case "monthly": {
      candidate = monthlyDayIn(start, rule, dayOfMonthOf(start));
      if (candidate < start) {
        candidate = monthlyDayIn(monthsOn(start, 1), rule, dayOfMonthOf(start));
      }
      break;
    }
    case "yearly": {
      const targetMonth = rule.monthOfYear ?? monthOf(start);
      const targetDay = rule.dayOfMonth ?? dayOfMonthOf(start);
      const year = yearOf(start);
      candidate = withDayOfMonth(dayOf(year, targetMonth, 1), targetDay);
      if (candidate < start) {
        candidate = withDayOfMonth(dayOf(year + 1, targetMonth, 1), targetDay);
      }
      break;
    }
  }

  return withinRange(candidate, rule) ? toDate(candidate) : null;
}

/** The occurrence strictly after `previous`, or null once the rule has ended. */
export function nextOccurrence(
  rule: RecurrenceRule,
  previous: string,
): string | null {
  validateRule(rule);
  const previousDate = parseDate(previous);

  let candidate: Day;
  switch (rule.frequency) {
    case "daily":
      candidate = plusDays(previousDate, rule.interval);
      break;
    case "weekly":
      candidate = plusDays(previousDate, rule.interval * 7);
      break;
    case "monthly": {
      // Step from the first of the month so a clamped 31st does not drag the
      // schedule backwards (Jan 31 → Feb 28 → Mar 28 would be wrong). An
      // nth-weekday rule needs the same base for the same reason: it is
      // recomputed within each month rather than counted forward in days.
      const base = monthsOn(previousDate, rule.interval);
      candidate = monthlyDayIn(base, rule, dayOfMonthOf(previousDate));
      break;
    }
    case "yearly": {
      const targetDay = rule.dayOfMonth ?? dayOfMonthOf(previousDate);
      const base = monthsOn(previousDate, rule.interval * 12);
      candidate = withDayOfMonth(base, targetDay);
      break;
    }
  }

  return withinRange(candidate, rule) ? toDate(candidate) : null;
}

/**
 * The occurrence after `previous` — or the rule's first, when there is no
 * previous one or the previous one came before the rule began.
 *
 * The second case is what a rule edited since looks like. An edit starts the
 * rule again from a later date (see `editWindow`), so the series' last entry
 * was made under the version before it, on that version's days. Stepping on
 * from it would carry the old alignment forward — a weekly rule moved from
 * Monday to Friday adds a week to a Monday and lands on a Monday — or, when
 * the step falls short of the new start, find nothing at all and end the
 * series. The rule's own first occurrence is the right answer in both.
 *
 * For a rule nobody has edited every occurrence is on or after its start, so
 * this is exactly `nextOccurrence` there.
 */
export function occurrenceAfter(
  rule: RecurrenceRule,
  previous: string | null | undefined,
): string | null {
  if (!previous || previous < rule.startDate) return firstOccurrence(rule);
  return nextOccurrence(rule, previous);
}

/** Past this a year takes more than four digits, and is not a date we write. */
const LAST_DAY = dayOf(9999, 12, 31);

function withinRange(candidate: Day, rule: RecurrenceRule): boolean {
  // Written so that a day too far off to be a number at all is refused too.
  if (!(candidate <= LAST_DAY)) return false;
  if (candidate < parseDate(rule.startDate)) return false;
  return !rule.endDate || candidate <= parseDate(rule.endDate);
}

/**
 * Every occurrence from the rule's start up to and including `until`.
 *
 * The worker uses this to catch up after downtime: a template that should have
 * fired three times while the container was down produces all three, each with
 * its own occurrence date, and the uniqueness constraint keeps a second run
 * from duplicating them.
 */
export function occurrencesUpTo(
  rule: RecurrenceRule,
  until: string,
  options: {
    from?: string | null;
    maxOccurrences?: number;
    /**
     * How many of this series already exist, for a rule that ends after a
     * count. The worker counts the occurrence rows; see `seriesSoFar`.
     *
     * Without it a caller resuming from `from` would start counting at zero
     * and the series would never end.
     */
    alreadyGenerated?: number;
    /**
     * The earliest date to return. Dates of the series before it are walked
     * past rather than returned, and do not count towards `maxOccurrences` or
     * the rule's own count — they were never generated.
     *
     * This is how a template resumed after a pause skips what fell due while
     * it stood still: `from` still says where the series last produced
     * something, and this says where it is allowed to start again. See
     * `firstOccurrenceDueAfter`.
     */
    notBefore?: string | null;
  } = {},
): string[] {
  validateRule(rule);
  const untilDate = parseDate(until);
  const limit = Math.min(
    options.maxOccurrences ?? 500,
    remainingOf(rule, options.alreadyGenerated ?? 0),
  );
  if (limit <= 0) return [];

  const occurrences: string[] = [];
  let current = occurrenceAfter(rule, options.from);

  while (current && occurrences.length < limit) {
    if (parseDate(current) > untilDate) break;
    if (!options.notBefore || current >= options.notBefore) {
      occurrences.push(current);
    }
    current = nextOccurrence(rule, current);
  }

  return occurrences;
}

/**
 * How many occurrences a rule has left, given how many it has already had.
 *
 * `Infinity` when it ends on a date or never — the caller's own limit then
 * decides, which is what happened before counts existed.
 */
export function remainingOf(
  rule: RecurrenceRule,
  alreadyGenerated: number,
): number {
  if (rule.count == null) return Infinity;
  return Math.max(0, rule.count - alreadyGenerated);
}

/**
 * The first day of the period a date falls in: the Monday of its week for a
 * weekly rule, the 1st of its month for a monthly or a yearly one, and the day
 * itself for a daily one.
 *
 * A period is what "once a month" counts in. See `editWindow` for why an edit
 * starts from one.
 */
export function periodStart(
  frequency: RecurrenceFrequency,
  date: string,
): string {
  const day = parseDate(date);
  switch (frequency) {
    case "daily":
      return date;
    case "weekly":
      return toDate(plusDays(day, 1 - weekdayOf(day)));
    case "monthly":
    case "yearly":
      return toDate(monthsOn(day, 0));
  }
}

/** The day after a calendar date. */
function dayAfter(date: string): string {
  return toDate(plusDays(parseDate(date), 1));
}

/** The later of two calendar dates. */
export function laterOf(one: string, other: string): string {
  return one >= other ? one : other;
}

/**
 * The dates an edit to a rule works between, on the group's calendar.
 *
 * An edit changes the rule for the entries still to come and never for the
 * ones it has added, so it starts the rule again from a date — its new
 * `startDate` — and the next entry is the edited rule's first occurrence from
 * there. Two dates bound that:
 *
 * - `earliest`: the day after the last entry the series added, and never
 *   before today. Earlier would hand the rule a day that is already over, and
 *   the worker would back-fill it — a second October rent for a rule whose
 *   October rent exists, under the version that replaced it. Today itself
 *   counts: an occurrence due today that has not been added yet is still to
 *   come, and the worker adds it at nine as it would have.
 * - `from`: where the edit starts unless the person says otherwise, which is
 *   the beginning of the period the series' next date falls in, held to
 *   `earliest`. Starting there keeps the series' cadence when nothing about
 *   the schedule changes — an amount edited on an every-two-months rule still
 *   lands on the same months — and when the day does change it moves within
 *   that period rather than adding to the one already paid or skipping the
 *   next. A rent moved from the 5th to the 1st arrives on 1 November, not 1
 *   December; moved from the 5th to the 20th, it arrives on 20 November, not
 *   twice in October.
 *
 * `next` is the date the series would have added next as it stands, or null
 * when it has none — ended, or the marker cleared — and then the edit starts
 * from `earliest`. A paused series' marker may lie in the past; the bound
 * takes care of that the same way.
 */
export function editWindow(options: {
  readonly frequency: RecurrenceFrequency;
  readonly next: string | null;
  readonly last: string | null;
  readonly today: string;
}): { readonly earliest: string; readonly from: string } {
  const earliest = options.last
    ? laterOf(dayAfter(options.last), options.today)
    : options.today;
  const from = laterOf(
    periodStart(options.frequency, options.next ?? earliest),
    earliest,
  );
  return { earliest, from };
}

/**
 * The next `howMany` occurrences from the start of the series.
 *
 * What the recurrence sheet previews. It counts from the beginning rather
 * than from today on purpose: a rule that ends after 12 times has to know
 * where in the twelve it is, and a preview built while somebody is still
 * choosing the rule has no history to consult.
 */
export function upcomingOccurrences(
  rule: RecurrenceRule,
  howMany: number,
): string[] {
  validateRule(rule);
  const limit = Math.min(howMany, remainingOf(rule, 0));

  const dates: string[] = [];
  let current = firstOccurrence(rule);
  while (current && dates.length < limit) {
    dates.push(current);
    current = nextOccurrence(rule, current);
  }
  return dates;
}
