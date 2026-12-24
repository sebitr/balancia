import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  bundleName,
  destinationTag,
  isListedBy,
  parseBundle,
  parseBundleName,
  parseReceipt,
  receiptName,
  selectExpired,
  selectPrunable,
} from "./naming";

/**
 * Retention deletes files in somebody's cloud account. The tests that matter
 * here are the ones about what it must NOT touch — and, since a folder can be
 * shared, whose files it must not touch.
 */

const at = (iso: string) => new Date(iso);

const MINE = destinationTag("3f2a9c1b-7d4e-4a10-9b2c-0e1f2a3b4c5d");
const THEIRS = destinationTag("9e8d7c6b-5a49-4382-a716-151413121110");

describe("destinationTag", () => {
  it("is the first twelve hex digits of the destination's id", () => {
    expect(MINE).toBe("3f2a9c1b7d4e");
  });

  it("refuses anything that is not an id", () => {
    expect(() => destinationTag("not-an-id")).toThrow();
    expect(() => destinationTag("")).toThrow();
  });
});

describe("bundleName", () => {
  it("is sortable, in UTC, to the second, and says which destination wrote it", () => {
    expect(bundleName(at("2026-10-09T03:30:12.345Z"), MINE)).toBe(
      "balancia-backup-3f2a9c1b7d4e-20261009T033012Z.json.gz.age",
    );
  });

  it("reads back to the second it was written, and to the destination", () => {
    const written = at("2026-10-09T03:30:12.000Z");

    expect(parseBundleName(bundleName(written, MINE))?.toISOString()).toBe(
      written.toISOString(),
    );
    expect(parseBundle(bundleName(written, MINE))?.tag).toBe(MINE);
  });

  it("gives two destinations writing in the same second two files", () => {
    const now = at("2026-10-09T03:30:12Z");

    expect(bundleName(now, MINE)).not.toBe(bundleName(now, THEIRS));
  });

  it("will not be given a tag it did not make", () => {
    expect(() => bundleName(at("2026-10-09T03:30:12Z"), "../x")).toThrow();
  });
});

describe("parseBundleName", () => {
  it("still reads a name from before backups carried a tag", () => {
    const legacy = "balancia-backup-20261009T033012Z.json.gz.age";

    expect(parseBundleName(legacy)?.toISOString()).toBe(
      "2026-10-09T03:30:12.000Z",
    );
    expect(parseBundle(legacy)?.tag).toBeNull();
  });

  it.each([
    "balancia-backup-20261009T033012Z.json.gz.age.bak",
    "balancia-backup-20261009T033012Z.json",
    "my-balancia-backup-20261009T033012Z.json.gz.age",
    "notes.txt",
    "",
    "balancia-backup-99999999T999999Z.json.gz.age",
    "balancia-backup-3f2a9c1b7d4e-99999999T999999Z.json.gz.age",
    "balancia-backup-3F2A9C1B7D4E-20261009T033012Z.json.gz.age",
    "balancia-backup-3f2a9c1b-20261009T033012Z.json.gz.age",
    "balancia-backup-3f2a9c1b7d4e-20261009T033012Z.json.gz.age.old",
  ])("does not recognise %j", (name) => {
    expect(parseBundleName(name)).toBeNull();
  });
});

describe("isListedBy", () => {
  const now = at("2026-10-09T03:30:12Z");

  it("offers a destination its own files", () => {
    expect(isListedBy(bundleName(now, MINE), MINE)).toBe(true);
  });

  it("does not offer it another destination's, though they share the folder", () => {
    expect(isListedBy(bundleName(now, THEIRS), MINE)).toBe(false);
  });

  it("offers an untagged file from before tags, which may be the owner's only copy", () => {
    expect(
      isListedBy("balancia-backup-20261009T033012Z.json.gz.age", MINE),
    ).toBe(true);
  });

  it("offers nothing that is not a backup", () => {
    expect(isListedBy("README.txt", MINE)).toBe(false);
  });
});

