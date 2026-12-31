import Link from "next/link";
import type { ReactNode } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import { Bot, ChevronDown } from "lucide-react";
import { getDateFormatter, getNumberLocale } from "@/i18n/preferences";
import {
  restorableKind,
  type ActivityEntry,
  type RestorableKind,
} from "@/modules/activity/service";
import type { ReplacedEntry } from "@/modules/activity/fold";
import { cn } from "@/lib/utils";
import { ActivityFace } from "./activity-face";
import {
  actorOf,
  amountOf,
  didByBalancia,
  didByReader,
  editedFields,
  isIncome,
  listFields,
  NOBODY,
  speak,
  textOf,
  wordActivity,
  type ActivityPeople,
  type ActivityTranslate,
  type ActivityWords,
} from "./describe";
import { FoldedRun } from "./folded-run";
import { glyphOf } from "./glyph";
import { RestoreDeleted } from "./restore-deleted";
import { foldRuns, runGlyph, sharedField, wordRun } from "./runs";
import { UndoMerge } from "./undo-merge";

/**
 * Activity history rendering.
 *
 * Events are stored as an action plus safe metadata, so the wording lives in
 * the message catalogue rather than in the database — a phrasing change, or a
 * new language, does not require rewriting history.
 *
 * Rendered on the server, which is where the reader's date notation can be
 * read from their cookies without shipping a list renderer to the browser.
 *
 * Times are told on the group's clock. The app's own zone is the server's —
 * UTC unless an operator set one — and on it a group in Paris read 14:05
 * against an expense its members had added at 16:05.
 *
 * Rows sit under the day they happened on, told on the same clock, and carry
 * only the time of day: a date repeated on every row of one day is noise. A
 * row about an expense or a repayment that still exists is a link to it; a
 * deleted entry keeps its Restore and no link, since its page is gone, and an
 * event about the group or its people has nothing to open. Which entries still
 * exist is the page's question too; see `findOpenableEntries`.
 *
 * A deletion whose entry is still deleted carries a Restore, and so does the
 * removal of somebody who is still removed. Which rows those are is the page's
 * question, answered in one query before this renders; see
 * `findRestorableDeletions`. A change of type that still stands carries a
 * Change back in the same place, by `findReversibleConversions`.
 *
 * ## What a line shows
 *
 * The face of whoever did it, with the icon of what they did on its corner;
 * their name and the act, and nothing else, as the sentence; under it what it
 * was about and what that came to. A third line is there only when there is
 * something to say on it: what it was before, that an assistant did it, the
 * way back.
 *
 * Several small edits in a row by one person are one line that opens; which
 * ones is `runs.ts`'s question.
 *
 * From `lg` a day is one card and the same pieces stand on one row of it, the
 * amounts and the times each in a column at the end.
 *
 * A screen reader is given the line as one sentence (`speak`), and the pieces
 * are hidden from it. The sentence is the name of the link, or of the button
 * that opens a run, which is stretched over the row; Restore and Undo stand
 * above it.
 */

const ROW =
  "relative flex gap-3.5 py-2.5 text-sm lg:min-h-12 lg:gap-3 lg:px-4 lg:py-2 lg:transition-colors lg:has-[>a,>button]:hover:bg-wash-1 lg:motion-reduce:transition-none";

/**
 * A link or a button laid over the whole of its row, and above the face and
 * the chevron, which make layers of their own and would take the click. On a
 * phone it reaches past the text, so its focus ring does not touch it.
 */
const OVER_ROW =
  "absolute inset-y-0 -inset-x-2 z-[1] rounded-md lg:inset-x-0 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none lg:rounded-none lg:focus-visible:ring-inset";

