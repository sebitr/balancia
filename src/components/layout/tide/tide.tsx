"use client";

import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  type ReactElement,
  type ReactNode,
} from "react";
import { useLinkStatus } from "next/link";
import { cn } from "@/lib/utils";
import { createTide } from "./tide-motion";

/**
 * The desktop menu's body: a column of the accent's own colour — plum on the
 * Plum surface, whatever the accent — with the page flowing into it around the
 * place the reader is at.
 *
 * The list of places is drawn three times. The first is the menu, and the only
 * one that is real: ordinary links and buttons, complete on their own. The
 * second is the same list in the page's ink, on the page's colour, cut to the
 * shape of the bay. The third holds the names a folded menu pours out past its
 * edge. The last two are decoration — `aria-hidden` and `inert` —
 * and `createTide` (`tide-motion.ts`) moves the shapes they are cut to.
 *
 * The rows are slots: the count of notifications and the groups' balances are
 * read on the server and streamed in. So the list is not described three times
 * but handed over three times, and each row draws itself for the layer it finds
 * itself in; see `TideRow`.
 */
type Layer = "menu" | "ink" | "names";

const TideLayer = createContext<Layer>("menu");

/**
 * Whether this is the copy the bay uncovers. What marks a place as the one the
 * reader is at belongs there: on the row itself it would show before the bay
 * has reached it, and stay after it has left.
 */
export function useIsTideInk(): boolean {
  return useContext(TideLayer) === "ink";
}

/** Says the link around it has been pressed and its page is on the way. */
function Underway() {
  return useLinkStatus().pending ? <i hidden data-tide-underway="" /> : null;
}

/**
 * One place in the menu, in whichever layer it is being drawn.
 *
 * `control` gives the link or the button that the menu's own copy is, around
 * the picture and the words; the other two copies are nothing to press.
 */
export function TideRow({
  id,
  poured,
  className,
  children,
  control,
}: {
  /** The same in all three copies, and no other row's. */
  id: string;
  /** What the folded menu says beside the row. */
  poured: ReactNode;
  /** The row's height; the three copies line up only while they share it. */
  className: string;
  /** The picture and the words. */
  children: ReactNode;
  control: (row: {
    className: string;
    children: ReactNode;
    "data-tide-row": string;
  }) => ReactElement;
}) {
  const layer = useContext(TideLayer);
  if (layer === "names") {
    return (
      // The groups wait on their balances, and wake up after the menu around
      // them has. By then the motion has already set this name's place on it,
      // which is a style the server never sent: what React would report as a
      // mismatch is the value it must keep.
      <span
        data-tide-name={id}
        className="tide-poured"
        suppressHydrationWarning
      >
        {poured}
      </span>
    );
  }

  const row = cn(
    "relative flex w-full items-center pl-[22px] text-left text-sm whitespace-nowrap",
    className,
  );
  if (layer === "ink") {
    return (
      <div data-tide-ink={id} className={row}>
        {children}
      </div>
    );
  }
  return control({
    // The focus ring is drawn by `.tide-ring`, over the water as well as the
    // menu: a ring on the row itself would be under the bay it stands in.
    className: cn(row, "outline-none"),
    children: (
      <>
        {children}
        <Underway />
      </>
    ),
    "data-tide-row": id,
  });
}

/**
 * A row's picture. It leans towards the pointer as it passes, with the words,
 * and wiggles once when it is the row being pointed at.
 */
export function TidePicture({ children }: { children: ReactNode }) {
  return (
    <span className="tide-icon flex size-7 shrink-0 items-center justify-center">
      <span className="tide-wiggle flex">{children}</span>
    </span>
  );
}

/** What is written in the menu: gone before the edge reaches it on folding. */
export function TideLabel({
  className,
  ...props
}: React.ComponentProps<"span">) {
  return <span className={cn("tide-label", className)} {...props} />;
}

/** What stands over some of the places. The names have no use for it. */
export function TideHeading({
  className,
  children,
}: {
  className: string;
  children: ReactNode;
}) {
  const layer = useContext(TideLayer);
  if (layer === "names") return null;
  return (
    <div className={cn("tide-heading relative", className)}>{children}</div>
  );
}

/**
 * Anything in the list that is neither a place nor a heading, which stands at
 * the end of it: said once, since nothing below it has to line up.
 */
export function TideNote({ children }: { children: ReactNode }) {
  return useContext(TideLayer) === "menu" ? children : null;
}

