"use client";

import { useId, useState, type ReactNode } from "react";
import { Collapse } from "@/components/ui/collapse";

/**
 * A line of the history that stands for several, and opens to them.
 *
 * Only the opening is here. The line and what is under it are drawn on the
 * server, like the rest of the feed, and handed in; the chevron on the line
 * turns by the `data-open` this sets.
 */
export function FoldedRun({
  spoken,
  summary,
  rowClassName,
  buttonClassName,
  children,
}: {
  /** The line as one sentence: the button's name. */
  spoken: string;
  /** The line as it is drawn, hidden from a screen reader. */
  summary: ReactNode;
  rowClassName: string;
  buttonClassName: string;
  /** The edits it stands for. */
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <li data-open={open || undefined} className="group/run">
      <div className={rowClassName}>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
          className={buttonClassName}
        >
          <span className="sr-only">{spoken}</span>
        </button>
        {summary}
      </div>
      <Collapse id={id} open={open}>
        {children}
      </Collapse>
    </li>
  );
}
