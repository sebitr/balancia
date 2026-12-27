"use client";

import { Component, createRef, type ReactNode } from "react";
import { shouldAnimate } from "./input-modality";

/**
 * Rows leaving a list and arriving in it.
 *
 * A row that is simply not there any more leaves the reader to work out which
 * one went, and a list that is suddenly one longer does not say where. So a
 * deleted row goes out sideways and the ones below close the gap, and one that
 * is added, or put back by an Undo, comes in while the others make room.
 *
 * Only that. Paging, sorting, filtering and somebody else's change swap the
 * rows at once, because the reader did not touch any one of them: it takes a
 * call to `leaveRow`, or a row that is the `arrived` one, for anything to
 * move. And the list decides nothing by moving. The rows are in the document
 * where they belong from the first frame, and what is animated is the way
 * there, in `translate` and `opacity`.
 *
 * What is in it says what it is: `data-row-id` on a row, and `data-row-group`
 * on whatever moves as one piece, which is a day with its heading, or a
 * table's footer. A day goes with its last row and comes with its first.
 */

/** How far a row goes sideways: enough to say so, and not a journey. */
const SLIDE = 12;
const LEAVE_MS = 150;
const ARRIVE_MS = 240;
const CLOSE_MS = 320;
/** `--ease-exit` and `--ease-enter`: a script cannot name a variable here. */
const EASE_EXIT = "cubic-bezier(0.4, 0, 1, 1)";
const EASE_ENTER = "cubic-bezier(0.16, 1, 0.3, 1)";
/** `motion-sheet`'s way out: what the drawer an entry was saved in takes. */
const SHEET_EXIT_MS = 260;

const lists = new Set<(id: string) => () => void>();

/**
 * Say that an entry is being deleted, as the request for it goes out and not
 * after: the row is on its way while the server answers, and nothing waits for
 * it. Call what this returns if the answer is no, and the row is back.
 */
export function leaveRow(id: string): () => void {
  const undo = [...lists].map((leave) => leave(id));
  return () => undo.forEach((stay) => stay());
}

interface Place {
  readonly element: HTMLElement;
  /** Within its group, or within the list if it is in none. */
  readonly top: number;
  readonly group: string | null;
}

interface Layout {
  readonly rows: ReadonlyMap<string, Place>;
  readonly groups: ReadonlyMap<string, Place>;
}

interface RowMotionProps {
  /** Which list this is, filters and order: another one is not animated to. */
  readonly list: string;
  /** The row the reader has just added or put back, once it is in the list. */
  readonly arrived: string | null;
  readonly className?: string;
  readonly children: ReactNode;
}

/**
 * A class, for `getSnapshotBeforeUpdate`: where the rows stand has to be read
 * at the last moment before they move, and only then. Read after every render
 * instead, for the next one to compare with, it would be a layout of the whole
 * list on every key typed into the search field, and still be wrong after the
 * window had been resized.
 */
export class RowMotion extends Component<
  RowMotionProps,
  unknown,
  Layout | null
