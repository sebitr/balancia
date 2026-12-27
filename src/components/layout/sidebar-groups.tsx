"use client";

import { Fragment, useEffect, useId } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Check, ChevronRight } from "lucide-react";
import { GroupIconTile } from "@/components/groups/group-icon";
import { TONE, toneFor } from "@/components/money/balance-tone";
import { PUSH, SWITCH_FORWARD } from "@/components/motion/transitions";
import { IntentLink } from "@/components/ui/intent-link";
import { Skeleton } from "@/components/ui/skeleton";
import { useNumberLocale } from "@/i18n/format-context";
import { formatMoney, money } from "@/modules/currencies/money";
import type { NavigationGroup } from "@/modules/balances/navigation";
import { cn } from "@/lib/utils";
import {
  rememberGroups,
  useKnownGroups,
  useKnownGroupsOwner,
} from "./known-groups";
import { MenuGroupTile } from "./app-sidebar";
import { useSidebar } from "./sidebar-context";
import { TideLabel, TideNote, TidePicture, TideRow } from "./tide/tide";

/**
 * Every group and where the reader stands in it: the sidebar's list on a
 * desktop, and the rows of the phone's switcher panel.
 *
 * One row for both, so a group says the same thing in either place. Where the
 * reader stands is said in words, one line per currency, each in its own
 * tone's ink — "you are owed €248.00" over "you owe CHF 62.20". The row used
 * to join every figure under one verb, and the verb came from the group's
 * overall direction, so a group holding a credit in euros and a debt in francs
 * read "you owe €248.00 · CHF 62.20": a debt that was not one, and a credit
 * reported as owed.
 */

/**
 * Sections a switch can land on, so it keeps the screen you were looking at.
 *
 * `import` is deliberately absent: it is the one section that 404s outright
 * where the actor cannot import, so carrying it across would drop an owner
 * into a dead end in the group they are merely a member of. It falls back to
 * that group's overview instead.
 */
const GROUP_SECTIONS = [
  "expenses",
  "members",
  "settings",
  "balances",
  "activity",
  "recurring",
] as const;

/**
 * The same screen, in another group.
 *
 * Only the section survives the move: a path any deeper names a row — an
 * expense, a participant — that belongs to the group being left and has no
 * counterpart in the one being entered. Anything unrecognised lands on the
 * overview, which every group has.
 */
export function equivalentPath(
  pathname: string,
  fromGroupId: string | null,
  toGroupId: string,
): string {
  const destination = `/groups/${toGroupId}`;
  if (fromGroupId === null) return destination;
  const base = `/groups/${fromGroupId}`;
  if (!pathname.startsWith(base)) return destination;

  const [section] = pathname.slice(base.length).split("/").filter(Boolean);
  return section && (GROUP_SECTIONS as readonly string[]).includes(section)
    ? `${destination}/${section}`
    : destination;
}

export interface PositionLine {
  readonly key: string;
  readonly text: string;
  /** The tone's ink — text, never the fill, never `--primary`. */
  readonly ink: string;
}

/**
 * Where the reader stands in a group, as the lines a row prints — here, and in
 * the command palette's Groups, which say it in the same words.
 */
export function usePositionLines(group: NavigationGroup): PositionLine[] {
  const t = useTranslations("nav");
  const locale = useNumberLocale();

  if (group.amounts.length === 0) {
    return [
      {
        key: "settled",
        text: t("switcherSettled"),
        ink: TONE.neutral.ink,
      },
    ];
  }

  return group.amounts.map((amount) => {
    const signed = BigInt(amount.minorUnits);
    const tone = toneFor(signed);
    // Unsigned: the words carry the direction, and a minus sign beside "you
    // owe" would say it twice.
    const figure = formatMoney(
      money(signed < 0n ? -signed : signed, amount.currency),
      { locale },
    );
    return {
      key: amount.currency,
      text: t(tone === "positive" ? "switcherYouAreOwed" : "switcherYouOwe", {
        amount: figure,
      }),
      ink: TONE[tone].ink,
    };
  });
}

