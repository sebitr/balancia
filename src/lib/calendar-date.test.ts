import { DateTime } from "luxon";
import { describe, expect, it } from "vitest";
import {
  isAcceptedCalendarDate,
  isCalendarDate,
  isInCalendarRange,
  isStorableDate,
  monthStartOf,
  weekdayOf,
  weekStartOf,
} from "./calendar-date";

/**
 * A date is a day the calendar has, not a string of the right shape.
 *
 * `Date.parse` said yes to every one of the impossible days below — it rolls
 * them over into the next month — and PostgreSQL said no, as a 500.
 */

describe("isCalendarDate", () => {
  it.each([
    "2025-02-30",
    "2025-04-31",
    "2025-13-01",
    "2025-00-10",
    "2025-06-00",
  ])("refuses %s, which the calendar does not have", (value) => {
    expect(isCalendarDate(value)).toBe(false);
  });

  it("accepts a leap day in a leap year, and only then", () => {
    expect(isCalendarDate("2024-02-29")).toBe(true);
    expect(isCalendarDate("2025-02-29")).toBe(false);
    expect(isCalendarDate("2000-02-29")).toBe(true);
    expect(isCalendarDate("1900-02-29")).toBe(false);
  });

  it("refuses anything that is not exactly YYYY-MM-DD", () => {
    for (const value of [
      "",
      "2025-2-3",
      "02/03/2025",
      "2025-02-03T00:00:00Z",
      " 2025-02-03",
      "2025-W06",
      "2025-034",
    ]) {
      expect(isCalendarDate(value)).toBe(false);
    }
  });
});

describe("the years Balancia accepts", () => {
  it("refuses year zero, which PostgreSQL does not have", () => {
    expect(isAcceptedCalendarDate("0000-01-01")).toBe(false);
    expect(isStorableDate("0000-01-01")).toBe(false);
  });

  it("refuses a year that is a slip of the finger", () => {
    expect(isAcceptedCalendarDate("0202-05-01")).toBe(false);
    expect(isAcceptedCalendarDate("3025-05-01")).toBe(false);
    expect(isInCalendarRange("1899-12-31")).toBe(false);
  });

  it("accepts both ends of the range", () => {
    expect(isAcceptedCalendarDate("1900-01-01")).toBe(true);
    expect(isAcceptedCalendarDate("2999-12-31")).toBe(true);
  });

  it("still reads back a stored day from before the range", () => {
    // A list cursor names a row that already exists; refusing it would send
    // the reader back to the top every time they scrolled past that row.
    expect(isStorableDate("1850-03-01")).toBe(true);
    expect(isStorableDate("1850-02-30")).toBe(false);
  });
});

describe("the weekday, week and month of a day", () => {
  it.each([
    ["2026-03-09", 1, "2026-03-09", "2026-03-01"],
    // A Sunday belongs to the week before it, across a year's end too.
    ["2023-01-01", 7, "2022-12-26", "2023-01-01"],
    ["2024-02-29", 4, "2024-02-26", "2024-02-01"],
  ])("places %s", (day, weekday, week, month) => {
    expect(weekdayOf(day)).toBe(weekday);
    expect(weekStartOf(day)).toBe(week);
    expect(monthStartOf(day)).toBe(month);
  });

  it("says what luxon says, on every day of nine years and in any zone", () => {
    // The second skips midnight itself when its clocks go forward.
    for (const zone of ["utc", "America/Sao_Paulo", "Pacific/Auckland"]) {
      let day = DateTime.fromISO("2015-12-28", { zone: "utc" });
      for (let step = 0; step < 366 * 9; step += 1) {
        const iso = day.toISODate()!;
        const there = DateTime.fromISO(iso, { zone });
        expect(
          [weekdayOf(iso), weekStartOf(iso), monthStartOf(iso)],
          `${iso} in ${zone}`,
        ).toEqual([
          there.weekday,
          there.startOf("week").toISODate(),
          there.startOf("month").toISODate(),
        ]);
        day = day.plus({ days: 1 });
      }
    }
  });
});
