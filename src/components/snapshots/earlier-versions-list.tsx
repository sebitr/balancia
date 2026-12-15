import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { PUSH } from "@/components/motion/transitions";
import type { EarlierVersions } from "@/modules/snapshots/service";
import type { VersionRow } from "@/modules/snapshots/versions";

/**
 * Frame S1's list. Rendered on the server with its words already resolved,
 * so it carries no catalogue to the browser and a test can hand it any.
 *
 * A day is a row that opens it; a stretch with no change is one quiet row
 * that opens nothing — there is nothing in it the row above does not show.
 * The two sections are headed as the brief names them, "Last 30 days" and
 * "Each month", and a section with no rows is not drawn at all.
 *
 * A day opens at `basePath`/its id: under the group for a live group (S1),
 * under Settings → Data for a group the reader deleted (T1), whose versions
 * are listed the same way, read-only, by the same rows.
 */
export interface EarlierVersionsWords {
  readonly intro: string;
  readonly recent: string;
  readonly monthly: string;
  readonly empty: string;
  readonly emptyBody: string | null;
  readonly off: string | null;
  readonly notBackup: string;
  entries(count: number): string;
  lastChangedBy(name: string, isReader: boolean): string;
  quiet(from: string, to: string, short: (day: string) => string): string;
}

export function EarlierVersionsList({
  basePath,
  versions,
  dates,
  words,
}: {
  /** Where a day opens, without its id: `/groups/<id>/versions`. */
  basePath: string;
  versions: Pick<EarlierVersions, "recent" | "monthly" | "count">;
  dates: { day(value: string): string; short(value: string): string };
  words: EarlierVersionsWords;
}) {
  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm text-pretty text-muted-foreground">{words.intro}</p>

      {versions.count === 0 ? (
        <div
          data-slot="earlier-versions-empty"
          className="rounded-xl border border-dashed px-4 py-5 text-center"
        >
          <p className="text-sm font-medium text-pretty">{words.empty}</p>
          {words.emptyBody && (
            <p className="mt-1 text-xs text-pretty text-muted-foreground">
              {words.emptyBody}
            </p>
          )}
        </div>
      ) : (
        <>
          <Section
            title={words.recent}
            rows={versions.recent}
            basePath={basePath}
            dates={dates}
            words={words}
          />
          <Section
            title={words.monthly}
            rows={versions.monthly}
            basePath={basePath}
            dates={dates}
            words={words}
          />
        </>
      )}

      <div className="space-y-1.5">
        {words.off && (
          <p className="text-xs text-pretty text-muted-foreground">
            {words.off}
          </p>
        )}
        <p className="text-xs text-pretty text-muted-foreground">
          {words.notBackup}
        </p>
      </div>
    </div>
  );
}

function Section({
  title,
  rows,
  basePath,
  dates,
  words,
}: {
  title: string;
  rows: readonly VersionRow[];
  basePath: string;
  dates: { day(value: string): string; short(value: string): string };
  words: EarlierVersionsWords;
}) {
  if (rows.length === 0) return null;
  return (
    <section className="space-y-2">
      <h2 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        {title}
      </h2>
      <ul className="divide-y divide-border overflow-hidden rounded-xl border bg-card">
        {rows.map((row) =>
          row.kind === "quiet" ? (
            <li
              key={`quiet-${row.from}`}
              data-slot="quiet-row"
              className="px-3.5 py-2.5 text-xs text-muted-foreground"
            >
              {words.quiet(row.from, row.to, dates.short)}
            </li>
          ) : (
            <li key={row.id}>
              <Link
                href={`${basePath}/${row.id}`}
                transitionTypes={PUSH}
                className="flex items-center gap-3 px-3.5 py-3 transition-colors duration-150 hover:bg-muted/60"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">
                    {dates.day(row.coversDay)}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {words.entries(row.entryCount)}
                    {row.lastChangedBy &&
                      ` · ${words.lastChangedBy(row.lastChangedBy.name, row.lastChangedBy.isReader)}`}
                  </span>
                </span>
                <ChevronRight
                  aria-hidden="true"
                  className="size-[15px] shrink-0 text-muted-foreground"
                />
              </Link>
            </li>
          ),
        )}
      </ul>
    </section>
  );
}
