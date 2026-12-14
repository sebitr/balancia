import { addDays, DAILY_VERSIONS } from "./tiers";

/**
 * The list of earlier versions as the screen reads it (frame S1): "Last 30
 * days", then "Each month", with every stretch the group did not change in
 * said as one row rather than left as a gap.
 *
 * Pure, so what the list claims is tested without a database. It claims a
 * little more than the rows hold: a version is written only when the group
 * changed, so the days between two versions are days nothing changed. That
 * is true while versions are being kept, and the caller says whether they are
 * — with the administrator's switch off, the days since the newest are not
 * known to be quiet, and are not called so.
 */

export interface ListedVersion {
  readonly id: string;
  /** `YYYY-MM-DD`, the day it stands for, in the group's zone. */
  readonly coversDay: string;
  readonly entryCount: number;
  /** Who made the last change before it, as the activity names them. */
  readonly lastChangedBy: {
    readonly name: string;
    readonly isReader: boolean;
  } | null;
}

export type VersionRow =
  | ({ readonly kind: "version" } & ListedVersion)
  /** Days with no change, both ends included. */
  | { readonly kind: "quiet"; readonly from: string; readonly to: string };

export interface ArrangedVersions {
  readonly recent: readonly VersionRow[];
  readonly monthly: readonly VersionRow[];
}

/**
 * `versions` in any order; `today` in the group's zone.
 *
 * Recent rows are the versions that stand for one of the last 30 days, newest
 * first, with a quiet row wherever days between them had none: above the
 * newest, back to yesterday (tonight's is not taken yet), and below the
 * oldest, down to the start of the 30 days, when an older version stands for
 * those days. Everything older is a monthly row, newest first.
 */
export function arrangeVersions(
  versions: readonly ListedVersion[],
  today: string,
  options: { keeping: boolean },
): ArrangedVersions {
  const ordered = [...versions].sort((a, b) =>
    a.coversDay === b.coversDay ? 0 : a.coversDay < b.coversDay ? 1 : -1,
  );
  const windowStart = addDays(today, -(DAILY_VERSIONS - 1));
  const recentVersions = ordered.filter((v) => v.coversDay >= windowStart);
  const older = ordered.filter((v) => v.coversDay < windowStart);

  const recent: VersionRow[] = [];
  // The latest day a version could stand for: tonight's is still to come.
  let cursor = addDays(today, -1);
  let first = true;
  for (const version of recentVersions) {
    if (version.coversDay < cursor && (!first || options.keeping)) {
      recent.push({
        kind: "quiet",
        from: addDays(version.coversDay, 1),
        to: cursor,
      });
    }
    first = false;
    recent.push({ kind: "version", ...version });
    // Two versions of one day (a take run twice) show as two rows of it.
    if (version.coversDay <= cursor) cursor = addDays(version.coversDay, -1);
  }
  if (
    older.length > 0 &&
    cursor >= windowStart &&
    (!first || options.keeping)
  ) {
    recent.push({ kind: "quiet", from: windowStart, to: cursor });
  }

  return {
    recent,
    monthly: older.map((version) => ({ kind: "version", ...version })),
  };
}
