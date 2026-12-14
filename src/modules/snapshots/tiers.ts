import { todayInZone } from "@/lib/timezones";

/**
 * Which earlier versions of a group this server keeps, and when it takes one.
 *
 * Pure: days in, ids out, so that the rule deciding what is deleted is tested
 * without a database (`tiers.test.ts`). The cloud backup's tiers are its
 * sibling (`selectPrunable` in `modules/backup/naming.ts`); the two differ
 * where the brief says they do (`docs/design/group-snapshots.md` §4.1–4.2):
 *
 *  - **No yearly tier here.** A copy the server can read, of every group,
 *    kept for good, is a retention no privacy notice can defend by default
 *    (question 1). The owner who wants the flat as it was at the end of 2025
 *    keeps that in their own cloud.
 *  - **The group's own days.** A cloud backup holds every group its owner has
 *    and can only count in UTC. A version here is one group's, so "the end of
 *    3 March" is the end of it where the group is (`groups.timezone`,
 *    question 12).
 *  - **No count.** There is no `keep_last` to honour: what is kept is the
 *    newest, and the newest at or before the end of each tiered day.
 */

/** How many days back the daily tier reaches, today included. */
export const DAILY_VERSIONS = 30;
/** How many months back the monthly tier reaches, this one included. */
export const MONTHLY_VERSIONS = 12;

/**
 * The hour, in the group's own zone, at which the night's version is taken.
 *
 * Late enough that the evening's entries are in, early enough that nobody is
 * likely to be adding to the day just ended. The sweep runs every hour and
 * takes the groups whose clock reads this hour, which is how one schedule
 * reaches every timezone — the trick `recurring.generate` uses for 09:00.
 */
export const NIGHTLY_HOUR = 3;

/** One version, as far as choosing what to keep needs to know it. */
export interface KeptVersion {
  readonly id: string;
  /** The day it stands for, `YYYY-MM-DD`, in the group's zone. */
  readonly coversDay: string;
  readonly takenAt: Date;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function toUtc(day: string): number {
  return Date.UTC(
    Number(day.slice(0, 4)),
    Number(day.slice(5, 7)) - 1,
    Number(day.slice(8, 10)),
  );
}

function fromUtc(at: number): string {
  return new Date(at).toISOString().slice(0, 10);
}

/** `day` moved by `days`, in calendar days. */
export function addDays(day: string, days: number): string {
  return fromUtc(toUtc(day) + days * DAY_MS);
}

/** The last day of the month `months` before the one `day` is in. */
function endOfMonthBefore(day: string, months: number): string {
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7)) - 1;
  // Day 0 of the next month is the last day of this one; Date.UTC carries a
  // month past December, or before January, into the neighbouring year.
  return fromUtc(Date.UTC(year, month - months + 1, 0));
}

/**
 * The day a version taken at `takenAt` stands for: the day before, in the
 * group's zone.
 *
 * A version is taken in the night, at `NIGHTLY_HOUR`, and what it holds is
 * the day that has just ended. Called "3 March" when taken at 03:00 on the
 * 4th, it reads as the group did when everybody went to bed on the 3rd, which
 * is what somebody looking for "Sunday night" means. Something entered between
 * midnight and three is in it too: the night belongs to the day before it.
 */
export function coversDayFor(takenAt: Date, timezone: string): string {
  return addDays(todayInZone(timezone, takenAt), -1);
}

/** Whether it is the hour to take a group's version, on its own clock. */
export function isNightlyHour(timezone: string, now: Date): boolean {
  try {
    const hour = new Intl.DateTimeFormat("en-GB", {
      timeZone: timezone,
      hour: "2-digit",
      hourCycle: "h23",
    }).format(now);
    return Number(hour) === NIGHTLY_HOUR;
  } catch {
    // A zone this runtime does not know: its groups are taken on UTC's clock
    // rather than never.
    return now.getUTCHours() === NIGHTLY_HOUR;
  }
}

/** Newest first: the later day, then the later write, then the id. */
function newestFirst(a: KeptVersion, b: KeptVersion): number {
  if (a.coversDay !== b.coversDay) return a.coversDay < b.coversDay ? 1 : -1;
  const at = b.takenAt.getTime() - a.takenAt.getTime();
  if (at !== 0) return at;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/**
 * The versions of one group to delete, oldest first.
 *
 * Kept, and never returned, is the union of:
 *
 *  - the newest, always — a group nobody has touched for a year still has
 *    the one version that shows it;
 *  - for each of the last 30 days, today included, the newest that stands
 *    for that day or an earlier one;
 *  - for each of the last 12 months, this one included, the newest that
 *    stands for the month's last day or an earlier one;
 *  - the newest written at or before `now`. A clock set back leaves versions
 *    that claim later days than today; they are the newest by day and are
 *    kept, and this keeps the one the take has just written beside them.
 *
 * A tier names a day, not a version: the end of 3 March is the version of 28
 * February when nothing changed in between, and a quiet group is not short of
 * anything. "Today" is the day `now` falls on in `timezone`.
 *
 * Every id is returned at most once, and only ids it was given.
 */
export function selectVersionsToPrune(
  versions: readonly KeptVersion[],
  timezone: string,
  now: Date,
): string[] {
  if (Number.isNaN(now.getTime())) return [];
  const byId = new Map<string, KeptVersion>();
  for (const version of versions) byId.set(version.id, version);
  const ordered = [...byId.values()].sort(newestFirst);
  if (ordered.length === 0) return [];

  const keep = new Set<string>([ordered[0].id]);
  const keepNewestAtOrBefore = (day: string) => {
    const found = ordered.find((version) => version.coversDay <= day);
    if (found) keep.add(found.id);
  };

  const today = todayInZone(timezone, now);
  for (let back = 0; back < DAILY_VERSIONS; back += 1) {
    keepNewestAtOrBefore(addDays(today, -back));
  }
  for (let back = 0; back < MONTHLY_VERSIONS; back += 1) {
    keepNewestAtOrBefore(endOfMonthBefore(today, back));
  }

  const written = ordered
    .filter((version) => version.takenAt.getTime() <= now.getTime())
    .sort((a, b) => b.takenAt.getTime() - a.takenAt.getTime());
  if (written[0]) keep.add(written[0].id);

  return ordered
    .filter((version) => !keep.has(version.id))
    .reverse()
    .map((version) => version.id);
}
