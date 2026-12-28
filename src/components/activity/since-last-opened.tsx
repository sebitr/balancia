import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { Bot } from "lucide-react";
import { PUSH } from "@/components/motion/transitions";
import { getDateFormatter, getNumberLocale } from "@/i18n/preferences";
import { cn } from "@/lib/utils";
import type { ActivityEntry } from "@/modules/activity/service";
import {
  actorOf,
  NOBODY,
  speak,
  wordActivity,
  type ActivityPeople,
  type ActivityTranslate,
} from "./describe";

/**
 * What other people changed while the reader was away. The reader's own
 * actions are not news to them, so the page leaves them out of what it reads
 * (`notBy` on `listGroupActivity`) rather than this block filtering them.
 *
 * The dot is the whole idea: coral for something that happened since their last
 * visit, hairline for something they have already seen. It is reinforcement
 * rather than the message — the times are there in words, and an unseen event
 * is simply a recent one — so nothing is lost when colour is.
 *
 * The boundary comes from `lastOpenedAt`, which the page stamps *after* it has
 * rendered. A reader who lands here twice in a row therefore sees the second
 * visit as empty of news rather than as a screen that never changes.
 *
 * Its "View all" opens the group's whole history, as the one beside
 * "Suggested repayments" opens every transfer. It goes when this block goes,
 * which is why the overview also ends on a row to the same screen that does
 * not depend on there being news — see `ActivityRow`. Both are a phone's: from
 * `lg` the group's Activity tab is above the screen.
 */

export async function SinceLastOpened({
  entries,
  lastOpenedAt,
  groupId,
  people = NOBODY,
}: {
  entries: readonly ActivityEntry[];
  /** Null on a first visit, when everything counts as new. */
  lastOpenedAt: string | null;
  groupId: string;
  /** Pinned by the server, so relative times survive hydration unchanged. */
  now: string;
  /** The reader, and the names the events point at; see `namesInActivity`. */
  people?: ActivityPeople;
}) {
  const boundary = lastOpenedAt ? new Date(lastOpenedAt) : null;
  const unseen = entries.filter(
    (entry) => boundary === null || entry.createdAt > boundary,
  );

  if (unseen.length === 0) return null;

  const t = await getTranslations("activity");
  const tGroup = await getTranslations("group");
  const translate = t as unknown as ActivityTranslate;
  const dates = await getDateFormatter();
  // A day inside a line ("…as it was on 7 Dec 2026") in the reader's own
  // notation, as the full history writes it, never `Intl`'s default for the
  // bare language, which puts the month first in English.
  const reader = {
    ...people,
    locale: await getNumberLocale(),
    language: await getLocale(),
    day: (plain: string) => dates.plain(plain),
  };

  return (
    <section
      aria-labelledby="since-last-opened"
      className="flex flex-col gap-2.5"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 id="since-last-opened" className="text-sm font-medium">
          {tGroup("sinceYourLastVisit")}
        </h2>
        {/* Described by the heading beside it, so that read out of a list of
            the page's links it is not one more "View all" among several. */}
        <Link
          href={`/groups/${groupId}/activity`}
          transitionTypes={PUSH}
          aria-describedby="since-last-opened"
          className="-my-2 rounded-lg px-2 py-2 text-xs font-medium text-primary-ink transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none lg:hidden"
        >
          {tGroup("viewAll")}
        </Link>
      </div>

      <ol className="flex flex-col gap-2.5 rounded-xl px-3.5 py-3 ring-1 ring-border">
        {unseen.map((entry) => {
          // Named on every line, as in the full history: a line that begins
          // with a verb reads as if its subject had been dropped.
          const actor = actorOf(entry, translate, people.names, people.you);
          const words = wordActivity(entry, translate, reader);

          return (
            <li
              key={entry.id}
              className="flex min-w-0 items-start gap-2.5 text-sm leading-snug"
            >
              <span
                aria-hidden="true"
                className="mt-[6px] size-[5px] shrink-0 rounded-full bg-primary"
              />
              {/* One sentence for a screen reader, as in the full history. */}
              <span className="sr-only">
                {`${actor} ${speak(words, translate)}`}
              </span>
              <span aria-hidden="true" className="min-w-0 flex-1">
                <span className="block text-pretty">
                  <span className="font-medium">{actor}</span> {words.sentence}
                </span>
                {(words.detail || words.amount) && (
                  <span className="flex items-baseline gap-2.5">
                    <span
                      className={cn(
                        "min-w-0 flex-1 truncate text-muted-foreground",
                        words.struck && "line-through",
                      )}
                    >
                      {words.detail}
                    </span>
                    {words.amount && (
                      <span className="shrink-0 font-medium tabular-nums">
                        {words.amount}
                      </span>
                    )}
                  </span>
                )}
                {(words.note || words.assistant) && (
                  <span className="flex flex-wrap items-center gap-x-2.5 text-xs text-muted-foreground">
                    {words.assistant && (
                      <span className="flex items-center gap-1.5">
                        <Bot className="size-3.5" />
                        {t("filter.assistant")}
                      </span>
                    )}
                    {words.note && (
                      <span className={cn(words.amount && "ml-auto")}>
                        {words.note}
                      </span>
                    )}
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
