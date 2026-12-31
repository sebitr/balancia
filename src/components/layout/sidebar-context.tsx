"use client";

import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  isSidebarCollapsed,
  SIDEBAR_COLLAPSED,
  SIDEBAR_COOKIE_MAX_AGE,
  SIDEBAR_COOKIE_NAME,
} from "./sidebar-state";

/**
 * The desktop sidebar's one piece of state — expanded or folded to its icons —
 * and the frame that carries it.
 *
 * The frame is the shell's outermost box, and it states the choice as
 * `data-sidebar`, so everything that has to start where the sidebar stops can
 * read the width from CSS rather than from React: the shell's own grid and the
 * position strip. Both use
 * `--app-sidebar-w`, which `globals.css` points at the collapsed width under
 * `[data-sidebar="collapsed"]`. Below `lg` there is no sidebar to be narrow,
 * and nothing reads it.
 */

interface SidebarState {
  readonly collapsed: boolean;
  readonly setCollapsed: (collapsed: boolean) => void;
}

const SidebarContext = createContext<SidebarState | null>(null);

/**
 * Whether the settled groups are unfolded. Here rather than in the list,
 * because the menu draws its list more than once and the copies have to
 * agree; see `tide/tide.tsx`. Apart from the rest, so that folding the menu
 * does not render every group in it again, three times over: the rows look the
 * same to React either way, and it is the stylesheet that folds them.
 */
type SettledState = readonly [open: boolean, setOpen: (open: boolean) => void];

const SettledContext = createContext<SettledState>([false, () => {}]);

export function useSettledOpen(): SettledState {
  return useContext(SettledContext);
}

const EXPANDED: SidebarState = {
  collapsed: false,
  setCollapsed: () => {},
};

/**
 * The sidebar's state, or the expanded default outside a frame — a group row
 * drawn in the phone's switcher has no sidebar to be folded into.
 */
export function useSidebar(): SidebarState {
  return useContext(SidebarContext) ?? EXPANDED;
}

/** The device's choice as the browser holds it now. */
function readCollapsed(): boolean {
  const entry = document.cookie
    .split("; ")
    .find((part) => part.startsWith(`${SIDEBAR_COOKIE_NAME}=`));
  return isSidebarCollapsed(entry?.slice(SIDEBAR_COOKIE_NAME.length + 1));
}

/** Written by the browser; see `sidebar-state.ts` for why a cookie. */
function rememberCollapsed(collapsed: boolean) {
  const secure = window.location.protocol === "https:" ? "; secure" : "";
  document.cookie = collapsed
    ? `${SIDEBAR_COOKIE_NAME}=${SIDEBAR_COLLAPSED}; path=/; max-age=${SIDEBAR_COOKIE_MAX_AGE}; samesite=lax${secure}`
    : `${SIDEBAR_COOKIE_NAME}=; path=/; max-age=0; samesite=lax${secure}`;
}

/**
 * Says on the root that a dialog has locked the page (`data-page-locked`), for
 * the frame to hold the scrollbar's room itself; see `globals.css`.
 *
 * Read off the body once whoever locks it has finished: Base UI first tries
 * `overflow-y` alone to see what the browser makes of it, and must not find
 * its answer changed by this. An observer is told after that, and before
 * anything is painted.
 */
function markPageLock() {
  const root = document.documentElement;
  const { style } = document.body;
  const mark = () =>
    root.toggleAttribute(
      "data-page-locked",
      style.overflowX === "hidden" && style.overflowY === "hidden",
    );
  mark();
  const lock = new MutationObserver(mark);
  lock.observe(document.body, { attributeFilter: ["style"] });
  return () => {
    lock.disconnect();
    root.removeAttribute("data-page-locked");
  };
}

export function SidebarFrame({
  initialCollapsed,
  className,
  children,
}: {
  /** What the server read from this device's cookie. */
  initialCollapsed: boolean;
  className?: string;
  children: ReactNode;
}) {
  /*
   * The server's reading on the server and on the first paint, which agree.
   * A frame mounted later — on moving between Home and a group, which are two
   * layouts — asks the cookie again, because the router may hand it a render
   * it kept from before the reader last pressed the toggle, and the sidebar
   * would spring back open under them.
   */
  const [collapsed, setCollapsedState] = useState(() =>
    typeof document === "undefined" ? initialCollapsed : readCollapsed(),
  );

  // Saved the moment it is pressed, and in silence: the sidebar moving is the
  // confirmation, and the same control is still under the pointer to put it
  // back. See "A control that flicks back says it for itself" in AGENTS.md.
  const setCollapsed = useCallback((next: boolean) => {
    setCollapsedState(next);
    rememberCollapsed(next);
  }, []);

  const [settledOpen, setSettledOpen] = useState(false);

  useLayoutEffect(markPageLock, []);

  const value = useMemo(
    () => ({ collapsed, setCollapsed }),
    [collapsed, setCollapsed],
  );
  const settled = useMemo<SettledState>(
    () => [settledOpen, setSettledOpen],
    [settledOpen],
  );

  return (
    <SidebarContext value={value}>
      {/* The folded sidebar names every icon in a tip; one provider for all
          of them, so moving along the column does not wait out the delay
          again at each stop. */}
      <TooltipProvider delay={200}>
        <div
          data-slot="app-frame"
          data-sidebar={collapsed ? "collapsed" : "expanded"}
          className={className}
        >
          <SettledContext value={settled}>{children}</SettledContext>
        </div>
      </TooltipProvider>
    </SidebarContext>
  );
}

/**
 * A tip beside a sidebar control, shown only while the sidebar is folded —
 * when the control has lost its words and the tip is where they went. The
 * places in the list have no tip: the menu pours their names out itself.
 *
 * Always mounted, and held shut while the sidebar is open, rather than added
 * and removed: wrapping a control in a tooltip changes the tree above it, and
 * React would remount the very button that was pressed to fold the sidebar,
 * taking the keyboard's focus with it.
 */
export function SidebarTip({
  content,
  children,
}: {
  content: ReactNode;
  children: ReactElement;
}) {
  const state = useContext(SidebarContext);
  // Held here rather than left to the tooltip, so it is controlled for its
  // whole life: shut whatever the pointer does while the sidebar is open.
  const [open, setOpen] = useState(false);
  // And forgotten there, not just hidden. A tip learns that the pointer has
  // left from its own content, which is not mounted while it is held shut, so
  // a control crossed in the open menu would stay "open" and every one of them
  // would say its name when the menu folds.
  if (open && !state?.collapsed) setOpen(false);
  // Outside a frame there is no provider to hang a tip from, and nothing is
  // ever folded.
  if (!state) return children;

  return (
    <Tooltip open={state.collapsed && open} onOpenChange={setOpen}>
      <TooltipTrigger render={children} />
      <TooltipContent side="right" sideOffset={10}>
        {content}
      </TooltipContent>
    </Tooltip>
  );
}