export async function ActivityFeed({
  entries,
  groupId,
  restorable,
  reversible = new Set(),
  openable = new Set(),
  timeZone,
  people = NOBODY,
  now = new Date(),
  mergeUndo = new Map(),
  emptyText,
}: {
  entries: readonly ActivityEntry[];
  groupId: string;
  /** The ids of the rows whose entry can still be put back. */
  restorable: ReadonlySet<string>;
  /** The ids of the rows whose change of type can still be taken back. */
  reversible?: ReadonlySet<string>;
  /** The ids of the expenses and repayments that still exist. */
  openable?: ReadonlySet<string>;
  /** The group's IANA zone, which every time in the feed is told in. */
  timeZone: string;
  /** The reader, and the names the events point at; see `namesInActivity`. */
  people?: ActivityPeople;
  /** Which day is "Today"; the clock, unless a test holds it still. */
  now?: Date;
  /**
   * The merge lines this reader may still undo, by activity row: only the
   * two who agreed to it, for thirty days (board F, F5 and F6).
   */
  mergeUndo?: ReadonlyMap<string, { mergeId: string; until: string }>;
  /** What to say with no entries, where that is not "nothing ever happened". */
  emptyText?: string;
}) {
  const t = await getTranslations("activity");
  const tMerge = await getTranslations("mergePlaces");
  const tCommon = await getTranslations("common");
  const dates = await getDateFormatter();
  const numberLocale = await getNumberLocale();
  // The action id is runtime data, so its key cannot be checked at compile
  // time; `t.has` inside the helper is what makes reading it back safe.
  const translate = t as unknown as ActivityTranslate;
  const reader = {
    ...people,
    locale: numberLocale,
    language: await getLocale(),
    day: (plain: string) => dates.plain(plain),
  };

  if (entries.length === 0) {
    return (
      <p className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
        {emptyText ?? t("empty")}
      </p>
    );
  }

  const today = dayKey(now, timeZone);
  const yesterday = dayKey(new Date(now.getTime() - 86_400_000), timeZone);

  // Newest first, as they arrive; a day's rows are always adjacent.
  const days: { key: string; at: Date; rows: ActivityEntry[] }[] = [];
  for (const entry of entries) {
    const key = dayKey(entry.createdAt, timeZone);
    const last = days[days.length - 1];
    if (last && last.key === key) last.rows.push(entry);
    else days.push({ key, at: entry.createdAt, rows: [entry] });
  }

  return (
    <div className="flex flex-col gap-5 lg:gap-6">
      {days.map((day) => (
        <section key={day.key} className="flex flex-col gap-1 lg:gap-2">
          <h2 className="text-xs font-medium text-muted-foreground lg:text-sm lg:text-foreground">
            {day.key === today
              ? t("today")
              : day.key === yesterday
                ? t("yesterday")
                : dates.at(day.at, { style: "long", timeZone })}
          </h2>
          <ol className="lg:divide-y lg:divide-border lg:overflow-hidden lg:rounded-xl lg:bg-card lg:ring-1 lg:ring-border">
            {foldRuns(day.rows).map((run) => {
              const [entry] = run;
              // Every line names who did it. A run by one person once named
              // them on its first line only, which left the lines under it
              // with a verb and no subject.
              const actor = actorOf(entry, translate, people.names, people.you);
              const clock = dates.clock(entry.createdAt, timeZone);
              const seat = entry.actorParticipantId;
              const person = didByBalancia(entry, people.names)
                ? null
                : {
                    name:
                      (seat && people.names.get(seat)) ||
                      entry.actorLabel ||
                      actor,
                    hueKey: seat ?? undefined,
                    you: didByReader(entry, people.you),
                  };
              const said = (words: ActivityWords, ...rest: string[]) =>
                [`${actor} ${speak(words, translate)}`, ...rest].join(", ");

              if (run.length > 1) {
                const words = wordRun(run, translate, reader);
                const mixed = sharedField(run) === null;
                return (
                  <FoldedRun
                    // The oldest edit: a new one joins at the other end, and
                    // must not close a run that is open.
                    key={(run.at(-1) ?? entry).id}
                    spoken={said(words, clock)}
                    rowClassName={ROW}
                    buttonClassName={OVER_ROW}
                    summary={
                      <>
                        <ActivityFace person={person} glyph={runGlyph(run)} />
                        <LineBody
                          actor={actor}
                          words={words}
                          assistant={t("filter.assistant")}
                          time={{ at: entry.createdAt, clock }}
                          opens
                        />
                      </>
                    }
                  >
                    <ul className="pb-2">
                      {run.map((edit) => {
                        const title =
                          textOf(edit.metadata?.description) ?? t("untitled");
                        const fields = mixed
                          ? listFields(
                              editedFields(edit),
                              isIncome(edit),
                              translate,
                              reader.language,
                            )
                          : null;
                        // A rename keeps what it was called, folded or not.
                        const { note } = wordActivity(edit, translate, reader);
                        const at = dates.clock(edit.createdAt, timeZone);
                        return (
                          <li
                            key={edit.id}
                            className="relative flex min-h-11 items-baseline gap-2.5 py-2.5 pl-[54px] text-xs lg:min-h-0 lg:py-2 lg:pr-4 lg:pl-15"
                          >
                            <Over
                              href={openHref(edit, groupId, openable)}
                              spoken={[title, fields, note, at]
                                .filter(Boolean)
                                .join(", ")}
                            />
                            <span aria-hidden="true" className="min-w-0 flex-1">
                              <span className="block truncate">{title}</span>
                              {(fields ?? note) && (
                                <span className="block text-muted-foreground">
                                  {[fields, note].filter(Boolean).join(" · ")}
                                </span>
                              )}
                            </span>
                            <time
                              aria-hidden="true"
                              dateTime={edit.createdAt.toISOString()}
                              className="shrink-0 text-muted-foreground tabular-nums"
                            >
                              {at}
                            </time>
                          </li>
                        );
                      })}
                    </ul>
                  </FoldedRun>
                );
              }

              const words = wordActivity(entry, translate, reader);
              const kind = restorableKind(entry);
              const before = entry.replaces;
              const undo = mergeUndo.get(entry.id);
              const until = undo
                ? tMerge("undoUntil", {
                    date: dates.at(undo.until, { style: "long", timeZone }),
                  })
                : null;

              return (
                <li key={entry.id} className={ROW}>
                  <Over
                    href={openHref(entry, groupId, openable)}
                    spoken={said(words, ...(until ? [until] : []), clock)}
                  />
                  <ActivityFace person={person} glyph={glyphOf(entry)} />
                  <LineBody
                    actor={actor}
                    words={words}
                    assistant={t("filter.assistant")}
                    time={{ at: entry.createdAt, clock }}
                    until={until}
                  >
                    {kind && entry.entityId && (
                      <RestoreDeleted
                        groupId={groupId}
                        kind={kind}
                        entityId={entry.entityId}
                        label={restoreLabel(
                          entry,
                          kind,
                          translate,
                          numberLocale,
                        )}
                        deleted={restorable.has(entry.id)}
                      />
                    )}
                    {before?.entityId && (
                      <RestoreDeleted
                        groupId={groupId}
                        kind={
                          before.entityType === "settlement"
                            ? "replaced_settlement"
                            : "replaced_expense"
                        }
                        entityId={before.entityId}
                        label={changeBackLabel(before, translate, numberLocale)}
                        deleted={reversible.has(entry.id)}
                      />
                    )}
                    {undo && (
                      <UndoMerge
                        mergeId={undo.mergeId}
                        words={{
                          undo: tCommon("undo"),
                          undone: tMerge("undone"),
                          failed: tMerge("failed"),
                        }}
                      />
                    )}
                  </LineBody>
                </li>
              );
            })}
          </ol>
        </section>
      ))}
    </div>
  );
}