export function GroupRow({
  group,
  isCurrent,
  href,
  variant,
  transitionTypes,
}: {
  group: NavigationGroup;
  isCurrent: boolean;
  href: string;
  /**
   * `switcher` is a row of the phone's panel, ruled off from the next;
   * `sidebar` a place in the desktop menu, which folds to its tile.
   */
  variant: "switcher" | "sidebar";
  transitionTypes: string[];
}) {
  const t = useTranslations("nav");
  const lines = usePositionLines(group);

  /*
   * The row's lines are only told apart on screen by being stacked, so the
   * link's name says them with the pauses written in — "Lisbon, March, you
   * are owed €248.00, you owe CHF 62.20" — rather than leaving each reader
   * to run them together. Every visible word is in it, in order.
   */
  const spoken = [
    group.name,
    ...(variant === "switcher" && isCurrent
      ? [t("youAreHere")]
      : lines.map((line) => line.text)),
  ].join(", ");

  if (variant === "switcher") {
    return (
      <Link
        href={href}
        transitionTypes={transitionTypes}
        aria-current={isCurrent ? "true" : undefined}
        aria-label={spoken}
        className={cn(
          "flex items-center gap-2.5 border-t px-3.5 py-2.5 transition-colors hover:bg-wash-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none",
          isCurrent && "bg-wash-2",
        )}
      >
        <GroupIconTile
          icon={group.icon}
          color={group.iconColor}
          name={group.name}
          muted={isCurrent}
          className={cn(
            "size-7 rounded-[9px] text-2xs font-semibold",
            isCurrent
              ? "bg-primary text-primary-foreground"
              : "bg-accent text-accent-foreground",
          )}
          iconClassName="size-[15px]"
        />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-medium">{group.name}</span>{" "}
          {/* The panel is for leaving: the group already open is marked
              rather than priced, since its own screen is right behind. */}
          {isCurrent ? (
            <span className="truncate text-xs text-muted-foreground">
              {t("youAreHere")}
            </span>
          ) : (
            lines.map((line) => (
              <Fragment key={line.key}>
                <span className={cn("truncate text-xs tabular-nums", line.ink)}>
                  {line.text}
                </span>{" "}
              </Fragment>
            ))
          )}
        </span>
        {isCurrent && (
          <Check
            aria-hidden="true"
            strokeWidth={2.4}
            className="size-4 shrink-0 text-primary-ink"
          />
        )}
      </Link>
    );
  }

  /*
   * Spaced, though the column draws no space between its lines: the name
   * above says them as separate words, and the words on screen are held to
   * it. Run together, "Lisbon, Marchyou are owed €248.00" was a row whose
   * label was not in its name, and a voice user saying what they saw was not
   * saying what it is called (WCAG 2.5.3).
   */
  const words = (
    <>
      <span className="truncate text-sm font-medium">{group.name}</span>{" "}
      {lines.map((line) => (
        <Fragment key={line.key}>
          <span className={cn("truncate text-xs tabular-nums", line.ink)}>
            {line.text}
          </span>{" "}
        </Fragment>
      ))}
    </>
  );

  return (
    <TideRow
      id={group.id}
      poured={words}
      className="min-h-12 py-1.5"
      control={(row) => (
        <IntentLink
          href={href}
          transitionTypes={transitionTypes}
          // What the page flows in around, so the group being read is on the
          // page's own colour and its figures in their ordinary ink.
          aria-current={isCurrent ? "true" : undefined}
          aria-label={spoken}
          {...row}
        />
      )}
    >
      <TidePicture>
        <MenuGroupTile
          icon={group.icon}
          color={group.iconColor}
          name={group.name}
        />
      </TidePicture>
      {/* Folded, the words fade and stay the link's own: the tile alone would
          be a colour standing for a group. */}
      <TideLabel className="tide-name ml-[9px] flex w-44 shrink-0 flex-col leading-tight">
        {words}
      </TideLabel>
    </TideRow>
  );
}

/**
 * The sidebar's list of groups, in Home's order.
 *
 * The ones with money outstanding first, needing the reader before owing
 * them; then the settled ones, folded behind one row, because a group with
 * nothing to settle is rarely where anyone is going. The group being read is
 * never folded away, settled or not: the sidebar should always show where
 * the reader is.
 */