describe("receiptName", () => {
  const attachment = "0b7c1d2e-3f40-4a51-9b62-7c83d94ea5f6";

  it("names the attachment and the key it was encrypted to, and nothing the person typed", () => {
    expect(receiptName(attachment, "9f3a07c2")).toBe(
      `receipt-${attachment}-9f3a07c2.age`,
    );
  });

  it("gives the same receipt under two keys two files", () => {
    expect(receiptName(attachment, "9f3a07c2")).not.toBe(
      receiptName(attachment, "00c0ffee"),
    );
  });

  it("reads back the attachment and the key", () => {
    expect(parseReceipt(receiptName(attachment, "9f3a07c2"))).toEqual({
      attachmentId: attachment,
      fingerprint: "9f3a07c2",
    });
  });

  it("still reads a name from before the key was in it, as from no known key", () => {
    expect(parseReceipt(`receipt-${attachment}.age`)).toEqual({
      attachmentId: attachment,
      fingerprint: null,
    });
  });

  it.each([
    "receipt-not-an-id.age",
    `receipt-${attachment}-9F3A07C2.age`,
    `receipt-${attachment}-9f3a07.age`,
    `receipt-${attachment}.age.bak`,
    "notes.txt",
  ])("does not recognise %j", (name) => {
    expect(parseReceipt(name)).toBeNull();
  });

  it("will not be given a fingerprint that is not one", () => {
    expect(() => receiptName(attachment, "../x")).toThrow();
  });
});

describe("selectExpired", () => {
  const names = [1, 2, 3, 4, 5].map((day) =>
    bundleName(at(`2026-10-0${day}T03:00:00Z`), MINE),
  );
  const mine = { tag: MINE };

  it("returns the oldest beyond the newest N, oldest first", () => {
    expect(selectExpired(names, 3, mine)).toEqual([names[0], names[1]]);
  });

  it("is order-independent", () => {
    expect(selectExpired([...names].reverse(), 3, mine)).toEqual([
      names[0],
      names[1],
    ]);
  });

  it("deletes nothing while there are no more than N", () => {
    expect(selectExpired(names, 5, mine)).toEqual([]);
    expect(selectExpired(names, 50, mine)).toEqual([]);
  });

  it("never offers a file that is not one of ours", () => {
    const mixed = [
      ...names,
      "README.txt",
      "balancia-backup-20250101T000000Z.json.gz.age.old",
      "photos.zip",
    ];

    const expired = selectExpired(mixed, 1, mine);

    expect(expired).toEqual(names.slice(0, 4));
    expect(expired).not.toContain("README.txt");
  });

  it("never offers, or counts, another destination's backups in the same folder", () => {
    const theirs = [1, 2, 3, 4, 5, 6, 7].map((day) =>
      bundleName(at(`2026-10-0${day}T04:00:00Z`), THEIRS),
    );

    const expired = selectExpired([...theirs, ...names], 3, mine);

    // Their seven newer files do not push any of mine out of my newest three,
    // and none of theirs is mine to delete.
    expect(expired).toEqual([names[0], names[1]]);
    expect(selectExpired([...theirs, ...names], 1, { tag: THEIRS })).toEqual(
      theirs.slice(0, 6),
    );
  });

  it("leaves an untagged file alone unless this destination's history says it wrote it", () => {
    const legacyNames = [1, 2, 3].map(
      (day) => `balancia-backup-2026090${day}T030000Z.json.gz.age`,
    );
    const [oldest = "", middle = ""] = legacyNames;

    // Nobody can say whose these are: none is deleted, and none counts.
    expect(selectExpired([...legacyNames, ...names], 3, mine)).toEqual([
      names[0],
      names[1],
    ]);

    // Its history names two of them: those are its own, oldest of all.
    expect(
      selectExpired([...legacyNames, ...names], 3, {
        tag: MINE,
        legacyOwned: new Set([oldest, middle]),
      }),
    ).toEqual([oldest, middle, names[0], names[1]]);
  });

  it("refuses a nonsense limit rather than deleting everything", () => {
    expect(selectExpired(names, 0, mine)).toEqual([]);
    expect(selectExpired(names, -1, mine)).toEqual([]);
    expect(selectExpired(names, 1.5, mine)).toEqual([]);
    expect(selectExpired(names, Number.NaN, mine)).toEqual([]);
  });

  it("refuses a tag that is not one, rather than matching everything", () => {
    expect(selectExpired(names, 1, { tag: "" })).toEqual([]);
  });
});