/** The line in words, as the link over its row when it leads somewhere. */
function Over({ href, spoken }: { href: string | null; spoken: string }) {
  const words = <span className="sr-only">{spoken}</span>;
  return href ? (
    <Link href={href} className={OVER_ROW}>
      {words}
    </Link>
  ) : (
    words
  );
}

/**
 * The words of a line, beside the face.
 *
 * On a phone they are paired: the sentence with the time, the title with the
 * amount. Each pair is a row of its own, so that a long amount never narrows
 * the sentence above it. From `lg` the pairs dissolve (`contents`) and the
 * pieces take their places on one row, by `order`.
 */
function LineBody({
  actor,
  words,
  assistant,
  time,
  until = null,
  opens = false,
  children,
}: {
  actor: string;
  words: ActivityWords;
  /** What the assistant's mark says. */
  assistant: string;
  time: { at: Date; clock: string };
  /** Until when a merge can be undone. */
  until?: string | null;
  /** The line opens to the edits it stands for. */
  opens?: boolean;
  /** Restore and Undo. */
  children?: ReactNode;
}) {
  const { detail, amount, note, struck } = words;
  const quiet = "text-xs text-muted-foreground";
  // The long name of a deleted entry, with Restore beside it: it keeps enough
  // to be known by, and the sentence wraps instead.
  const longLost = struck && (detail?.length ?? 0) > 20;
  return (
    <div className="flex min-w-0 flex-1 flex-col justify-center lg:flex-row lg:items-center lg:justify-start lg:gap-2.5">
      <span aria-hidden="true" className={PAIR}>
        <span
          className={cn(
            "min-w-0 flex-1 text-pretty lg:max-w-3/5 lg:flex-none",
            longLost && "lg:shrink",
          )}
        >
          <span className="font-semibold">{actor}</span> {words.sentence}
        </span>
        <span
          className={cn(
            quiet,
            "flex shrink-0 items-center gap-1.5 lg:order-7 lg:justify-end",
          )}
        >
          {/* Before the time, so that every row's time ends in one column. */}
          {opens && (
            <ChevronDown className="size-4 transition-transform duration-150 group-data-open/run:rotate-180 motion-reduce:transition-none" />
          )}
          <time
            dateTime={time.at.toISOString()}
            // Wide enough for "11:45 PM", so the times line up.
            className="tabular-nums lg:w-16 lg:text-right"
          >
            {time.clock}
          </time>
        </span>
      </span>
      {(detail || amount) && (
        <span aria-hidden="true" className={cn(PAIR, "flex-wrap")}>
          <span
            className={cn(
              // With large text the amount goes under it rather than leave it
              // no room. From `lg` it gives way before the sentence does.
              "min-w-24 flex-1 text-muted-foreground lg:order-1 lg:min-w-0 lg:flex-initial lg:shrink-[999]",
              // A deleted entry has no page to read the rest of its name on.
              struck ? "line-clamp-3 line-through" : "truncate",
              longLost && "lg:min-w-40",
            )}
          >
            {detail}
          </span>
          {amount && (
            <span className="ml-auto shrink-0 font-medium tabular-nums lg:order-6 lg:ml-0">
              {amount}
            </span>
          )}
        </span>
      )}
      {note && (
        <span
          aria-hidden="true"
          className={cn(
            quiet,
            "tabular-nums",
            // Under the figure it is about, and before it from `lg`.
            amount ? "text-right lg:order-5 lg:shrink-0" : "lg:order-2",
          )}
        >
          {note}
        </span>
      )}
      {words.assistant && (
        <span
          aria-hidden="true"
          className={cn(
            quiet,
            "flex items-center gap-1.5 lg:order-2 lg:shrink-0",
          )}
        >
          <Bot className="size-3.5" />
          {assistant}
        </span>
      )}
      {until && (
        <span aria-hidden="true" className={cn(quiet, "lg:order-2")}>
          {until}
        </span>
      )}
      <div className="relative z-10 mt-1.5 flex self-start empty:hidden lg:order-3 lg:mt-0 lg:shrink-0 lg:self-center">
        {children}
      </div>
      <span className="hidden flex-1 lg:order-4 lg:block" />
    </div>
  );
}

