import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import { todayInZone } from "@/lib/timezones";
import {
  addDays,
  coversDayFor,
  DAILY_VERSIONS,
  isNightlyHour,
  MONTHLY_VERSIONS,
  selectVersionsToPrune,
  type KeptVersion,
} from "./tiers";

/** A version for `day`, taken at 03:00 UTC the morning after. */
function versionFor(day: string, id = `v-${day}`): KeptVersion {
  return {
    id,
    coversDay: day,
    takenAt: new Date(`${addDays(day, 1)}T03:00:00Z`),
  };
}

/** What survives a prune. */
function survivors(
  versions: readonly KeptVersion[],
  timezone: string,
  now: Date,
): KeptVersion[] {
  const gone = new Set(selectVersionsToPrune(versions, timezone, now));
  return versions.filter((version) => !gone.has(version.id));
}

/**
 * Runs `days` nights of a group, taking a version on each night `changed`
 * says it changed and pruning after every one, as the job does.
 */
function simulate(
  start: string,
  days: number,
  changed: (night: number) => boolean,
  timezone = "UTC",
): { kept: KeptVersion[]; today: string } {
  let kept: KeptVersion[] = [];
  let day = start;
  for (let night = 0; night < days; night += 1) {
    const now = new Date(`${addDays(day, 1)}T03:00:00Z`);
    if (changed(night) || kept.length === 0) {
      kept = [...kept, versionFor(day)];
    }
    kept = survivors(kept, timezone, now);
    day = addDays(day, 1);
  }
  return { kept, today: day };
}

const UTC_DAY = fc
  .integer({ min: Date.UTC(2020, 0, 1), max: Date.UTC(2030, 11, 31) })
  .map((at) => new Date(at).toISOString().slice(0, 10));

const ZONES = [
  "UTC",
  "Europe/Zurich",
  "America/Los_Angeles",
  "Pacific/Kiritimati",
  "Pacific/Pago_Pago",
  "Asia/Kathmandu",
];

describe("the day a version stands for", () => {
  it("is the day before, on the group's own clock", () => {
    const at = new Date("2026-03-04T02:00:00Z"); // 03:00 in Zurich
    expect(coversDayFor(at, "Europe/Zurich")).toBe("2026-03-03");
    // 18:00 on the 3rd in Los Angeles: the day before is the 2nd.
    expect(coversDayFor(at, "America/Los_Angeles")).toBe("2026-03-02");
  });

  it("is three in the morning in each zone exactly once a day", () => {
    for (const zone of ZONES) {
      let hits = 0;
      for (let hour = 0; hour < 24; hour += 1) {
        const now = new Date(Date.UTC(2026, 5, 10, hour, 15));
        if (isNightlyHour(zone, now)) hits += 1;
      }
      // Kathmandu is UTC+5:45: three o'clock there starts at 21:15 UTC.
      expect(hits, zone).toBe(1);
    }
  });

  it("falls back to UTC's clock for a zone the runtime does not know", () => {
    expect(
      isNightlyHour("Nowhere/Atlantis", new Date("2026-01-01T03:20:00Z")),
    ).toBe(true);
    expect(
      isNightlyHour("Nowhere/Atlantis", new Date("2026-01-01T04:20:00Z")),
    ).toBe(false);
  });
});

