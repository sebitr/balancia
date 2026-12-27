"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { MoreHorizontal } from "lucide-react";
import { MemberAvatar } from "@/components/entries/pills";
import { PUSH } from "@/components/motion/transitions";
import { RemindButton } from "@/components/reminders/remind-button";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { hasJoined } from "./access";
import { AccessAction } from "./access-action";
import { AccessLine } from "./access-line";
import {
  ContributionBar,
  ContributionLegend,
  useCoveredText,
  usePaidText,
  useShareText,
} from "./contribution-bar";
import {
  AVATAR,
  hasPanel,
  PersonPanel,
  type PanelProps,
  type PersonEntry,
} from "./person-row";
import { PositionCell } from "./position-cell";

/**
 * One of the People screen's two lists as a table, from `lg` up: the phone's
 * rows, drawn at width.
 *
 * Not a second list. The people are the ones the phone's card is handed, in
 * the same order, and everything a row can do is the phone's own: the menu at
 * the end of a row opens the very panel the phone opens under it, so the two
 * can never offer different things. What the width buys is the button beside
 * that menu, the one next step for this person: Remind for somebody who owes
 * the reader, or a way in for somebody who is not in the group yet.
 *
 * The row is one link, to the person's page, on their name with its `::after`
 * stretched over the row. The buttons at the end sit above that link, so
 * pressing them never opens the page as well.
 *
 * ## The columns
 *
 * Fixed widths, given once in the `<colgroup>`, so that the bars of the two
 * lists start and end on the same two lines and can be compared down the whole
 * screen. The name and the caption under it are what truncate; a figure never
 * does. The second list's header is there for a screen reader only, since the
 * first one's stands over the same columns. Under 56rem of table, a 1024px
 * window beside an expanded sidebar, what was paid and repaid gives way to the
 * phone's one sentence about the share.
 *
 * ## The open row
 *
 * A row whose menu is open is washed one step darker than a hovered one,
 * rather than in the accent: the row carries a balance, and the accent never
 * colours a surface money sits on (see `AGENTS.md`).
 */

const HEAD =
  "px-3 py-2 text-left align-middle text-xs font-medium text-muted-foreground";

export interface PeopleTableProps {
  /** What the list is called: the table's name and its first column's. */
  label: string;
  /** Whether the header is drawn, or left to a screen reader. */
  headed: boolean;
  entries: readonly PersonEntry[];
  /** What the bars are in; null when the group has spent nothing. */
  currency: string | null;
  /** The longest bar on the screen, across both lists. */
  scale: bigint;
  /** Whether either list has a column for actions, so the two line up. */
  actions: boolean;
  groupId: string;
  groupName: string;
  archived: boolean;
  /** The reader's name, which a reminder is signed with. */
  senderName: string;
  now?: string;
  /** The row whose menu is open, owned by the card for both renderers. */
  openId: string | null;
  onOpenChange: (id: string | null) => void;
  /** Opens a row's menu on the link that was just made for them. */
  onLink: (id: string, url: string) => void;
  panelFor: (entry: PersonEntry, remind: boolean) => PanelProps;
}

/** The row's own button is this person's way in, not a reminder. */
function needsAWayIn({ person, may }: PersonEntry, archived: boolean) {
  return !hasJoined(person) && may.access && !archived;
}

/** Whether a row ends in anything, for the card to decide on the column. */
export function hasActions(entry: PersonEntry): boolean {
  return hasPanel(entry.may) || entry.reminder !== null;
}

