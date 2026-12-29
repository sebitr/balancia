"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  House,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
} from "lucide-react";
import {
  SplittingMark,
  SplittingWordmark,
} from "@/components/brand/splitting-wordmark";
import {
  AddExpenseSheet,
  type PickableGroup,
} from "@/components/dashboard/add-expense-sheet";
import { POP, PUSH } from "@/components/motion/transitions";
import { GroupIconTile } from "@/components/groups/group-icon";
import type { GroupIcon, GroupIconColor } from "@/modules/groups/icons";
import { ThemeToggle } from "@/components/theme/theme-toggle";
import { Kbd, useModifierKey } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";
import {
  openCommandPalette,
  useCommandPaletteAvailable,
} from "./command-palette";
import { SidebarTip, useSidebar } from "./sidebar-context";
import {
  Tide,
  TideHeading,
  TideLabel,
  TidePicture,
  TideRow,
  useIsTideInk,
} from "./tide/tide";
import { useKnownGroups } from "./known-groups";
import { UserMenu, type ShellActor } from "./user-menu";

/**
 * The sidebar: the one piece of chrome a desktop window has, on every
 * signed-in screen from `lg` (1024px) up.
 *
 * Top to bottom: the wordmark (the way home) and the toggle that folds the
 * column to its icons; Search; Add expense, the one filled button; Home and
 * Notifications; every group, with where the reader stands in it; and the
 * account at the foot. It replaces the header along the top and the group's
 * bottom bar, both of which are `lg:hidden` — so it is the page's banner from
 * `lg` up, as the header is below it, and a screen reader finds one of each at
 * any width.
 *
 * It is the group switcher, too. The phone opens a panel from the group's name
 * to reach another group; here every group is always in view, with its
 * balance, which is the reason the sidebar is on Home and Notifications as
 * well as inside a group — it is where the reader chooses where to go.
 *
 * It is a body of the reader's accent, and the page flows into it around the
 * place they are at (`tide/tide.tsx`). The accent is a ground here and never
 * an ink: a balance in the menu is green or red as it is anywhere, in the
 * lighter pair that reads on it (`.on-tide` in `globals.css`).
 *
 * Folded (`collapsed`), it is a 4.5rem column of icons. Every label stays in
 * the document as the control's name; a place pours its name and balance out
 * over the page on hover or focus, and the rest have a tip. The choice is
 * kept per device — see `sidebar-state.ts`. The button that makes it ends the
 * wordmark's row, and takes the mark's place when the menu is folded, so that
 * nothing below it moves.
 *
 * A guest has no account: the sidebar searches only their group and keeps no
 * Notifications, and what it has instead is the case for an account and the
 * theme, which a guest has nowhere else to change. With one group on the
 * device it heads with that group's name and has no Home and no list, because
 * there is nowhere else to go. A browser can hold guest seats in several
 * groups, though, one per link it opened, and a guest holding two or more
 * has somewhere to go (board A1 at 1280): Home is the device's list at
 * `/groups`, and the groups are rows under "On this device" — their names and
 * tiles only, since what each seat may read of the others' groups is nothing
 * a page in this one should fetch.
 *
 * Rows, the notification count and the groups are slots the shell fills on
 * the server — the count and the list come from reads this component cannot
 * make — and each draws itself folded or not from `useSidebar`.
 */