export function Tide({
  open,
  onOpen,
  head,
  places,
  foot,
}: {
  open: boolean;
  /** Asked for from the empty part of the folded menu. */
  onOpen: () => void;
  /** Above the list, and never under the water. */
  head: ReactNode;
  /** The list of places, made of `TideRow`s and `TideHeading`s. */
  places: ReactNode;
  foot: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const water = useRef<HTMLDivElement>(null);
  const inkList = useRef<HTMLDivElement>(null);
  const overflow = useRef<HTMLDivElement>(null);
  const names = useRef<HTMLDivElement>(null);
  const nameList = useRef<HTMLDivElement>(null);
  const ring = useRef<HTMLDivElement>(null);
  const tide = useRef<ReturnType<typeof createTide> | null>(null);
  const latest = useRef(onOpen);

  useLayoutEffect(() => {
    latest.current = onOpen;
  }, [onOpen]);

  useLayoutEffect(() => {
    const host = root.current!;
    const controller = createTide(
      {
        root: host,
        menu: menu.current!,
        list: list.current!,
        water: water.current!,
        inkList: inkList.current!,
        overflow: overflow.current!,
        names: names.current!,
        nameList: nameList.current!,
        ring: ring.current!,
        getPage: () =>
          host
            .closest("[data-slot=app-frame]")
            ?.querySelector<HTMLElement>("[data-slot=app-screen]") ?? null,
        getTogglePicture: () =>
          host.querySelector<HTMLElement>("[data-tide-toggle] > span"),
      },
      () => latest.current(),
    );
    tide.current = controller;

    // The rows come and go without this component hearing of it: a link knows
    // for itself that it is current, and the groups arrive when they are read.
    // The fold button changes its picture at every fold, which `update` below
    // has just been told of: measuring it all again would be the same work
    // twice, in the one frame that can least spare it.
    const inToggle = ({ target }: MutationRecord) =>
      target instanceof Element && target.closest("[data-tide-toggle]");
    const changes = new MutationObserver((records) => {
      if (!records.every(inToggle)) controller.refresh();
    });
    changes.observe(host, {
      subtree: true,
      childList: true,
      attributeFilter: ["aria-current", "hidden"],
    });
    return () => {
      changes.disconnect();
      controller.destroy();
      tide.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    tide.current?.update({ open });
    // Until this the bay is drawn by the stylesheet; see `.tide`.
    root.current!.dataset.ready = "";
  }, [open]);

  return (
    <div ref={root} data-open={open} className="tide absolute inset-0">
      <div
        ref={menu}
        className={cn(
          // `clip` and not `hidden`: a hidden box is still scrolled, sideways,
          // by the browser bringing a focused row into view, and the folded
          // menu's icons went off its edge.
          "absolute inset-y-0 left-0 w-full overflow-clip bg-sidebar",
          !open && "cursor-pointer",
        )}
      >
        {/* The list is as wide as the open menu whatever the menu's width is
            now, so folding covers the words and never moves them. What stands
            over it is as wide as the menu is at that moment. */}
        <div className="flex h-full w-full flex-col">
          <div className="on-tide shrink-0">{head}</div>
          <div
            ref={list}
            className="on-tide tide-list min-h-0 w-(--app-sidebar-w-expanded) flex-1 overflow-x-hidden overflow-y-auto overscroll-contain"
          >
            <div>
              <TideLayer value="menu">{places}</TideLayer>
            </div>
          </div>
          {foot}
        </div>
      </div>

      <div
        ref={water}
        aria-hidden="true"
        inert
        className="tide-shape bg-background text-foreground"
      >
        <div
          ref={inkList}
          className="tide-list absolute left-0 overflow-hidden"
        >
          <div className="w-(--app-sidebar-w-expanded)">
            <TideLayer value="ink">{places}</TideLayer>
          </div>
        </div>
      </div>
      <div
        ref={overflow}
        aria-hidden="true"
        className="tide-shape bg-sidebar"
      />
      <div
        ref={names}
        aria-hidden="true"
        inert
        className="tide-shape on-tide bg-sidebar"
      >
        <div
          ref={nameList}
          className="tide-list absolute inset-x-0 overflow-hidden"
        >
          <TideLayer value="names">{places}</TideLayer>
        </div>
      </div>
      <div ref={ring} aria-hidden="true" className="tide-ring" />
    </div>
  );
}
