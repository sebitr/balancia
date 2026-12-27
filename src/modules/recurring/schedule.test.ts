import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  GENERATION_HOUR,
  RecurrenceError,
  dueThrough,
  editWindow,
  firstOccurrence,
  firstOccurrenceDueAfter,
  nextOccurrence,
  occurrenceAfter,
  occurrenceInstant,
  occurrencesUpTo,
  periodStart,
  remainingOf,
  todayIn,
  upcomingOccurrences,
  type RecurrenceRule,
} from "./schedule";

const weekly = (overrides: Partial<RecurrenceRule> = {}): RecurrenceRule => ({
  frequency: "weekly",
  interval: 1,
  weekday: 1,
  timezone: "Europe/Paris",
  startDate: "2026-01-01",
  ...overrides,
});

const monthly = (overrides: Partial<RecurrenceRule> = {}): RecurrenceRule => ({
  frequency: "monthly",
  interval: 1,
  dayOfMonth: 1,
  timezone: "Europe/Paris",
  startDate: "2026-01-01",
  ...overrides,
});

describe("weekly recurrence", () => {
  it("finds the first matching weekday on or after the start", () => {
    // 2026-01-01 is a Thursday; the next Monday is 2026-01-05.
    expect(firstOccurrence(weekly())).toBe("2026-01-05");
  });

  it("uses the start date itself when it already matches", () => {
    expect(firstOccurrence(weekly({ startDate: "2026-01-05" }))).toBe(
      "2026-01-05",
    );
  });

  it("steps one week at a time", () => {
    expect(nextOccurrence(weekly(), "2026-01-05")).toBe("2026-01-12");
    expect(nextOccurrence(weekly(), "2026-01-12")).toBe("2026-01-19");
  });

  it("supports fortnightly through the interval", () => {
    expect(nextOccurrence(weekly({ interval: 2 }), "2026-01-05")).toBe(
      "2026-01-19",
    );
  });

  it("stops at the end date", () => {
    expect(
      nextOccurrence(weekly({ endDate: "2026-01-10" }), "2026-01-05"),
    ).toBeNull();
  });
});

describe("monthly recurrence", () => {
  it("fires on the chosen day each month", () => {
    expect(firstOccurrence(monthly({ dayOfMonth: 15 }))).toBe("2026-01-15");
    expect(nextOccurrence(monthly({ dayOfMonth: 15 }), "2026-01-15")).toBe(
      "2026-02-15",
    );
  });

  it("moves to the next month when the day has already passed", () => {
    expect(
      firstOccurrence(monthly({ dayOfMonth: 5, startDate: "2026-01-20" })),
    ).toBe("2026-02-05");
  });

  it("clamps the 31st to the last day of shorter months", () => {
    const rule = monthly({ dayOfMonth: 31 });
    expect(nextOccurrence(rule, "2026-01-31")).toBe("2026-02-28");
    expect(nextOccurrence(rule, "2026-03-31")).toBe("2026-04-30");
  });

  it("returns to the 31st after a clamped month rather than drifting", () => {
    // The bug this guards: stepping from the clamped Feb 28 must give Mar 31,
    // not Mar 28.
    const rule = monthly({ dayOfMonth: 31 });
    expect(nextOccurrence(rule, "2026-02-28")).toBe("2026-03-31");
  });

  it("handles a leap year", () => {
    const rule = monthly({ dayOfMonth: 29, startDate: "2028-01-01" });
    expect(nextOccurrence(rule, "2028-01-29")).toBe("2028-02-29");
    const nonLeap = monthly({ dayOfMonth: 29, startDate: "2026-01-01" });
    expect(nextOccurrence(nonLeap, "2026-01-29")).toBe("2026-02-28");
  });

  it("supports a quarterly interval", () => {
    expect(
      nextOccurrence(monthly({ interval: 3, dayOfMonth: 1 }), "2026-01-01"),
    ).toBe("2026-04-01");
  });
});