export function AppSidebar({
  actor,
  group,
  notifications,
  groups,
  guestCard,
  deviceGroups,
  add,
}: {
  actor: ShellActor;
  /** The group the screen belongs to, when it belongs to one. */
  group: { id: string; name: string } | null;
  /**
   * Inside a group, its own Add (`SidebarGroupAdd`): the bar's link, into the
   * drawer over the screen. Outside one, Add asks which group first.
   */
  add?: ReactNode;
  /** The Notifications row, with its unread count. Absent for a guest. */
  notifications?: ReactNode;
  /** The list of groups, streamed in. Absent for a guest. */
  groups?: ReactNode;
  /** A guest's reason to make an account. */
  guestCard?: ReactNode;
  /**
   * Every group this browser holds a guest seat in, when it holds two or
   * more; absent otherwise, and always for an account.
   */
  deviceGroups?: readonly GuestDeviceGroup[];
}) {
  const t = useTranslations("nav");
  const { collapsed, setCollapsed } = useSidebar();
  // "Search or jump to" opens the command palette the shell mounts beside
  // the sidebar. Drawn, named and disabled where there is none to open,
  // rather than pressable and inert.
  const canSearch = useCommandPaletteAvailable();
  const { isGuest } = actor;
  const guestRail = isGuest && deviceGroups !== undefined;

  const toggleLabel = collapsed ? t("sidebarExpand") : t("sidebarCollapse");
  const searchLabel = isGuest ? t("sidebarSearchGroup") : t("sidebarSearch");

  const home = guestRail ? "/groups" : "/dashboard";
  const homeLabel = guestRail ? t("guestGroups") : t("home");

  return (
    <header
      data-slot="app-sidebar"
      // Over the page, because a folded menu pours its names out across it;
      // under the skip link, and under every layer that opens above a screen.
      // The window less the demo banner, where there is one, so the account
      // at its foot is never below the fold.
      className="hidden select-none lg:sticky lg:top-[var(--demo-banner-h,0px)] lg:z-30 lg:col-start-1 lg:block lg:h-[calc(100dvh-var(--demo-banner-h,0px))] lg:self-start"
    >
      <Tide
        open={!collapsed}
        onOpen={() => setCollapsed(false)}
        head={
          <>
            <div className="relative h-16">
              {/* Folded there is room for one of the two, and it is the button:
                  Home is a row of its own just below. */}
              <div
                inert={collapsed}
                className="tide-label flex h-full w-(--app-sidebar-w-expanded) items-center pt-1 pr-14 pl-[22px]"
              >
                {isGuest && !guestRail ? (
                  // A guest with one group has no Home to go back to: the mark and the group's name,
                  // as the phone's header gives them, and nothing to press.
                  <span className="flex min-w-0 items-center gap-2">
                    <SplittingMark className="size-7 shrink-0" />
                    <span className="truncate text-base font-semibold">
                      {group?.name}
                    </span>
                  </span>
                ) : (
                  <Link
                    href={home}
                    aria-label={homeLabel}
                    transitionTypes={group ? POP : undefined}
                    className="tap-target inline-flex items-center rounded-lg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  >
                    <SplittingWordmark
                      className="gap-2"
                      markClassName="size-7"
                      wordClassName="text-lg"
                    />
                  </Link>
                )}
              </div>
              <SidebarTip content={toggleLabel}>
                <button
                  type="button"
                  aria-label={toggleLabel}
                  // ⌘\ (Ctrl \) presses this; the attribute is where the key
                  // looks for it — see `use-shortcuts.ts`.
                  data-shortcut="mod+backslash"
                  data-tide-toggle=""
                  onClick={() => setCollapsed(!collapsed)}
                  // Over the "+" beside Groups when the menu is open, and in
                  // the middle of the column of icons when it is folded. Placed
                  // from the left, by the width the menu is going to: its
                  // picture slides there with the edge (`tide-motion.ts`).
                  className={cn(
                    "tide-control tap-target absolute top-[18px] inline-flex size-8 items-center justify-center rounded-md transition-colors hover:bg-wash-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none",
                    collapsed
                      ? "left-5"
                      : "left-[calc(var(--app-sidebar-w-expanded)-46px)]",
                  )}
                >
                  <span className="flex">
                    <span className="tide-wiggle flex">
                      {collapsed ? (
                        <PanelLeftOpen
                          aria-hidden="true"
                          className="size-[18px]"
                        />
                      ) : (
                        <PanelLeftClose
                          aria-hidden="true"
                          className="size-[18px]"
                        />
                      )}
                    </span>
                  </span>
                </button>
              </SidebarTip>
            </div>
            <div className="flex flex-col gap-2 px-3.5 pb-2">
              <SidebarTip content={searchLabel}>
                <button
                  type="button"
                  onClick={openCommandPalette}
                  disabled={!canSearch}
                  aria-haspopup="dialog"
                  // The palette opens on ⌘K (Ctrl K) from anywhere too; see
                  // `use-shortcuts.ts`.
                  data-shortcut="mod+k"
                  className={cn(
                    CONTROL,
                    "bg-accent text-left enabled:hover:bg-wash-4 disabled:cursor-default",
                  )}
                >
                  <span className={CONTROL_CONTENT}>
                    <span className="tide-wiggle flex shrink-0">
                      <Search aria-hidden="true" className="size-[18px]" />
                    </span>
                    <TideLabel className="min-w-0 flex-1 truncate">
                      {searchLabel}
                    </TideLabel>
                    <ShortcutHint />
                  </span>
                </button>
              </SidebarTip>
              {add ?? <ChooseGroupAdd />}
            </div>
          </>
        }
        places={
          <div className="pt-2 pb-3">
            {(!isGuest || guestRail) && (
              <nav aria-label="Balancia">
                <SidebarLink
                  href={home}
                  icon={<House aria-hidden="true" className="size-[18px]" />}
                  label={t("sidebarHome")}
                  // Out of a group is back up a level; from Notifications it is
                  // a peer, and goes nowhere in particular.
                  transitionTypes={group ? POP : undefined}
                />
                {notifications}
              </nav>
            )}
            {!isGuest && (
              <>
                <SectionHead label={t("sidebarGroups")} canAdd />
                <nav aria-label={t("yourGroups")}>{groups}</nav>
              </>
            )}
            {guestRail && (
              <>
                <SectionHead label={t("sidebarOnThisDevice")} />
                <nav aria-label={t("sidebarOnThisDevice")}>
                  {deviceGroups.map((one) => (
                    <DeviceGroupRow
                      key={one.id}
                      group={one}
                      isCurrent={one.id === group?.id}
                    />
                  ))}
                </nav>
              </>
            )}
          </div>
        }
        foot={
          <>
            {isGuest && !collapsed && guestCard && (
              <div className="w-(--app-sidebar-w-expanded) px-3.5">
                {guestCard}
              </div>
            )}
            <div
              className={cn(
                "on-tide flex shrink-0 gap-1 px-3.5 py-3",
                collapsed
                  ? "w-(--app-sidebar-w-collapsed) flex-col items-center"
                  : "w-(--app-sidebar-w-expanded) items-center",
              )}
            >
              <UserMenu actor={actor} variant="sidebar" />
              {/* The theme is in the account's panel. A guest has none, and
                  this is where they change it — as the header gives it to them on a phone. */}
              {isGuest && <ThemeToggle />}
            </div>
          </>
        }
      />
    </header>
  );
}