export function SidebarGroups({
  groups,
  groupId,
  failed,
}: {
  groups: readonly NavigationGroup[];
  /** The group the screen belongs to, if it belongs to one. */
  groupId: string | null;
  /** The list could not be read; say so rather than show an empty sidebar. */
  failed?: boolean;
}) {
  const owner = useKnownGroupsOwner();
  useEffect(() => {
    if (!failed && owner !== null) rememberGroups(owner, groups);
  }, [groups, failed, owner]);

  return <GroupList groups={groups} groupId={groupId} failed={failed} />;
}

/**
 * What stands in while the list streams in: the last list drawn for this
 * account, if this page has drawn one, and otherwise rows the shape of the
 * ones on their way. See `known-groups.tsx`.
 */
export function SidebarGroupsFallback({ groupId }: { groupId: string | null }) {
  const known = useKnownGroups();
  if (known) return <GroupList groups={known} groupId={groupId} />;
  return <LoadingRows />;
}

function GroupList({
  groups,
  groupId,
  failed,
}: {
  groups: readonly NavigationGroup[];
  groupId: string | null;
  failed?: boolean;
}) {
  const t = useTranslations("nav");
  const tDashboard = useTranslations("dashboard");
  const pathname = usePathname();
  const router = useRouter();
  const { collapsed, settledOpen, setSettledOpen } = useSidebar();
  const foldId = useId();

  if (failed) {
    return (
      <TideNote>
        <button
          type="button"
          onClick={() => router.refresh()}
          className={cn(
            "mx-3.5 rounded-[10px] px-3 py-2 text-left text-xs text-muted-foreground transition-colors hover:bg-wash-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
            collapsed && "sr-only",
          )}
        >
          {t("switcherRetry")}
        </button>
      </TideNote>
    );
  }

  if (groups.length === 0) {
    return (
      <TideNote>
        <p
          className={cn(
            "px-[27px] py-2 text-xs text-pretty text-muted-foreground",
            collapsed && "sr-only",
          )}
        >
          {t("sidebarNoGroups")}
        </p>
      </TideNote>
    );
  }

  const shown = groups.filter(
    (group) => group.direction !== "settled" || group.id === groupId,
  );
  const folded = groups.filter(
    (group) => group.direction === "settled" && group.id !== groupId,
  );

  // Into another group sideways, keeping the section; into one from outside
  // any group, deeper, the way Home's own rows go.
  const transitionTypes = groupId ? SWITCH_FORWARD : PUSH;
  const row = (group: NavigationGroup) => (
    <li key={group.id}>
      <GroupRow
        group={group}
        variant="sidebar"
        isCurrent={group.id === groupId}
        href={equivalentPath(pathname, groupId, group.id)}
        transitionTypes={transitionTypes}
      />
    </li>
  );

  const foldLabel = tDashboard("sectionSettled", { count: folded.length });

  return (
    <ul>
      {shown.map(row)}
      {folded.length > 0 && (
        <li>
          <TideRow
            id="settled"
            poured={foldLabel}
            className="h-10 text-xs font-medium"
            control={(control) => (
              <button
                type="button"
                aria-expanded={settledOpen}
                aria-controls={foldId}
                onClick={() => setSettledOpen(!settledOpen)}
                {...control}
              />
            )}
          >
            <TidePicture>
              <ChevronRight
                aria-hidden="true"
                className={cn(
                  "size-4 transition-transform motion-reduce:transition-none",
                  settledOpen && "rotate-90",
                )}
              />
            </TidePicture>
            <TideLabel className="tide-name ml-[9px]">{foldLabel}</TideLabel>
          </TideRow>
          <ul id={foldId} hidden={!settledOpen}>
            {folded.map(row)}
          </ul>
        </li>
      )}
    </ul>
  );
}

function LoadingRows() {
  return (
    <TideNote>
      <div aria-hidden="true">
        {[0, 1, 2].map((row) => (
          <div key={row} className="flex h-12 items-center pl-[22px]">
            <Skeleton className="size-7 shrink-0 rounded-[9px]" />
            <TideLabel className="ml-[9px] flex w-44 flex-col gap-1.5">
              <Skeleton className="h-3 w-3/5" />
              <Skeleton className="h-2.5 w-2/5" />
            </TideLabel>
          </div>
        ))}
      </div>
    </TideNote>
  );
}