describe("yearly recurrence", () => {
  const yearly: RecurrenceRule = {
    frequency: "yearly",
    interval: 1,
    monthOfYear: 6,
    dayOfMonth: 15,
    timezone: "Europe/Paris",
    startDate: "2026-01-01",
  };

  it("fires on the chosen month and day", () => {
    expect(firstOccurrence(yearly)).toBe("2026-06-15");
    expect(nextOccurrence(yearly, "2026-06-15")).toBe("2027-06-15");
  });

  it("rolls to next year when the date has passed", () => {
    expect(firstOccurrence({ ...yearly, startDate: "2026-08-01" })).toBe(
      "2027-06-15",
    );
  });
});

describe("occurrencesUpTo", () => {
  it("lists every occurrence in a window", () => {
    expect(occurrencesUpTo(weekly(), "2026-02-01")).toEqual([
      "2026-01-05",
      "2026-01-12",
      "2026-01-19",
      "2026-01-26",
    ]);
  });

  it("catches up from the last generated occurrence", () => {
    expect(
      occurrencesUpTo(weekly(), "2026-02-01", { from: "2026-01-12" }),
    ).toEqual(["2026-01-19", "2026-01-26"]);
  });

  it("returns nothing when the schedule has not started", () => {
    expect(
      occurrencesUpTo(weekly({ startDate: "2026-06-01" }), "2026-02-01"),
    ).toEqual([]);
  });

  it("respects the safety cap", () => {
    const result = occurrencesUpTo(weekly(), "2099-01-01", {
      maxOccurrences: 10,
    });
    expect(result).toHaveLength(10);
  });
});

describe("timezone awareness", () => {
  it("resolves an occurrence to nine in the morning, in the rule's own timezone", () => {
    // 09:00 in Paris on 1 July 2026 is 07:00 UTC (CEST, UTC+2).
    expect(occurrenceInstant("2026-07-01", "Europe/Paris").toISOString()).toBe(
      "2026-07-01T07:00:00.000Z",
    );
    // 09:00 in Auckland is 21:00 UTC the previous day (NZST, UTC+12).
    expect(
      occurrenceInstant("2026-07-01", "Pacific/Auckland").toISOString(),
    ).toBe("2026-06-30T21:00:00.000Z");
    expect(occurrenceInstant("2026-07-01", "UTC").toISOString()).toBe(
      "2026-07-01T09:00:00.000Z",
    );
  });

  /*
   * Chile moves its clocks at 24:00, so 2026-09-06 has no 00:00 at all and the
   * old midnight instant landed on 01:00 — right date, wrong hour, twice a
   * year, in whichever zones happen to do this. Nine in the morning is an hour
   * no zone has ever deleted.
   */
  it("lands on the hour it asked for in a zone whose midnight does not exist", () => {
    const instant = occurrenceInstant("2026-09-06", "America/Santiago");
    expect(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: "America/Santiago",
        hour: "2-digit",
        hour12: false,
      }).format(instant),
    ).toBe(String(GENERATION_HOUR).padStart(2, "0"));
  });

  it("crosses a daylight-saving boundary without shifting the calendar date", () => {
    // Europe/Paris springs forward on 2026-03-29.
    const rule = monthly({ dayOfMonth: 29, startDate: "2026-03-01" });
    expect(firstOccurrence(rule)).toBe("2026-03-29");
    expect(nextOccurrence(rule, "2026-03-29")).toBe("2026-04-29");
  });

  it("reports today according to the group's timezone", () => {
    // 2026-07-01T23:30Z is already 2 July in Auckland, still 1 July in New York.
    const instant = new Date("2026-07-01T23:30:00.000Z");
    expect(todayIn("Pacific/Auckland", instant)).toBe("2026-07-02");
    expect(todayIn("America/New_York", instant)).toBe("2026-07-01");
  });

  /*
   * What a catch-up run is measured against. A worker that comes back at three
   * in the morning has to leave today's occurrence alone until nine, or the
   * outage would deliver the notification at the hour the whole change exists
   * to avoid.
   */
  it("holds today back until the group has reached the generation hour", () => {
    // 06:30 and 07:30 UTC are 08:30 and 09:30 in Paris (CEST, UTC+2).
    expect(dueThrough("Europe/Paris", new Date("2026-07-01T06:30:00Z"))).toBe(
      "2026-06-30",
    );
    expect(dueThrough("Europe/Paris", new Date("2026-07-01T07:30:00Z"))).toBe(
      "2026-07-01",
    );
    // 11:30 UTC is 07:30 in New York (EDT, UTC-4): a new day there, but not
    // yet a due one.
    expect(
      dueThrough("America/New_York", new Date("2026-06-30T11:30:00Z")),
    ).toBe("2026-06-29");
  });

  it("agrees with the instant it is the counterpart of", () => {
    // The two are one rule said twice: a date is due exactly when its own
    // instant has passed, so the boundary must not fall between them.
    const instant = occurrenceInstant("2026-07-01", "Europe/Paris");
    expect(dueThrough("Europe/Paris", instant)).toBe("2026-07-01");
    expect(dueThrough("Europe/Paris", new Date(instant.getTime() - 1))).toBe(
      "2026-06-30",
    );
  });

  it("rejects an unknown timezone", () => {
    expect(() => firstOccurrence(weekly({ timezone: "Mars/Olympus" }))).toThrow(
      RecurrenceError,
    );
  });
});