/** One group this browser holds a guest seat in, as the rail draws it. */
export interface GuestDeviceGroup {
  readonly id: string;
  readonly name: string;
  readonly icon: GroupIcon | null;
  readonly iconColor: GroupIconColor | null;
}

/**
 * A row of the guest's "On this device": the group's tile and name, lit
 * where the reader is. No balance: the guest's list at `/groups` has those,
 * one seat at a time, and a group's screen reads only its own.
 */
function DeviceGroupRow({
  group,
  isCurrent,
}: {
  group: GuestDeviceGroup;
  isCurrent: boolean;
}) {
  return (
    <TideRow
      id={group.id}
      poured={group.name}
      className="h-11 font-medium"
      control={(row) => (
        <Link
          href={`/groups/${group.id}`}
          aria-current={isCurrent ? "page" : undefined}
          transitionTypes={PUSH}
          {...row}
        />
      )}
    >
      <TidePicture>
        <MenuGroupTile {...group} color={group.iconColor} />
      </TidePicture>
      <TideLabel className="tide-name ml-[9px] w-44 shrink-0 truncate">
        {group.name}
      </TideLabel>
    </TideRow>
  );
}

/**
 * A group's tile in the menu, without the colour its icon was given: those
 * seven were chosen to be read on the page, not on another colour. In the
 * accent where the bay is, which is all there is to say it is the current one.
 */
export function MenuGroupTile({
  icon,
  color,
  name,
}: {
  icon: GroupIcon | null;
  color: GroupIconColor | null;
  name: string;
}) {
  const isInk = useIsTideInk();
  return (
    <GroupIconTile
      icon={icon}
      color={color}
      name={name}
      muted
      className={cn(
        "size-7 rounded-md text-2xs font-semibold",
        isInk
          ? "bg-primary text-primary-foreground"
          : "bg-accent text-accent-foreground",
      )}
      iconClassName="size-[15px]"
    />
  );
}

/**
 * A place in the sidebar: an icon and a name, and a count where there is one.
 *
 * Marked `aria-current="page"` where the reader is, which is also what the
 * page flows in around. Folded, the count is a dot on the icon.
 */
export function SidebarLink({
  href,
  icon,
  label,
  accessibleName,
  count,
  transitionTypes,
}: {
  href: string;
  icon: ReactNode;
  label: string;
  /** When the name has more to say than the label — "Notifications, 4 unread". */
  accessibleName?: string;
  count?: number;
  transitionTypes?: string[];
}) {
  const pathname = usePathname();
  // A person is one of Home's own lists opened, and no row of the menu's.
  const isWithin = href === "/dashboard" && pathname.startsWith("/people/");
  const hasCount = count !== undefined && count > 0;

  return (
    <TideRow
      id={href}
      poured={accessibleName ?? label}
      className="h-10 font-medium"
      control={(row) => (
        <Link
          href={href}
          aria-current={
            pathname === href ? "page" : isWithin ? "true" : undefined
          }
          aria-label={accessibleName}
          transitionTypes={transitionTypes}
          {...row}
        />
      )}
    >
      <TidePicture>{icon}</TidePicture>
      <TideLabel className="tide-name ml-[9px] w-36 shrink-0 truncate">
        {label}
      </TideLabel>
      {hasCount && (
        <>
          {/* A space nobody sees: without one the row's own words are
              "Notifications1", which is not how its name begins. */}{" "}
          <span
            aria-hidden="true"
            className="tide-label ml-2 flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1.5 text-2xs font-semibold text-primary-foreground tabular-nums"
          >
            {count > 99 ? "99+" : count}
          </span>
          <span
            aria-hidden="true"
            className="tide-dot absolute top-2 left-[42px] size-2 rounded-full bg-current"
          />
        </>
      )}
    </TideRow>
  );
}