describe("selectVersionsToPrune", () => {
  it("keeps everything for a group with fewer than 30 days of versions", () => {
    const { kept } = simulate("2026-01-01", 25, () => true);
    expect(kept).toHaveLength(25);
  });

  it("settles at 30 days and 12 months after 400 days of daily changes", () => {
    const { kept, today } = simulate("2025-01-01", 400, () => true);
    const days = kept.map((version) => version.coversDay).sort();
    const windowStart = addDays(today, -(DAILY_VERSIONS - 1));
    const recent = days.filter((day) => day >= windowStart);
    const older = days.filter((day) => day < windowStart);
    // Today's version is not taken yet, so the last 30 days hold 29.
    expect(recent).toHaveLength(DAILY_VERSIONS - 1);
    // One per month end, at most 12 months back.
    expect(older.length).toBeLessThanOrEqual(MONTHLY_VERSIONS);
    for (const day of older) {
      expect(addDays(day, 1).slice(8, 10), day).toBe("01");
    }
    // Nothing older than twelve months.
    expect(days[0] >= addDays(today, -366)).toBe(true);
  });

  it("keeps the one version of a group nobody touched for months", () => {
    const { kept } = simulate("2025-01-01", 400, (night) => night === 0);
    expect(kept.map((version) => version.coversDay)).toEqual(["2025-01-01"]);
  });

  it("keeps a quiet group's month-end versions as whatever stood then", () => {
    // Changed on the 10th of each month only.
    const { kept } = simulate("2025-01-01", 400, (night) => {
      const day = addDays("2025-01-01", night);
      return day.slice(8, 10) === "10";
    });
    const days = kept.map((version) => version.coversDay);
    // Only days that changed are ever kept, and a month holds one of them.
    for (const day of days) expect(day.slice(8, 10)).toBe("10");
    expect(days.length).toBeGreaterThanOrEqual(MONTHLY_VERSIONS - 1);
    expect(days.length).toBeLessThanOrEqual(MONTHLY_VERSIONS + 1);
  });

  it("reads 'today' in the group's zone", () => {
    // 23:30 UTC on 30 June is already 1 July in Zurich: June's month-end is
    // then a month back, and a version of 29 June no longer has a daily
    // slot of its own if a newer one of 30 June exists.
    const now = new Date("2026-06-30T23:30:00Z");
    expect(todayInZone("Europe/Zurich", now)).toBe("2026-07-01");
    const versions = [versionFor("2026-06-29"), versionFor("2026-06-30")];
    expect(selectVersionsToPrune(versions, "Europe/Zurich", now)).toEqual([]);
  });

  it("keeps the newest of two written for one day, and drops the other", () => {
    const first = {
      id: "a",
      coversDay: "2026-03-03",
      takenAt: new Date("2026-03-04T03:00:00Z"),
    };
    const second = {
      id: "b",
      coversDay: "2026-03-03",
      takenAt: new Date("2026-03-04T03:30:00Z"),
    };
    expect(
      selectVersionsToPrune(
        [first, second],
        "UTC",
        new Date("2026-03-04T04:00:00Z"),
      ),
    ).toEqual(["a"]);
  });

  it("never prunes the newest, whatever the clock says", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(UTC_DAY, { minLength: 1, maxLength: 80 }),
        UTC_DAY,
        fc.constantFrom(...ZONES),
        (days, today, zone) => {
          const versions = days.map((day) => versionFor(day));
          const newest = days.slice().sort().at(-1)!;
          const gone = selectVersionsToPrune(
            versions,
            zone,
            new Date(`${today}T12:00:00Z`),
          );
          expect(gone).not.toContain(`v-${newest}`);
        },
      ),
    );
  });

  it("returns only ids it was given, each once, and is stable on its result", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(UTC_DAY, { maxLength: 120 }),
        UTC_DAY,
        fc.constantFrom(...ZONES),
        (days, today, zone) => {
          const versions = days.map((day) => versionFor(day));
          const now = new Date(`${today}T12:00:00Z`);
          const gone = selectVersionsToPrune(versions, zone, now);
          expect(new Set(gone).size).toBe(gone.length);
          const ids = new Set(versions.map((version) => version.id));
          for (const id of gone) expect(ids.has(id)).toBe(true);
          // Pruning what is left deletes nothing more.
          const left = versions.filter((version) => !gone.includes(version.id));
          expect(selectVersionsToPrune(left, zone, now)).toEqual([]);
        },
      ),
    );
  });

  it("never keeps more than the tiers allow", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(UTC_DAY, { maxLength: 400 }),
        UTC_DAY,
        fc.constantFrom(...ZONES),
        (days, today, zone) => {
          const versions = days.map((day) => versionFor(day));
          const kept = survivors(
            versions,
            zone,
            new Date(`${today}T12:00:00Z`),
          );
          // A slot per daily day, per month, the newest, the newest written.
          expect(kept.length).toBeLessThanOrEqual(
            DAILY_VERSIONS + MONTHLY_VERSIONS + 2,
          );
        },
      ),
    );
  });

  it("keeps, for every day of the last 30, what stood at its end", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(UTC_DAY, { minLength: 1, maxLength: 200 }),
        UTC_DAY,
        (days, today) => {
          const versions = days.map((day) => versionFor(day));
          const kept = survivors(
            versions,
            "UTC",
            new Date(`${today}T12:00:00Z`),
          );
          for (let back = 0; back < DAILY_VERSIONS; back += 1) {
            const day = addDays(today, -back);
            const stood = days
              .filter((d) => d <= day)
              .sort()
              .at(-1);
            if (stood) {
              expect(kept.map((version) => version.coversDay)).toContain(stood);
            }
          }
        },
      ),
    );
  });
});