describe("validation", () => {
  it("rejects a non-positive interval", () => {
    expect(() => firstOccurrence(weekly({ interval: 0 }))).toThrow(
      RecurrenceError,
    );
  });

  it("rejects an out-of-range weekday or day of month", () => {
    expect(() => firstOccurrence(weekly({ weekday: 8 }))).toThrow(
      RecurrenceError,
    );
    expect(() => firstOccurrence(monthly({ dayOfMonth: 32 }))).toThrow(
      RecurrenceError,
    );
  });
});

const daily = (overrides: Partial<RecurrenceRule> = {}): RecurrenceRule => ({
  frequency: "daily",
  interval: 1,
  timezone: "Europe/Paris",
  startDate: "2026-01-01",
  ...overrides,
});

describe("daily recurrence", () => {
  it("starts on the start date, which always matches", () => {
    expect(firstOccurrence(daily())).toBe("2026-01-01");
    expect(firstOccurrence(daily({ startDate: "2026-03-29" }))).toBe(
      "2026-03-29",
    );
  });

  it("steps by the interval", () => {
    expect(nextOccurrence(daily(), "2026-01-01")).toBe("2026-01-02");
    expect(nextOccurrence(daily({ interval: 3 }), "2026-01-01")).toBe(
      "2026-01-04",
    );
  });

  it("crosses a month and a year without special-casing them", () => {
    expect(nextOccurrence(daily(), "2026-01-31")).toBe("2026-02-01");
    expect(nextOccurrence(daily(), "2026-12-31")).toBe("2027-01-01");
    // 2028 is a leap year.
    expect(nextOccurrence(daily(), "2028-02-28")).toBe("2028-02-29");
  });

  it("needs no weekday or day of month", () => {
    expect(() => firstOccurrence(daily())).not.toThrow();
  });
});