describe("selectPrunable, by count", () => {
  it("is selectExpired, exactly", () => {
    const names = [1, 2, 3, 4, 5].map((day) =>
      bundleName(at(`2026-10-0${day}T03:00:00Z`), MINE),
    );
    const now = at("2026-10-05T04:00:00Z");

    expect(selectPrunable(names, 3, { tag: MINE }, "count", now)).toEqual(
      selectExpired(names, 3, { tag: MINE }),
    );
  });
});

/**
 * The tiered rule. What it keeps is a superset of what the count keeps, so the
 * property tests below are the ones that matter: whatever the folder holds,
 * tiers never delete a file the count would have kept, never one that is not
 * this destination's own, and never the newest.
 */
describe("selectPrunable, by tiers", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const NOW = at("2026-12-14T03:00:00Z");

  /** One backup a day at 03:00 UTC, the last one on `last`, `days` of them. */
  const daily = (last: Date, days: number, tag = MINE) =>
    Array.from({ length: days }, (_, back) =>
      bundleName(new Date(last.getTime() - back * DAY), tag),
    );

  /** What is kept, given what was there and what the rule deleted. */
  const kept = (names: readonly string[], deleted: readonly string[]) =>
    names.filter((name) => !deleted.includes(name));

  const stamps = (names: readonly string[]) =>
    names
      .map((name) => parseBundleName(name)?.toISOString().slice(0, 10))
      .sort();

  it("keeps a day for a month, a month for a year and a year for good, after 400 days of daily backups", () => {
    const names = daily(NOW, 400);

    const deleted = selectPrunable(names, 10, { tag: MINE }, "tiered", NOW);
    const left = kept(names, deleted);

    // Thirty days, 15 November to today.
    const days = Array.from({ length: 30 }, (_, back) =>
      new Date(NOW.getTime() - back * DAY).toISOString().slice(0, 10),
    );
    // The last of each of the ten months before November (November's own
    // end, the 30th, is already one of the thirty days).
    const months = [
      "2026-01-31",
      "2026-02-28",
      "2026-03-31",
      "2026-04-30",
      "2026-05-31",
      "2026-06-30",
      "2026-07-31",
      "2026-08-31",
      "2026-09-30",
      "2026-10-31",
    ];
    // And the end of last year, kept for good.
    const years = ["2025-12-31"];

    expect(stamps(left)).toEqual([...years, ...months, ...days].sort());
    expect(left).toHaveLength(41);
    // Oldest first, as the run deletes them.
    expect(deleted[0]).toBe(names[names.length - 1]);
  });

  it("keeps last year's end, and every year before it, however long ago", () => {
    const names = daily(NOW, 365 * 4);

    const left = kept(
      names,
      selectPrunable(names, 10, { tag: MINE }, "tiered", NOW),
    );

    // The first of these was written on 15 December 2022.
    for (const year of ["2022", "2023", "2024", "2025"]) {
      const ofYear = stamps(left).filter((day) => day?.startsWith(year));
      expect(ofYear).toEqual([`${year}-12-31`]);
    }
  });

  it("keeps a weekly destination's files as they fall, with fewer of them in the daily tier", () => {
    // Every Monday at 03:00 for a year and a half.
    const lastMonday = at("2026-12-14T03:00:00Z");
    const names = Array.from({ length: 78 }, (_, back) =>
      bundleName(new Date(lastMonday.getTime() - back * 7 * DAY), MINE),
    );

    const deleted = selectPrunable(names, 5, { tag: MINE }, "tiered", NOW);
    const left = kept(names, deleted);

    // The newest five, which cover the whole month.
    for (const name of names.slice(0, 5)) expect(left).toContain(name);
    // The last Monday of each of the eleven months before December...
    for (const day of [
      "2026-01-26",
      "2026-02-23",
      "2026-03-30",
      "2026-04-27",
      "2026-05-25",
      "2026-06-29",
      "2026-07-27",
      "2026-08-31",
      "2026-09-28",
      "2026-10-26",
      "2026-11-30",
    ]) {
      expect(stamps(left)).toContain(day);
    }
    // ...and of last year.
    expect(stamps(left)).toContain("2025-12-29");
    expect(deleted.length).toBeGreaterThan(0);
  });

  it("keeps the backup from before a quiet month for every day of it", () => {
    // Daily until 20 October, nothing written until 1 December (the group did
    // not change, and the weekly rewrite was not reached by a destination
    // paused meanwhile), then daily again.
    const before = daily(at("2026-10-20T03:00:00Z"), 60);
    const after = daily(NOW, 14);
    const names = [...after, ...before];

    const deleted = selectPrunable(names, 3, { tag: MINE }, "tiered", NOW);
    const left = kept(names, deleted);

    // 20 October stands for every day of 15–30 November in the daily tier,
    // and for the end of October in the monthly one.
    expect(stamps(left)).toContain("2026-10-20");
    // November wrote nothing; its end is 20 October again, not a gap.
    expect(stamps(left)).toEqual(
      [...stamps(after), "2026-08-31", "2026-09-30", "2026-10-20"].sort(),
    );
  });

  it("never deletes a backup just written under a clock that was set back", () => {
    // Written while the clock ran a year fast, then the clock was put right.
    const future = daily(at("2027-12-20T03:00:00Z"), 12);
    const real = daily(NOW, 40);
    const names = [...future, ...real];

    const deleted = selectPrunable(names, 10, { tag: MINE }, "tiered", NOW);

    // The count keeps the ten newest by name, which are all from the future...
    for (const name of future.slice(0, 10)) expect(deleted).not.toContain(name);
    // ...but the newest real one, and one for each of the last thirty days,
    // are kept too: the run that just wrote today's is not undone by it.
    expect(deleted).not.toContain(real[0]);
    for (const name of real.slice(0, 30)) expect(deleted).not.toContain(name);
    // Which is what the count alone would have done.
    expect(selectExpired(names, 10, { tag: MINE })).toContain(real[0]);
  });

  it("refuses a nonsense limit, tag or clock rather than deleting everything", () => {
    const names = daily(NOW, 100);

    expect(selectPrunable(names, 0, { tag: MINE }, "tiered", NOW)).toEqual([]);
    expect(selectPrunable(names, 1.5, { tag: MINE }, "tiered", NOW)).toEqual(
      [],
    );
    expect(selectPrunable(names, 10, { tag: "" }, "tiered", NOW)).toEqual([]);
    expect(
      selectPrunable(names, 10, { tag: MINE }, "tiered", new Date(Number.NaN)),
    ).toEqual([]);
  });

  // ── Properties ─────────────────────────────────────────────────────────────

  const FROM = Date.UTC(2021, 0, 1);
  const TO = Date.UTC(2028, 0, 1);
  const instant = fc
    .integer({ min: FROM / 1000, max: TO / 1000 })
    .map((seconds) => new Date(seconds * 1000));

  const LEGACY_A = "balancia-backup-20240301T030000Z.json.gz.age";
  const LEGACY_B = "balancia-backup-20240302T030000Z.json.gz.age";

  /** A folder as somebody's cloud might hold it: ours, and a good deal that is not. */
  const folder = fc.record({
    mine: fc.array(instant, { maxLength: 120 }),
    theirs: fc.array(instant, { maxLength: 30 }),
    legacy: fc.subarray([LEGACY_A, LEGACY_B]),
    legacyOwned: fc.subarray([LEGACY_A, LEGACY_B]),
    junk: fc.subarray([
      "README.txt",
      "balancia-backup-20250101T000000Z.json.gz.age.old",
      `receipt-${"0".repeat(8)}-0000-4000-8000-${"0".repeat(12)}-9f3a07c2.age`,
      `receipt-${"1".repeat(8)}-1111-4111-8111-${"1".repeat(12)}.age`,
      "balancia-backup-3f2a9c1b7d4e-20261301T000000Z.json.gz.age",
      "photos.zip",
    ]),
    keepLast: fc.integer({ min: 1, max: 40 }),
    now: instant,
  });

  const lay = (input: {
    mine: Date[];
    theirs: Date[];
    legacy: string[];
    legacyOwned: string[];
    junk: string[];
  }) => ({
    names: [
      ...input.mine.map((when) => bundleName(when, MINE)),
      ...input.theirs.map((when) => bundleName(when, THEIRS)),
      ...input.legacy,
      ...input.junk,
    ],
    owner: { tag: MINE, legacyOwned: new Set(input.legacyOwned) },
  });

  it("never deletes a file the count would keep", () => {
    fc.assert(
      fc.property(folder, (input) => {
        const { names, owner } = lay(input);
        const countDeletes = new Set(
          selectPrunable(names, input.keepLast, owner, "count", input.now),
        );
        for (const name of selectPrunable(
          names,
          input.keepLast,
          owner,
          "tiered",
          input.now,
        )) {
          expect(countDeletes.has(name)).toBe(true);
        }
      }),
    );
  });

  it("returns only this destination's own files: its tag, or a legacy name its history proves", () => {
    fc.assert(
      fc.property(folder, (input) => {
        const { names, owner } = lay(input);
        for (const mode of ["count", "tiered"] as const) {
          for (const name of selectPrunable(
            names,
            input.keepLast,
            owner,
            mode,
            input.now,
          )) {
            const parsed = parseBundle(name);
            expect(parsed).not.toBeNull();
            if (parsed?.tag === null) {
              expect(input.legacyOwned).toContain(name);
            } else {
              expect(parsed?.tag).toBe(MINE);
            }
          }
        }
      }),
    );
  });

  it("never returns a receipt, another destination's file, junk, or a legacy file it cannot prove", () => {
    fc.assert(
      fc.property(folder, (input) => {
        const { names, owner } = lay(input);
        const untouchable = new Set([
          ...input.junk,
          ...input.theirs.map((when) => bundleName(when, THEIRS)),
          ...input.legacy.filter((name) => !input.legacyOwned.includes(name)),
        ]);
        const deleted = selectPrunable(
          names,
          input.keepLast,
          owner,
          "tiered",
          input.now,
        );
        for (const name of deleted) {
          expect(untouchable.has(name)).toBe(false);
          expect(parseReceipt(name)).toBeNull();
        }
      }),
    );
  });

  it("never returns the newest of this destination's files, nor the newest at or before now", () => {
    fc.assert(
      fc.property(folder, (input) => {
        const { names, owner } = lay(input);
        const own = names
          .filter((name) => {
            const parsed = parseBundle(name);
            if (!parsed) return false;
            return parsed.tag === null
              ? input.legacyOwned.includes(name)
              : parsed.tag === MINE;
          })
          .sort(
            (a, b) =>
              (parseBundleName(b)?.getTime() ?? 0) -
                (parseBundleName(a)?.getTime() ?? 0) || (a < b ? 1 : -1),
          );
        const deleted = selectPrunable(
          names,
          input.keepLast,
          owner,
          "tiered",
          input.now,
        );
        if (own[0]) expect(deleted).not.toContain(own[0]);
        const newestSoFar = own.find(
          (name) =>
            (parseBundleName(name)?.getTime() ?? 0) <= input.now.getTime(),
        );
        if (newestSoFar) expect(deleted).not.toContain(newestSoFar);
      }),
    );
  });

  it("returns what it deletes oldest first, each once", () => {
    fc.assert(
      fc.property(folder, (input) => {
        const { names, owner } = lay(input);
        const deleted = selectPrunable(
          [...names, ...names],
          input.keepLast,
          owner,
          "tiered",
          input.now,
        );
        expect(new Set(deleted).size).toBe(deleted.length);
        const times = deleted.map((name) => parseBundleName(name)?.getTime());
        expect(times).toEqual([...times].sort((a = 0, b = 0) => a - b));
      }),
    );
  });
});