> {
  private readonly container = createRef<HTMLDivElement>();
  private readonly leaving = new Map<string, Animation>();

  override componentDidMount() {
    lists.add(this.leave);
  }

  override componentWillUnmount() {
    lists.delete(this.leave);
  }

  override getSnapshotBeforeUpdate(previous: RowMotionProps): Layout | null {
    const { list, arrived } = this.props;
    const changing =
      this.leaving.size > 0 ||
      (arrived !== null && arrived !== previous.arrived);
    return changing && list === previous.list && this.container.current
      ? measure(this.container.current)
      : null;
  }

  override componentDidUpdate(
    _: RowMotionProps,
    __: unknown,
    before: Layout | null,
  ) {
    const container = this.container.current;
    if (!container) return;

    const gone = [...this.leaving.keys()].filter(
      (id) => !findRow(container, id),
    );
    for (const id of gone) {
      // What it was holding out of sight may still be here: a day it was the
      // last row of, which has been given another.
      this.leaving.get(id)?.cancel();
      this.leaving.delete(id);
    }
    if (!before) return;

    const { arrived } = this.props;
    const added = arrived !== null && !before.rows.has(arrived);
    if (!added && gone.length === 0) return;
    const after = measure(container);
    const newcomer = added ? after.rows.get(arrived) : undefined;
    if (newcomer) {
      // Every row fades in on its own when it is first drawn, after a delay
      // that grows down the list. This one has its own way in.
      for (const own of newcomer.element.getAnimations?.() ?? []) own.cancel();
    }
    if (!shouldAnimate()) return;
    if (!sameList(before, after, newcomer ? arrived : null, gone)) return;

    // Under a sheet that is still sliding away, nobody would see it. Radix
    // seals the page for exactly as long as one is there.
    const delay =
      document.body.style.pointerEvents === "none" ? SHEET_EXIT_MS : 0;

    const arrive = ({ element }: Place) =>
      play(
        element,
        { opacity: [0, 1], translate: [`-${SLIDE}px 0`, "0 0"] },
        { duration: ARRIVE_MS, delay, fill: "backwards", easing: EASE_ENTER },
      );
    const move = (from: Place | undefined, to: Place) => {
      if (!from || from.group !== to.group) return;
      // `offsetTop` is rounded, so a pixel is a row that has not moved.
      if (Math.abs(from.top - to.top) <= 1) return;
      play(
        to.element,
        { translate: [`0 ${from.top - to.top}px`, "0 0"] },
        {
          duration: CLOSE_MS,
          delay,
          fill: "backwards",
          easing: EASE_ENTER,
          // Added to a move still under way, so that a second deletion does
          // not make the rows jump to where the first would have left them.
          composite: "add",
        },
      );
    };

    for (const [id, place] of after.rows) {
      if (place !== newcomer) move(before.rows.get(id), place);
      // A day that was not there a moment ago arrives whole, below.
      else if (place.group === null || before.groups.has(place.group)) {
        arrive(place);
      }
    }
    for (const [key, place] of after.groups) {
      if (key === newcomer?.group && !before.groups.has(key)) arrive(place);
      else move(before.groups.get(key), place);
    }
  }

  private readonly leave = (id: string): (() => void) => {
    const container = this.container.current;
    const row = container && findRow(container, id);
    if (!row || !shouldAnimate()) return () => {};

    const day = row.closest<HTMLElement>("[data-row-group]");
    const others = [
      ...(day?.querySelectorAll<HTMLElement>("[data-row-id]") ?? []),
    ].some((other) => other !== row && !this.leaving.has(idOf(other)));
    const animation = play(
      day && !others ? day : row,
      { opacity: [1, 0], translate: ["0 0", `${SLIDE}px 0`] },
      // Held at the end, or it would be back until the server's list is here.
      { duration: LEAVE_MS, fill: "forwards", easing: EASE_EXIT },
    );
    if (!animation) return () => {};

    this.leaving.set(id, animation);
    return () => {
      if (this.leaving.get(id) !== animation) return;
      this.leaving.delete(id);
      animation.cancel();
    };
  };

  override render() {
    const { className, children } = this.props;
    return (
      <div
        ref={this.container}
        data-slot="row-motion"
        // Positioned, so that everything in it is measured from it.
        className={className ? `relative ${className}` : "relative"}
      >
        {children}
      </div>
    );
  }
}

const idOf = (row: HTMLElement) => row.dataset.rowId ?? "";

function findRow(container: HTMLElement, id: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(
    `[data-row-id="${CSS.escape(id)}"]`,
  );
}

function measure(container: HTMLElement): Layout {
  const groups = new Map<string, Place>();
  for (const element of container.querySelectorAll<HTMLElement>(
    "[data-row-group]",
  )) {
    const top = topWithin(element, container);
    groups.set(element.dataset.rowGroup ?? "", { element, top, group: null });
  }
  const rows = new Map<string, Place>();
  for (const element of container.querySelectorAll<HTMLElement>(
    "[data-row-id]",
  )) {
    const day = element.closest<HTMLElement>("[data-row-group]");
    const top = topWithin(element, day ?? container);
    const group = day?.dataset.rowGroup ?? null;
    rows.set(idOf(element), { element, top, group });
  }
  return { rows, groups };
}

/**
 * How far down `element` is laid out in `frame`. From the layout and not from
 * what is painted, which has the page's scroll in it and any move under way.
 */
function topWithin(element: HTMLElement, frame: HTMLElement): number {
  let top = 0;
  let at: Element | null = element;
  while (at instanceof HTMLElement && at !== frame && frame.contains(at)) {
    top += at.offsetTop;
    at = at.offsetParent;
  }
  // `frame` is not always an offset parent. Past it, the sum is from the one
  // they share, and what is above `frame` comes off again.
  return at === frame ? top : top - (frame.offsetTop ?? 0);
}

/**
 * Whether this is still the list it was, but for the rows that came and went.
 *
 * The end of it may differ. A refresh hands back the first page, so a row
 * more at the top pushes the last one off it, a row fewer lets one more on,
 * and pages the reader had scrolled in are gone. Anything else is another
 * list, and rows flying past each other to become it would explain nothing.
 */
function sameList(
  before: Layout,
  after: Layout,
  arrived: string | null,
  gone: readonly string[],
): boolean {
  const old = [...before.rows.keys()].filter((id) => !gone.includes(id));
  const now = [...after.rows.keys()].filter((id) => id !== arrived);
  const kept = Math.min(old.length, now.length);
  return (
    now.length - kept <= gone.length &&
    old.slice(0, kept).every((id, index) => id === now[index])
  );
}

function play(
  element: HTMLElement,
  frames: PropertyIndexedKeyframes,
  options: KeyframeAnimationOptions,
): Animation | null {
  return typeof element.animate === "function"
    ? element.animate(frames, options)
    : null;
}