describe("the nth weekday of the month", () => {
  const secondTuesday = (
    overrides: Partial<RecurrenceRule> = {},
  ): RecurrenceRule => ({
    frequency: "monthly",
    interval: 1,
    weekday: 2,
    weekOfMonth: 2,
    timezone: "Europe/Paris",
    startDate: "2026-01-01",
    ...overrides,
  });

  it("counts from the start of the month", () => {
    // January 2026 starts on a Thursday: Tuesdays are 6, 13, 20, 27.
    expect(firstOccurrence(secondTuesday())).toBe("2026-01-13");
    expect(firstOccurrence(secondTuesday({ weekOfMonth: 1 }))).toBe(
      "2026-01-06",
    );
    expect(firstOccurrence(secondTuesday({ weekOfMonth: 4 }))).toBe(
      "2026-01-27",
    );
  });

  it("counts back from the end for `last`", () => {
    // The last Tuesday of January 2026 is the 27th; of February, the 24th.
    expect(firstOccurrence(secondTuesday({ weekOfMonth: "last" }))).toBe(
      "2026-01-27",
    );
    expect(
      nextOccurrence(secondTuesday({ weekOfMonth: "last" }), "2026-01-27"),
    ).toBe("2026-02-24");
  });

  it("moves to the next month when this month's has passed", () => {
    expect(firstOccurrence(secondTuesday({ startDate: "2026-01-20" }))).toBe(
      "2026-02-10",
    );
  });

  it("recomputes within each month rather than adding four weeks", () => {
    // The naive "+28 days" would give 2026-02-10 → 2026-03-10, which happens
    // to be right, and 2026-03-10 → 2026-04-07, which is the *first* Tuesday
    // of April. The second is the 14th.
    expect(nextOccurrence(secondTuesday(), "2026-01-13")).toBe("2026-02-10");
    expect(nextOccurrence(secondTuesday(), "2026-03-10")).toBe("2026-04-14");
  });

  it("honours the interval in months", () => {
    expect(nextOccurrence(secondTuesday({ interval: 3 }), "2026-01-13")).toBe(
      "2026-04-14",
    );
  });

  it("keeps the fourth week inside the shortest month", () => {
    // Every month has at least four of each weekday, February included, so
    // the fourth never rolls into the next month. February 2026 begins on a
    // Sunday: its Tuesdays are the 3rd, 10th, 17th and 24th.
    expect(
      firstOccurrence(
        secondTuesday({ weekOfMonth: 4, startDate: "2026-02-01" }),
      ),
    ).toBe("2026-02-24");
    // And in a 28-day February the fourth and the last are the same day.
    expect(
      firstOccurrence(
        secondTuesday({ weekOfMonth: "last", startDate: "2026-02-01" }),
      ),
    ).toBe("2026-02-24");
  });

  it("refuses the combinations that would need a guess", () => {
    // Both ways of naming the day at once.
    expect(() => firstOccurrence(secondTuesday({ dayOfMonth: 3 }))).toThrow(
      RecurrenceError,
    );
    // A week with no weekday to count.
    expect(() => firstOccurrence(secondTuesday({ weekday: null }))).toThrow(
      RecurrenceError,
    );
    // A week of the month on something that is not monthly.
    expect(() =>
      firstOccurrence(secondTuesday({ frequency: "weekly" })),
    ).toThrow(RecurrenceError);
  });
});

describe("a series that ends after a number of times", () => {
  const twelve = monthly({ count: 12 });

  it("stops the run at the count", () => {
    const dates = occurrencesUpTo(twelve, "2027-12-31");
    expect(dates).toHaveLength(12);
    expect(dates.at(-1)).toBe("2026-12-01");
  });

  it("counts what already happened, so a resumed run still ends", () => {
    const dates = occurrencesUpTo(twelve, "2027-12-31", {
      from: "2026-09-01",
      alreadyGenerated: 9,
    });
    expect(dates).toEqual(["2026-10-01", "2026-11-01", "2026-12-01"]);
  });

  it("produces nothing once the count is spent", () => {
    expect(
      occurrencesUpTo(twelve, "2027-12-31", {
        from: "2026-12-01",
        alreadyGenerated: 12,
      }),
    ).toEqual([]);
  });

  it("leaves an uncounted rule exactly as it was", () => {
    expect(occurrencesUpTo(monthly(), "2026-06-30")).toHaveLength(6);
  });

  it("reports what is left", () => {
    expect(remainingOf(twelve, 0)).toBe(12);
    expect(remainingOf(twelve, 12)).toBe(0);
    // Never negative: an extra occurrence from a concurrent worker must not
    // wrap round into "one more is due".
    expect(remainingOf(twelve, 13)).toBe(0);
    expect(remainingOf(monthly(), 500)).toBe(Infinity);
  });

  it("rejects a count that is not a positive whole number", () => {
    expect(() => firstOccurrence(monthly({ count: 0 }))).toThrow(
      RecurrenceError,
    );
    expect(() => firstOccurrence(monthly({ count: 1.5 }))).toThrow(
      RecurrenceError,
    );
  });
});

