"use client";

import { useId, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Archive, ChevronDown, Search } from "lucide-react";
import { Collapse } from "@/components/ui/collapse";
import { Input } from "@/components/ui/input";
import { useKeyboardReveal } from "@/components/ui/use-keyboard-reveal";
import { IntentLink } from "@/components/ui/intent-link";
import { GroupIconTile } from "@/components/groups/group-icon";
import type { GroupIcon, GroupIconColor } from "@/modules/groups/icons";
import { RelativeTime } from "./relative-time";
import { PUSH } from "@/components/motion/transitions";
import { cn } from "@/lib/utils";

/**
 * The quiet end of the list: groups nobody has recorded anything in yet, then
 * groups nobody owes anything in, then the archived ones behind a row that
 * opens them.
 *
 * The first two are both "nothing outstanding", and they used to be one
 * section: a group made a minute ago sat under "Settled up" with the word
 * "Settled" beside it, as though a trip that had not started had been paid
 * off. Settled is a result, and an empty group has not had one yet.
 *
 * These are rows in the same list as every other section, dimmed one step, so
 * the screen is one list from top to bottom rather than a list that trails off
 * into text. The dimming is the muted tile and the absent amount — never a
 * lighter name, which would read as disabled.
 *
 * The only client state on this screen lives here — whether the search field
 * has been revealed, what has been typed into it, and whether the archived
 * rows are open. Everything else is server-rendered, so this island stays
 * small.
 *
 * From `lg` the archived groups' row is drawn as the desktop board's pill,
 * and opens the same rows under it. The board folds the settled groups behind
 * a "Settled up · 2" pill beside it; that is not drawn, for the reason given
 * above — they are "rows in the same list as every other section", which a
 * pill would turn back into the tail #48 took away — so the settled groups
 * stay rows in the one list, at every width, under their own heading.
 */

export interface SettledGroupView {
  readonly id: string;
  readonly name: string;
  readonly icon: GroupIcon | null;
  readonly iconColor: GroupIconColor | null;
  readonly participantCount: number;
  readonly lastActivityAt: string;
  /** Fetched before it is touched: see `IntentLink`. */
  readonly likely?: boolean;
}

