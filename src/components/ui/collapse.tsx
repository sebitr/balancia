"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

/**
 * A part of the page that opens to the height of what it holds, in place of
 * `{open && <Content />}`.
 *
 * It has no trigger. Whatever already toggles `open` keeps its `aria-expanded`
 * and points `aria-controls` at `id`, which names a box that is in the document
 * whether or not there is anything in it.
 *
 * The movement is `motion-collapse` in `globals.css`: a grid row from `0fr` to
 * `1fr`, which is the content's own height without anybody measuring it. What is
 * here is what a stylesheet cannot do: keep the content until the way out is
 * over and drop it then, make it unreachable from the first moment of closing,
 * and clip it only while it moves, since a clip that stayed would cut the focus
 * ring off whatever sits at the edge.
 *
 * Padding belongs on the content, not around this: a closed section takes no
 * room at all, and a `gap` in the parent would still be there.
 */
export function Collapse({
  open,
  id,
  keepMounted = false,
  children,
}: {
  open: boolean;
  /** For the trigger's `aria-controls`. */
  id?: string;
  /** Keep the content in the document while closed, inert. */
  keepMounted?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Where it last came to rest. Any other `open` means it is on its way.
  const [rest, setRest] = useState(open);
  const moving = rest !== open;

  useLayoutEffect(() => {
    if (!moving) return;
    let overtaken = false;
    /*
     * Asked of the browser rather than timed. Under reduced motion, from the
     * keyboard, or in a part of the page that is not drawn, there is no
     * transition to wait for, and one that never started never says it ended.
     */
    const transitions = ref.current?.getAnimations?.() ?? [];
    if (transitions.length === 0) {
      setRest(open);
      return;
    }
    void Promise.allSettled(transitions.map((each) => each.finished)).then(
      () => {
        if (!overtaken) setRest(open);
      },
    );
    return () => {
      overtaken = true;
    };
  }, [moving, open]);

  return (
    <div
      ref={ref}
      data-slot="collapse"
      data-state={open ? "open" : "closed"}
      className="motion-collapse"
    >
      <div
        id={id}
        data-slot="collapse-body"
        data-clipped={moving || !open || undefined}
        inert={!open}
      >
        {(open || moving || keepMounted) && children}
      </div>
    </div>
  );
}