export function PeopleTable({
  label,
  headed,
  entries,
  currency,
  actions,
  ...row
}: PeopleTableProps) {
  const tt = useTranslations("membersPage.table");
  const tc = useTranslations("membersPage.contribution");

  return (
    <div className="@container">
      <table className="w-full table-fixed border-collapse text-sm">
        <caption className="sr-only">{label}</caption>
        <colgroup>
          <col className={cn(currency !== null && "w-[27%]")} />
          {currency !== null && <col />}
          <col className="w-34 @min-[56rem]:w-40" />
          {actions && <col className="w-56" />}
        </colgroup>
        <thead className={cn(headed ? "border-y bg-wash-1" : "sr-only")}>
          <tr>
            <th scope="col" className={cn(HEAD, "pl-5")}>
              {label}
            </th>
            {currency !== null && (
              <th scope="col" className={HEAD}>
                {/* The legend is the header where it fits on one line. */}
                <span className="@min-[64rem]:sr-only">{tc("title")}</span>
                {headed && (
                  <ContributionLegend className="hidden @min-[64rem]:flex" />
                )}
              </th>
            )}
            <th
              scope="col"
              className={cn(HEAD, "text-right", !actions && "pr-5")}
            >
              {tt("position")}
            </th>
            {actions && (
              <th scope="col" className={HEAD}>
                <span className="sr-only">{tt("actions")}</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => (
            <PersonTableRow
              key={entry.person.id}
              entry={entry}
              currency={currency}
              actions={actions}
              {...row}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PersonTableRow({
  entry,
  currency,
  scale,
  actions,
  groupId,
  groupName,
  archived,
  senderName,
  now,
  openId,
  onOpenChange,
  onLink,
  panelFor,
}: Omit<PeopleTableProps, "label" | "headed" | "entries"> & {
  entry: PersonEntry;
}) {
  const tt = useTranslations("membersPage.table");
  const tSettle = useTranslations("settleUp");
  const { person, isSelf, may, reminder } = entry;
  const isOpen = openId === person.id;
  const wayIn = needsAWayIn(entry, archived);
  // The button's place is taken, so the reminder moves into the menu.
  const remindInMenu = wayIn && reminder !== null;

  return (
    <tr
      className={cn(
        "relative border-b transition-colors last:border-b-0 hover:bg-wash-1 has-[a:focus-visible]:bg-wash-1 motion-reduce:transition-none",
        isOpen && "bg-wash-2 hover:bg-wash-2",
      )}
    >
      <td className="py-4 pr-3 pl-5 align-middle">
        <span className="flex min-w-0 items-center gap-3">
          {/* The name says it; the initial would be read out before it. */}
          <span aria-hidden="true" className="shrink-0">
            <MemberAvatar
              name={person.name}
              hueKey={person.id}
              // The reader's own face in the accent, as the "you" pill is
              // everywhere else; a dashed ring for anybody not in yet.
              selected={isSelf}
              guest={!hasJoined(person)}
              className={AVATAR}
            />
          </span>
          <span className="flex min-w-0 flex-col">
            <Link
              href={`/groups/${groupId}/members/${person.id}`}
              transitionTypes={PUSH}
              className="truncate text-base font-medium outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
            >
              {person.name}
            </Link>
            <AccessLine person={person} isSelf={isSelf} />
          </span>
        </span>
      </td>

      {currency !== null && (
        <td className="px-3 py-4 align-middle">
          <ContributionCell entry={entry} currency={currency} scale={scale} />
        </td>
      )}

      <td
        className={cn(
          "py-4 pl-3 text-right align-middle",
          actions ? "pr-3" : "pr-5",
        )}
      >
        <PositionCell person={person} isSelf={isSelf} />
      </td>

      {actions && (
        <td className="py-4 pr-4 pl-2 align-middle">
          {/* Above the row's link, which is stretched over everything else. */}
          <span className="relative z-10 flex items-center justify-end gap-1">
            {wayIn ? (
              <AccessAction
                groupId={groupId}
                person={person}
                onLink={(url) => onLink(person.id, url)}
              />
            ) : (
              reminder && (
                <RemindButton
                  groupId={groupId}
                  groupName={groupName}
                  senderName={senderName}
                  recipients={[reminder]}
                  showNames={false}
                  now={now}
                  ariaLabel={tSettle("remindPerson", { name: person.name })}
                  // Drawn at 32px and hit at 44, as a button in a row is.
                  className="min-w-0 shrink lg:h-8 lg:rounded-lg lg:px-2.5 lg:disabled:h-auto"
                />
              )
            )}
            {(hasPanel(may) || remindInMenu) && (
              <Popover
                open={isOpen}
                onOpenChange={(next) => onOpenChange(next ? person.id : null)}
              >
                <PopoverTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={tt("options", { name: person.name })}
                      data-person-menu={person.id}
                      className="text-muted-foreground aria-expanded:bg-wash-2 aria-expanded:text-foreground"
                    />
                  }
                >
                  <MoreHorizontal aria-hidden="true" />
                </PopoverTrigger>
                <PopoverContent
                  align="end"
                  aria-label={tt("options", { name: person.name })}
                  className="max-h-(--available-height) w-88 gap-0 overflow-y-auto rounded-xl p-2"
                >
                  <PersonPanel
                    {...panelFor(entry, remindInMenu)}
                    className="bg-transparent px-1.5 pt-2 pb-2"
                  />
                </PopoverContent>
              </Popover>
            )}
          </span>
        </td>
      )}
    </tr>
  );
}

/** The bar, and under it where it came from and what the share is. */
function ContributionCell({
  entry: { figures, contribution },
  currency,
  scale,
}: {
  entry: PersonEntry;
  currency: string;
  scale: bigint;
}) {
  const covered = useCoveredText(currency);
  const paid = usePaidText(currency);
  const share = useShareText(currency);
  return (
    <span className="flex flex-col gap-2">
      <ContributionBar
        contribution={contribution}
        scale={scale}
        label={covered(contribution)}
      />
      {/* In a narrow table the phone's one sentence, which is what the bar is
          already labelled with; the figures behind it once there is room. */}
      <span
        aria-hidden="true"
        className="text-xs text-muted-foreground tabular-nums @min-[56rem]:hidden"
      >
        {covered(contribution)}
      </span>
      <span className="hidden justify-between gap-4 text-xs text-muted-foreground tabular-nums @min-[56rem]:flex">
        <span>{paid(figures)}</span>
        <span className="whitespace-nowrap">{share(figures)}</span>
      </span>
    </span>
  );
}