/**
 * Picking a series up again after it stood still — paused, or in an archived
 * group. What fell due meanwhile is skipped, not back-filled.
 */
describe("resuming a series", () => {
  it("starts at the first occurrence that has not yet come due", () => {
    // Paused after 1 March, resumed on 20 June at noon in Paris: April, May
    // and June have gone, and July is next.
    expect(
      firstOccurrenceDueAfter(monthly(), new Date("2026-06-20T10:00:00Z"), {
        from: "2026-03-01",
      }),
    ).toBe("2026-07-01");
  });

  it("keeps today when it is resumed before nine, and drops it after", () => {
    // 06:30 and 07:30 UTC are 08:30 and 09:30 in Paris (CEST, UTC+2).
    expect(
      firstOccurrenceDueAfter(daily(), new Date("2026-07-01T06:30:00Z"), {
        from: "2026-06-01",
      }),
    ).toBe("2026-07-01");
    expect(
      firstOccurrenceDueAfter(daily(), new Date("2026-07-01T07:30:00Z"), {
        from: "2026-06-01",
      }),
    ).toBe("2026-07-02");
  });

  it("stays on the series' own days rather than jumping to the resume date", () => {
    // Every other month from January: March, May, July — never June or August.
    expect(
      firstOccurrenceDueAfter(
        monthly({ interval: 2 }),
        new Date("2026-06-20T10:00:00Z"),
        { from: "2026-03-01" },
      ),
    ).toBe("2026-07-01");
    // A fortnightly Monday series keeps its fortnight.
    expect(
      firstOccurrenceDueAfter(
        weekly({ interval: 2 }),
        new Date("2026-02-10T10:00:00Z"),
        { from: "2026-01-05" },
      ),
    ).toBe("2026-02-16");
  });

  it("walks from the start when nothing has been generated yet", () => {
    expect(
      firstOccurrenceDueAfter(monthly(), new Date("2026-06-20T10:00:00Z")),
    ).toBe("2026-07-01");
    // A series that has not begun yet is not moved.
    expect(
      firstOccurrenceDueAfter(
        monthly({ startDate: "2026-09-01" }),
        new Date("2026-06-20T10:00:00Z"),
      ),
    ).toBe("2026-09-01");
  });

  it("is null for a series that ended while it stood still", () => {
    expect(
      firstOccurrenceDueAfter(
        monthly({ endDate: "2026-05-31" }),
        new Date("2026-06-20T10:00:00Z"),
        { from: "2026-03-01" },
      ),
    ).toBeNull();
  });

  it("lets a catch-up walk past what a pause skipped, without counting it", () => {
    // The worker's side of the same decision: from the last occurrence, but
    // not before the marker a resume set.
    expect(
      occurrencesUpTo(monthly({ count: 4 }), "2026-12-31", {
        from: "2026-02-01",
        alreadyGenerated: 2,
        notBefore: "2026-07-01",
      }),
    ).toEqual(["2026-07-01", "2026-08-01"]);
    // And the cap counts only what it returns.
    expect(
      occurrencesUpTo(daily(), "2026-12-31", {
        from: "2026-01-01",
        notBefore: "2026-12-30",
        maxOccurrences: 2,
      }),
    ).toEqual(["2026-12-30", "2026-12-31"]);
  });
});

