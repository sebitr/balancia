"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { HandCoins } from "lucide-react";
import { useTranslations } from "next-intl";
import { useScreenPath } from "@/components/motion/screen";
import { PUSH } from "@/components/motion/transitions";
import { Button } from "@/components/ui/button";
import { GroupTabs } from "./group-nav";

/** The screens about the group as a whole, as paths under the group. */
const ABOUT_THE_GROUP = [
  "",
  "/expenses",
  "/members",
  "/stats",
  "/activity",
  "/settings",
  "/settle",
  "/recurring",
  "/versions",
] as const;

/** One thing inside the group: an expense, a repayment, a person, a kept day. */
const ONE_THING = /^\/(?:expenses|settlements|members|versions)\/([^/]+)$/;

/**
 * Whether this path, under the group, is a screen the group's header stands
 * over.
 *
 * Not the forms — a new entry or an edit opened at its own address, an import,
 * a merge. Those are something being done rather than somewhere to be, and a
 * row of tabs above a half-filled form is six ways to lose it.
 */
function isHeaded(path: string): boolean {
  if ((ABOUT_THE_GROUP as readonly string[]).includes(path)) return true;
  const thing = ONE_THING.exec(path)?.[1];
  return thing !== undefined && thing !== "new";
}

/**
 * The top of a group's screen on a desktop window: the group's tile and name,
 * what it holds, the way to settle it, and its places as tabs.
 *
 * From `lg` up the sidebar has taken the header along the top, and with it the
 * group's name, which the phone's header carries; this is where the name
 * goes, and where the bottom bar's places go too. Below `lg` it is not drawn
 * at all — `display: none`, so the bar stays the one "Group sections" a
 * screen reader finds there.
 *
 * On every screen that reads the group, and on one thing inside it as well: an
 * entry or a person keeps its own way back, on a line of its own under the
 * tabs. Those screens used to drop the header, and opening a row of the
 * transactions took the group's name, its places and the lit tab away at the
 * moment the reader had gone one step further into them. Read from the screen
 * being shown rather than the address: with the entry drawer open, the address
 * is the drawer's, and the screen underneath is what counts.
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
  isGuest,
  children,
}: {
  groupId: string;
  /** A guest has no Settings among the tabs; see `group-nav.tsx`. */
  isGuest?: boolean;
  /** The tile, the name and the meta line; see `group-header-facts.tsx`. */
  children: ReactNode;
}) {
  const shown = useScreenPath();
  const base = `/groups/${groupId}`;
  if (!shown.startsWith(base)) return null;
  const path = shown.slice(base.length);
  if (!isHeaded(path)) return null;

  return (
    <header
      data-slot="group-header"
      // `peer`, so the screen right after it can tell it is there and start
      // closer under it; see `Screen`.
      className="peer mx-auto hidden w-full max-w-(--app-content-max) flex-col gap-5 px-6 pt-7 lg:flex xl:px-10"
    >
      <div className="flex items-center gap-4">
        <div className="min-w-0 flex-1">{children}</div>
        {/* Not over the overview: the card that opens it holds this same
            button, beside the balance it settles. */}
        {path !== "" && (
          <SettleUpLink groupId={groupId} isHere={path === "/settle"} />
        )}
      </div>
      <GroupTabs groupId={groupId} isGuest={isGuest} />
    </header>
  );
}

/**
 * Settle up, from anywhere in the group.
 *
 * A button rather than a seventh tab because it is something to do, and the
 * reader arrives at it with a balance in mind rather than looking for a
 * section. On its own screen it is the one thing lit, no tab being: marked
 * `aria-current` as a tab would be, and filled as a chosen control is.
 */
function SettleUpLink({
  groupId,
  isHere,
}: {
  groupId: string;
  isHere: boolean;
}) {
  const t = useTranslations("nav");
  return (
    <Button
      render={
        <Link
          href={`/groups/${groupId}/settle`}
          aria-current={isHere ? "page" : undefined}
          // Pressed on its own screen it goes nowhere, so nothing moves.
          transitionTypes={isHere ? undefined : PUSH}
        />
      }
      variant={isHere ? "secondary" : "outline"}
      size="lg"
      className="shrink-0"
    >
      <HandCoins aria-hidden="true" className="size-4" />
      {t("settleUp")}
    </Button>
  );
}
