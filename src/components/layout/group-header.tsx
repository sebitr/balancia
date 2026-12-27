"use client";

import type { ReactNode } from "react";
import { useScreenPath } from "@/components/motion/screen";
import { GroupTabs } from "./group-nav";

/** The group's four places, as paths under the group: the tabs' own. */
const PLACES = ["", "/expenses", "/members", "/settings"] as const;

/** Screens about the group as a whole that no tab leads to. */
const ABOUT_THE_GROUP = [
  "/settle",
  "/stats",
  "/activity",
  "/recurring",
] as const;

/**
 * The top of a group's screen on a desktop window: the group's tile and name,
 * what it holds, and its places as tabs.
 *
 * From `lg` up the sidebar has taken the header along the top, and with it the
 * group's name, which the phone's header carries; this is where the name
 * goes, and where the bottom bar's places go too. Below `lg` it is not drawn
 * at all — `display: none`, so the bar stays the one "Group sections" a
 * screen reader finds there.
 *
 * On the four places, and on Settle up, Statistics, Activity and Recurring:
 * those are about the whole group, and a desk has the room to keep saying
 * which one and to keep its places a click away. No tab is lit there, the
 * reader being on none of them. One thing inside the group — an entry, a
 * recurring rule, a person — opens on its own way back instead. Read from the
 * screen being shown rather than the address: with the entry drawer open, the
 * address is the drawer's, and the screen underneath is what counts.
 *
 * It sits above the screen, outside the part that moves on a navigation, so a
 * switch between tabs fades the screen through and leaves the tabs where they
 * are. That holds only while its width is its own: always the wide column, and
 * never read from the screen below. A screen's placeholder and its empty state
 * are narrow, so a header that followed them carried the tabs sideways and back
 * under the pointer at every press. The screen follows the header instead; see
 * `Screen`.
 */
export function GroupHeader({
  groupId,
  children,
}: {
  groupId: string;
  /** The tile, the name and the meta line; see `group-header-facts.tsx`. */
  children: ReactNode;
}) {
  const shown = useScreenPath();
  const base = `/groups/${groupId}`;
  const headed = [...PLACES, ...ABOUT_THE_GROUP];
  if (!headed.some((path) => shown === `${base}${path}`)) return null;

  return (
    <header
      data-slot="group-header"
      // `peer`, so the screen right after it can tell it is there and start
      // closer under it; see `Screen`.
      // Its left gutter is the fold button's; see `AppSidebar`.
      className="peer mx-auto hidden w-full max-w-(--app-content-max) flex-col gap-5 pt-7 pr-6 pl-12 lg:flex xl:px-10"
    >
      {children}
      <GroupTabs groupId={groupId} />
    </header>
  );
}
