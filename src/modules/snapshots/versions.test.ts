import { describe, expect, it } from "vitest";
import { addDays } from "./tiers";
import { arrangeVersions, type ListedVersion } from "./versions";

function version(day: string, entryCount = 3): ListedVersion {
  return {
    id: `v-${day}`,
    coversDay: day,
    entryCount,
    lastChangedBy: { name: "Ada", isReader: false },
  };
}

const TODAY = "2026-03-20";

describe("arrangeVersions", () => {
  it("lists the last 30 days newest first, and says a quiet stretch once", () => {
    const { recent, monthly } = arrangeVersions(
      [version("2026-03-12"), version("2026-03-19"), version("2026-03-03")],
      TODAY,
      { keeping: true },
    );
    expect(monthly).toEqual([]);
    expect(
      recent.map((row) =>
        row.kind === "quiet" ? `quiet ${row.from}..${row.to}` : row.coversDay,
      ),
    ).toEqual([
      "2026-03-19",
      "quiet 2026-03-13..2026-03-18",
      "2026-03-12",
      "quiet 2026-03-04..2026-03-11",
      "2026-03-03",
    ]);
  });

  it("calls the days since the newest quiet only while versions are kept", () => {
    const kept = arrangeVersions([version("2026-03-15")], TODAY, {
      keeping: true,
    });
    expect(kept.recent[0]).toEqual({
      kind: "quiet",
      from: "2026-03-16",
      to: "2026-03-19",
    });
    const off = arrangeVersions([version("2026-03-15")], TODAY, {
      keeping: false,
    });
    expect(off.recent[0]).toMatchObject({ kind: "version" });
  });

  it("puts what is older than 30 days under Each month, and closes the gap", () => {
    const { recent, monthly } = arrangeVersions(
      [version("2026-03-18"), version("2026-01-31"), version("2025-12-31")],
      TODAY,
      { keeping: true },
    );
    const windowStart = addDays(TODAY, -29);
    expect(recent.at(-1)).toEqual({
      kind: "quiet",
      from: windowStart,
      to: "2026-03-17",
    });
    expect(
      monthly.map((row) => row.kind === "version" && row.coversDay),
    ).toEqual(["2026-01-31", "2025-12-31"]);
  });

  it("shows a group nobody touched for months as one month row", () => {
    const { recent, monthly } = arrangeVersions(
      [version("2025-11-02")],
      TODAY,
      { keeping: true },
    );
    // The whole 30 days are one quiet row: nothing changed in any of them.
    expect(recent).toEqual([
      { kind: "quiet", from: addDays(TODAY, -29), to: addDays(TODAY, -1) },
    ]);
    expect(monthly).toHaveLength(1);
  });

  it("says nothing at all of a group with no version yet", () => {
    expect(arrangeVersions([], TODAY, { keeping: true })).toEqual({
      recent: [],
      monthly: [],
    });
  });
});