describe("previewing a rule", () => {
  it("hands back the next few dates from the start", () => {
    expect(upcomingOccurrences(monthly(), 3)).toEqual([
      "2026-01-01",
      "2026-02-01",
      "2026-03-01",
    ]);
  });

  it("never previews more than the rule will produce", () => {
    expect(upcomingOccurrences(monthly({ count: 2 }), 5)).toHaveLength(2);
    expect(upcomingOccurrences(monthly({ endDate: "2026-02-28" }), 5)).toEqual([
      "2026-01-01",
      "2026-02-01",
    ]);
  });

  it("is empty for a rule that never happens", () => {
    // An end date before the first occurrence.
    expect(upcomingOccurrences(monthly({ endDate: "2025-12-31" }), 3)).toEqual(
      [],
    );
  });
});

/**
 * An edit starts a rule again from a date, and the series' last entry was
 * made under the version before it. Stepping on from that entry would carry
 * the old version's days forward, or find nothing at all.
 */
describe("a rule that was edited", () => {
  it("steps on from the last entry when the rule is unchanged", () => {
    expect(occurrenceAfter(monthly(), "2026-03-01")).toBe("2026-04-01");
    expect(occurrenceAfter(monthly(), null)).toBe("2026-01-01");
  });

  it("starts on the new rule's own days when the last entry came before it", () => {
    // Moved from Mondays to Fridays from 6 October: a Monday plus a week is a
    // Monday, which is the bug this answers.
    const friday = weekly({ weekday: 5, startDate: "2026-10-06" });
    expect(occurrenceAfter(friday, "2026-09-28")).toBe("2026-10-09");
  });

  it("does not end the series when the step falls short of the new start", () => {
    // From the 1st to the 20th, starting again in December. One month on from
    // the last entry is 20 November — before the start, so not an occurrence.
    const rule = monthly({ dayOfMonth: 20, startDate: "2026-12-01" });
    expect(occurrenceAfter(rule, "2026-10-01")).toBe("2026-12-20");
    expect(occurrencesUpTo(rule, "2027-01-31", { from: "2026-10-01" })).toEqual(
      ["2026-12-20", "2027-01-20"],
    );
  });

  it("picks up after a pause on the new rule's days", () => {
    const friday = weekly({ weekday: 5, startDate: "2026-10-06" });
    expect(
      firstOccurrenceDueAfter(friday, new Date("2026-10-12T12:00:00Z"), {
        from: "2026-09-28",
      }),
    ).toBe("2026-10-16");
  });
});