/**
 * Search and Add: as wide as the menu at every moment of a fold, and so a
 * square at the end of it. A width of their own to animate would be a second
 * movement beside the edge's, never quite in step with it.
 */
const CONTROL =
  "tide-control tap-target flex h-10 w-full shrink-0 items-center overflow-hidden rounded-xl text-sm whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

/** What is in one, laid out as in the open menu: covered, and never moved. */
const CONTROL_CONTENT =
  "flex w-[calc(var(--app-sidebar-w-expanded)-1.75rem)] shrink-0 items-center gap-2.5 pr-2 pl-[13px]";

/**
 * The filled button's look, shared by every Add the sidebar offers — this
 * file's, and the group's own in `sidebar-group-add.tsx`.
 */
export const ADD_CONTROL = cn(
  CONTROL,
  "bg-primary font-semibold text-primary-foreground hover:bg-white focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar",
);

/** A plus and the words, which fade as the menu folds and stay its name. */
export function AddControlContent({ label }: { label: string }) {
  return (
    <span className={CONTROL_CONTENT}>
      <span className="tide-wiggle flex shrink-0">
        <Plus
          aria-hidden="true"
          strokeWidth={2.2}
          className="size-[18px] shrink-0"
        />
      </span>
      <TideLabel className="min-w-0 flex-1 truncate text-left">
        {label}
      </TideLabel>
    </span>
  );
}

/**
 * Add expense outside a group: it asks which group first, with the chooser
 * Home already has. With no group at all there is nothing to add an expense
 * to, and it offers to make a group instead.
 *
 * Inside a group the shell is handed the group's own Add instead — the bar's
 * link, into the drawer over the screen — which lives in its own file because
 * it reaches for the group's offline drawer, and that is the group's alone.
 */
function ChooseGroupAdd() {
  const t = useTranslations("dashboard");
  const known = useKnownGroups();
  const [choosingSince, setChoosingSince] = useState<string | null>(null);

  if (known && known.length === 0) {
    const label = t("newGroup");
    return (
      <SidebarTip content={label}>
        <Link href="/dashboard?new" className={ADD_CONTROL}>
          <AddControlContent label={label} />
        </Link>
      </SidebarTip>
    );
  }

  const label = t("addExpense");
  const pickable: PickableGroup[] = (known ?? [])
    .map((entry) => ({
      id: entry.id,
      name: entry.name,
      icon: entry.icon,
      iconColor: entry.iconColor,
      lastActivityAt: entry.lastActivityAt,
      participantCount: entry.participantCount,
    }))
    .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));

  return (
    <>
      <SidebarTip content={label}>
        <button
          type="button"
          aria-haspopup="dialog"
          // N presses this, outside a group; see `use-shortcuts.ts`.
          data-shortcut="n"
          onClick={() => setChoosingSince(new Date().toISOString())}
          className={ADD_CONTROL}
        >
          <AddControlContent label={label} />
        </button>
      </SidebarTip>
      <AddExpenseSheet
        open={choosingSince !== null}
        onOpenChange={(open) => {
          if (!open) setChoosingSince(null);
        }}
        groups={pickable}
        now={choosingSince ?? ""}
      />
    </>
  );
}

function SectionHead({ label, canAdd }: { label: string; canAdd?: boolean }) {
  const t = useTranslations("dashboard");
  const { collapsed } = useSidebar();
  return (
    <TideHeading className="mt-2 flex h-[34px] items-center justify-between pr-4 pl-[27px]">
      <TideLabel className="text-2xs font-semibold tracking-[0.08em] uppercase">
        {label}
      </TideLabel>
      {canAdd && (
        <Link
          href="/dashboard?new"
          aria-label={t("newGroup")}
          className={cn(
            "tide-control tap-target tide-label inline-flex size-7 items-center justify-center rounded-lg hover:bg-wash-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
            // Past the folded menu's edge: out of sight, so out of reach too.
            collapsed && "invisible",
          )}
        >
          <span className="tide-wiggle flex">
            <Plus aria-hidden="true" className="size-4" />
          </span>
        </Link>
      )}
    </TideHeading>
  );
}

/** The platform's spelling of ⌘K: a Mac's command key, everyone else's Ctrl. */
function ShortcutHint() {
  const modifier = useModifierKey();
  return (
    <Kbd
      aria-hidden="true"
      className="tide-label bg-transparent text-foreground shadow-none"
    >
      {modifier === "⌘" ? "⌘K" : "Ctrl K"}
    </Kbd>
  );
}