export function SettledGroups({
  unstarted = [],
  settled,
  archived,
  now,
}: {
  /** Groups with no expense, income or repayment in them yet. */
  unstarted?: readonly SettledGroupView[];
  settled: readonly SettledGroupView[];
  archived: readonly SettledGroupView[];
  now: string;
}) {
  const t = useTranslations("dashboard");
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [archivedOpen, setArchivedOpen] = useState(false);
  const archivedId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  // The search field is the last thing on the screen, so a phone keyboard
  // opens straight over it and over the rows it is there to narrow down.
  const keyboardRoom = useKeyboardReveal(inputRef, searchOpen);

  const needle = query.trim().toLowerCase();
  const shown = useMemo(
    () =>
      needle === ""
        ? settled
        : settled.filter((group) => group.name.toLowerCase().includes(needle)),
    [needle, settled],
  );

  const metaOf = (group: SettledGroupView) => (
    <>
      {t("peopleCount", { count: group.participantCount })}
      {" · "}
      <RelativeTime value={group.lastActivityAt} now={now} />
    </>
  );

  return (
    <>
      {/* Above the settled ones, and not searched with them: there are only
          ever a few, and the next thing any of them needs is somebody opening
          it to add the first expense. Its own colours, too — the muted tile
          says "finished", and nothing here has started. */}
      {unstarted.length > 0 && (
        <section>
          <h2 className="pb-2.5 text-2xs font-semibold tracking-[0.08em] text-muted-foreground uppercase">
            {t("sectionNoExpenses")}
          </h2>
          <ul>
            {unstarted.map((group) => (
              <QuietRow
                key={group.id}
                group={group}
                word={t("noExpensesWord")}
                meta={metaOf(group)}
                muted={false}
              />
            ))}
          </ul>
        </section>
      )}

      {settled.length > 0 && (
        <section>
          <div className="flex items-center justify-between gap-3 pb-2.5">
            <h2 className="text-2xs font-semibold tracking-[0.08em] text-muted-foreground uppercase">
              {t("sectionSettled", { count: settled.length })}
            </h2>
            {!searchOpen && (
              // The fill is what makes this an affordance: a bare icon out
              // here read as decoration and was missed.
              <button
                type="button"
                onClick={() => {
                  setSearchOpen(true);
                  requestAnimationFrame(() => inputRef.current?.focus());
                }}
                aria-label={t("searchLabel")}
                className="tap-target -my-[7px] inline-flex size-[30px] shrink-0 items-center justify-center rounded-[9px] bg-wash-2 text-muted-foreground transition-colors hover:bg-wash-4 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <Search aria-hidden="true" className="size-[15px]" />
              </button>
            )}
          </div>

          {searchOpen && (
            <div className="pb-2.5">
              <Input
                ref={inputRef}
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                aria-label={t("searchLabel")}
                placeholder={t("searchPlaceholder", { count: settled.length })}
                onBlur={() => {
                  if (query.trim() === "") setSearchOpen(false);
                }}
                className="h-[34px] rounded-xl text-base md:text-xs"
              />
            </div>
          )}

          <ul>
            {shown.length === 0 ? (
              <li className="border-t py-3.5 text-sm text-muted-foreground">
                {t("noMatch", { query: query.trim() })}
              </li>
            ) : (
              shown.map((group) => (
                <QuietRow
                  key={group.id}
                  group={group}
                  word={t("settledWord")}
                  meta={metaOf(group)}
                />
              ))
            )}
          </ul>
        </section>
      )}

      {archived.length > 0 && (
        // Below `lg` the row closes the settled list it follows, so it is
        // pulled up against it. From `lg` it is a pill of its own under the
        // list, as the desktop board draws "Archived · 1", and keeps the
        // column's spacing.
        <section
          className={settled.length > 0 ? "-mt-[26px] lg:mt-0" : undefined}
        >
          <button
            type="button"
            onClick={() => setArchivedOpen((open) => !open)}
            aria-expanded={archivedOpen}
            aria-controls={archivedId}
            className="tap-target flex w-full items-center gap-2.5 border-t py-3.5 text-left text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none lg:inline-flex lg:h-9 lg:w-auto lg:gap-2 lg:rounded-[10px] lg:border lg:bg-card lg:px-2.5 lg:py-0 lg:font-medium"
          >
            <Archive aria-hidden="true" className="size-[15px] shrink-0" />
            <span className="flex-1">
              {t("archivedGroups", { count: archived.length })}
            </span>
            <ChevronDown
              aria-hidden="true"
              className={cn(
                "size-[15px] shrink-0 transition-transform duration-150 motion-reduce:transition-none",
                archivedOpen && "rotate-180",
              )}
            />
          </button>

          <Collapse id={archivedId} open={archivedOpen}>
            <ul>
              {archived.map((group) => (
                <QuietRow
                  key={group.id}
                  group={group}
                  word={t("archivedWord")}
                />
              ))}
            </ul>
          </Collapse>
        </section>
      )}

      {/* What the page scrolls against to get the field out from under the
          keyboard: below the last row, there is otherwise nothing left to
          scroll through. Gone the moment the keyboard is. */}
      {keyboardRoom > 0 && (
        <div
          data-slot="keyboard-room"
          aria-hidden="true"
          style={{ height: keyboardRoom }}
        />
      )}
    </>
  );
}

/**
 * A group with nothing outstanding: the active row's anatomy, one step down.
 *
 * The right column carries a word rather than an amount. It is a plain
 * quantity and not a balance — there is no direction to point at — so it takes
 * neither an arrow nor a tint, and the design system's word-icon-colour rule
 * does not apply.
 */
function QuietRow({
  group,
  word,
  meta,
  muted = true,
}: {
  group: SettledGroupView;
  word: string;
  meta?: React.ReactNode;
  /** False for a group that has not started: it has nothing to be quiet about. */
  muted?: boolean;
}) {
  return (
    <li className="border-t">
      <IntentLink
        href={`/groups/${group.id}`}
        likely={group.likely}
        transitionTypes={PUSH}
        className="flex items-center gap-3 py-3.5 transition-colors hover:bg-wash-1 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:translate-y-px motion-reduce:transition-none motion-reduce:active:translate-y-0"
      >
        <GroupIconTile
          icon={group.icon}
          color={group.iconColor}
          name={group.name}
          muted={muted}
          // The unmuted fallback is the active rows' own, in `group-sections`.
          className={
            muted
              ? "size-10 rounded-xl bg-wash-2 text-neutral-balance-ink"
              : "size-10 rounded-xl bg-accent text-accent-foreground"
          }
          iconClassName="size-[19px]"
        />
        <span className="flex min-w-0 flex-1 flex-col gap-1.5">
          <span className="truncate text-base font-medium tracking-[-0.01em]">
            {group.name}
          </span>
          {meta && (
            <span className="text-xs text-muted-foreground">{meta}</span>
          )}
        </span>
        <span className="shrink-0 text-xs text-neutral-balance-ink">
          {word}
        </span>
      </IntentLink>
    </li>
  );
}