/** Two pieces of a line side by side on a phone; no box of its own from `lg`. */
const PAIR = "flex items-baseline gap-x-2.5 lg:contents";

/** The calendar day an instant falls on in `timeZone`, as `2026-11-24`. */
function dayKey(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone,
  }).format(instant);
}

/**
 * Where a row leads, or null when there is nowhere to go.
 *
 * Only an entry that still exists, and not on the row that records its
 * deletion: that row has the Restore, and the entry it names — if it was put
 * back since — is opened from the later row that says so.
 */
function openHref(
  entry: ActivityEntry,
  groupId: string,
  openable: ReadonlySet<string>,
): string | null {
  if (!entry.entityId || !openable.has(entry.entityId)) return null;
  if (entry.action.endsWith(".deleted")) return null;
  if (entry.entityType === "expense") {
    return `/groups/${groupId}/expenses/${entry.entityId}`;
  }
  if (entry.entityType === "settlement") {
    return `/groups/${groupId}/settlements/${entry.entityId}`;
  }
  return null;
}

/** `restoreLabel`, for the entry a change of type can go back to. */
function changeBackLabel(
  before: ReplacedEntry,
  t: ActivityTranslate,
  locale: string,
): string {
  if (before.entityType === "settlement") {
    const amount = amountOf(before.metadata ?? {}, locale);
    return amount
      ? t("restore.toSettlement", { amount })
      : t("restore.changeBack");
  }
  const description = textOf(before.metadata?.description);
  return description
    ? t("restore.toExpense", { description })
    : t("restore.changeBack");
}

/**
 * What the Restore button is called for somebody who cannot see its row.
 *
 * "Restore" alone, read out of a list of the page's buttons, is several
 * buttons with one name. So the name carries the entry's own words — its
 * description, or for a repayment, which has none, its amount, or for a
 * person, their name as it was when they were removed — and starts with the
 * word printed on the button, so that a voice command naming what it sees
 * still reaches it.
 */
function restoreLabel(
  entry: ActivityEntry,
  kind: RestorableKind,
  t: ActivityTranslate,
  locale: string,
): string {
  const metadata = entry.metadata ?? {};
  if (kind === "participant") {
    const name = metadata.displayName;
    return typeof name === "string" && name.length > 0
      ? t("restore.participant", { name })
      : t("restore.unnamedParticipant");
  }
  if (kind === "settlement") {
    const amount = amountOf(metadata, locale);
    return amount ? t("restore.settlement", { amount }) : t("restore.unnamed");
  }
  const description = metadata.description;
  if (typeof description !== "string" || description.length === 0) {
    return t("restore.unnamed");
  }
  return t(kind === "expense" ? "restore.expense" : "restore.recurring", {
    description,
  });
}
