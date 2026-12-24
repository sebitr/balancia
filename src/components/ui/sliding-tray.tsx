"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type Ref,
} from "react";
import { shouldAnimate } from "@/components/motion/input-modality";
import { cn } from "@/lib/utils";

/**
 * A segmented tray with one highlight, which travels between its choices.
 *
 * Each choice switching its own ground on and off says that two things
 * happened, one light out and another on. One highlight that moves says what
 * did happen: the choice went from here to there.
 *
 * The choice carries `data-chosen` and paints itself as it always would. Once
 * the tray has been measured it is `data-sliding`, and `globals.css` takes the
 * choice's own ground away in favour of the highlight behind it, which is
 * dressed by `highlightClassName` to match. That order is what the server
 * draws, what a window without JavaScript keeps, and why nothing blinks at
 * hydration.
 */
export function SlidingTray({
  as = "div",
  highlightClassName,
  className,
  children,
  ...props
}: Omit<ComponentProps<"div">, "ref"> & {
  /** A list, where the choices are places and each is an item of it. */
  as?: "div" | "ul";
  /** The ground a choice paints itself: its radius, fill and shadow. */
  highlightClassName: string;
}) {
  const trayRef = useRef<HTMLElement>(null);
  const highlightRef = useRef<HTMLElement>(null);
  const [box, setBox] = useState<Box | null>(null);
  const latest = useRef<Box | null>(null);
  /** Where the highlight was painted when the choice moved, flight and all. */
  const departure = useRef<DOMRect | null>(null);
  const flight = useRef<Animation | null>(null);

  const measure = useCallback((travel: boolean) => {
    const tray = trayRef.current;
    const chosen = tray?.querySelector<HTMLElement>("[data-chosen]");
    const next = tray && chosen ? boxWithin(tray, chosen) : null;
    if (same(latest.current, next)) return;
    departure.current =
      travel && next && highlightRef.current && shouldAnimate()
        ? highlightRef.current.getBoundingClientRect()
        : null;
    latest.current = next;
    setBox(next);
  }, []);

  // On every commit rather than when the choice changes: a label in another
  // language or a choice that has gone moves the chosen one too. The steady
  // state is one read and no update.
  useLayoutEffect(() => measure(true));

  // The new place is in the document and not yet on the screen.
  useLayoutEffect(() => {
    const from = departure.current;
    departure.current = null;
    const highlight = highlightRef.current;
    if (!from || !highlight || typeof highlight.animate !== "function") return;
    flight.current?.cancel();
    const to = highlight.getBoundingClientRect();
    if (!from.width || !to.width || !from.height || !to.height) return;
    // Laid out where it is going and thrown back to where it was, so all that
    // is animated is `transform`, which stays smooth while a page is loading.
    flight.current = highlight.animate(
      [
        {
          transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`,
        },
        { transform: "none" },
      ],
      { duration: 260, easing: "cubic-bezier(0.32, 0.72, 0, 1)" },
    );
  }, [box]);

  useEffect(() => () => flight.current?.cancel(), []);

  // A window resized or a tray shown again moves everything at once, and the
  // highlight goes with it rather than after it.
  useEffect(() => {
    const tray = trayRef.current;
    if (!tray || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => measure(false));
    observer.observe(tray);
    return () => observer.disconnect();
  }, [measure]);

  // The highlight of a list is an item of it, or the list is not a list.
  const Tray = as as "div";
  const Highlight = (as === "ul" ? "li" : "span") as "span";

  return (
    <Tray
      {...props}
      ref={trayRef as Ref<HTMLDivElement>}
      data-sliding={box ? "" : undefined}
      className={cn("relative isolate", className)}
    >
      {box && (
        <Highlight
          ref={highlightRef as Ref<HTMLSpanElement>}
          role="presentation"
          aria-hidden="true"
          data-slot="tray-highlight"
          className={cn(
            "pointer-events-none absolute top-0 left-0 -z-10 origin-top-left",
            highlightClassName,
          )}
          style={{
            translate: `${box.left}px ${box.top}px`,
            width: box.width,
            height: box.height,
          }}
        />
      )}
      {children}
    </Tray>
  );
}

interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Where `chosen` sits in `tray`, in the tray's own pixels; null when it is not
 * drawn. Divided by the tray's scale, because a dialog still growing into place
 * paints everything in it four percent small.
 */
function boxWithin(tray: HTMLElement, chosen: HTMLElement): Box | null {
  const frame = tray.getBoundingClientRect();
  const painted = chosen.getBoundingClientRect();
  if (!frame.width || !painted.width) return null;
  const scale = tray.offsetWidth ? tray.offsetWidth / frame.width : 1;
  return {
    left: (painted.left - frame.left) * scale - tray.clientLeft,
    top: (painted.top - frame.top) * scale - tray.clientTop,
    width: painted.width * scale,
    height: painted.height * scale,
  };
}

/** The same to within a sub-pixel, or a scaled measurement never settles. */
function same(a: Box | null, b: Box | null): boolean {
  if (a === null || b === null) return a === b;
  return (["left", "top", "width", "height"] as const).every(
    (side) => Math.abs(a[side] - b[side]) < 0.25,
  );
}