describe("where an edit starts", () => {
  it("starts in the period the next date falls in, so the cadence holds", () => {
    // Every two months on the 5th, next on 5 December: the edit starts on
    // 1 December, and an unchanged rule still lands on the 5th.
    expect(
      editWindow({
        frequency: "monthly",
        next: "2026-12-05",
        last: "2026-10-05",
        today: "2026-10-06",
      }),
    ).toEqual({ earliest: "2026-10-06", from: "2026-12-01" });
  });

  it("moves a monthly day within the coming month, not into the one paid", () => {
    const { from } = editWindow({
      frequency: "monthly",
      next: "2026-11-05",
      last: "2026-10-05",
      today: "2026-10-10",
    });
    expect(from).toBe("2026-11-01");
    // The 5th moved to the 1st arrives on 1 November, not 1 December…
    expect(firstOccurrence(monthly({ startDate: from }))).toBe("2026-11-01");
    // …and moved to the 20th, on 20 November, not a second time in October.
    expect(firstOccurrence(monthly({ dayOfMonth: 20, startDate: from }))).toBe(
      "2026-11-20",
    );
  });

  it("starts a weekly rule on the Monday of its next week", () => {
    expect(
      editWindow({
        frequency: "weekly",
        next: "2026-10-16",
        last: "2026-10-09",
        today: "2026-10-12",
      }).from,
    ).toBe("2026-10-12");
  });

  it("never starts on a day that is over, nor before today", () => {
    // A paused series whose marker lies in March.
    expect(
      editWindow({
        frequency: "monthly",
        next: "2026-03-01",
        last: "2026-02-01",
        today: "2026-10-06",
      }),
    ).toEqual({ earliest: "2026-10-06", from: "2026-10-06" });
  });

  it("counts today when its entry has not been added yet", () => {
    expect(
      editWindow({
        frequency: "monthly",
        next: "2026-10-06",
        last: "2026-09-06",
        today: "2026-10-06",
      }),
    ).toEqual({ earliest: "2026-10-06", from: "2026-10-06" });
  });

  it("starts after the last entry when that is later than today", () => {
    expect(
      editWindow({
        frequency: "daily",
        next: null,
        last: "2026-10-08",
        today: "2026-10-06",
      }),
    ).toEqual({ earliest: "2026-10-09", from: "2026-10-09" });
  });

  it("names the first day of a period", () => {
    expect(periodStart("daily", "2026-10-08")).toBe("2026-10-08");
    // 8 October 2026 is a Thursday.
    expect(periodStart("weekly", "2026-10-08")).toBe("2026-10-05");
    expect(periodStart("monthly", "2026-10-08")).toBe("2026-10-01");
    expect(periodStart("yearly", "2026-10-08")).toBe("2026-10-01");
  });
});

describe("the calendar the rules are read on", () => {
  const monthly = {
    frequency: "monthly",
    interval: 1,
    timezone: "Europe/Zurich",
  } as const;

  it("runs over the end of a year, and through a century with no leap day", () => {
    expect(
      upcomingOccurrences(
        { ...monthly, dayOfMonth: 31, startDate: "2099-12-01" },
        3,
      ),
    ).toEqual(["2099-12-31", "2100-01-31", "2100-02-28"]);
  });

  it("refuses a day the calendar does not have", () => {
    expect(() =>
      firstOccurrence({ ...monthly, startDate: "2025-02-30" }),
    ).toThrow(RecurrenceError);
  });

  it("keeps a first day whose midnight comes round twice", () => {
    // Havana puts its clocks back at midnight on 2 November 2025, a Sunday.
    // Compared as instants, the first Sunday fell before the start it was.
    const rule = {
      ...monthly,
      weekday: 7,
      weekOfMonth: 1,
      timezone: "America/Havana",
      startDate: "2025-11-02",
    } as const;
    expect(firstOccurrence(rule)).toBe("2025-11-02");
  });

  it("ends rather than naming a day past the year 9999", () => {
    const rule = { ...monthly, interval: 1_000_000, startDate: "2025-01-01" };
    expect(nextOccurrence(rule, "2025-01-01")).toBeNull();
    expect(
      nextOccurrence({ ...rule, interval: Number.MAX_VALUE }, "2025-01-01"),
    ).toBeNull();
  });
});

describe("what the browser is sent", () => {
  /*
   * The repeat sheet and the entry form read `occurrences.ts`. Luxon there is
   * a time zone library in the largest download in the app, for a preview of
   * three dates.
   */
  it("is the calendar and not the time zone library", () => {
    const source = readFileSync("src/modules/recurring/occurrences.ts", "utf8");
    const imported = [...source.matchAll(/from "([^"]+)"/g)].map(([, m]) => m);
    expect(imported).toEqual(["@/lib/timezones"]);

    for (const file of [
      "src/components/entries/add-entry-form.tsx",
      "src/components/entries/recurrence-sheet.tsx",
      "src/components/entries/draft-fields.ts",
    ]) {
      expect(readFileSync(file, "utf8"), file).not.toContain(
        'recurring/schedule"',
      );
    }
  });
});
