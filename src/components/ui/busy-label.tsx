"use client";

import { useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { shouldAnimate } from "@/components/motion/input-modality";
import { cn } from "@/lib/utils";

/**
 * What a button says, at rest and while it works.
 *
 * Busy, a spinner takes the icon's place, or stands before the words when there
 * was none, and `busyLabel` takes theirs where the action has a better word for
 * it ("Saving…"). The two trade places through a touch of blur, so the eye sees
 * one button change its mind rather than one thing vanish and another appear.
 *
 * Nothing plays on the first render, from the keyboard or under reduced motion.
 */
export function BusyLabel({
  busy,
  icon,
  busyLabel,
  spinnerClassName,
  children,
}: {
  busy: boolean;
  /** Drawn before the words at rest; the spinner stands in for it. */
  icon?: ReactNode;
  busyLabel?: ReactNode;
  /** A size, for a button that is not `Button` and does not size its icons. */
  spinnerClassName?: string;
  /** The words, where the button has any beside its icon. */
  children?: ReactNode;
}) {
  const [shown, setShown] = useState(busy);
  const [swap, setSwap] = useState(false);

  // Decided at the change itself: a keyframe cannot be called off afterwards.
  if (busy !== shown) {
    setShown(busy);
    setSwap(shouldAnimate());
  }

  return (
    <span
      key={busy ? "busy" : "rest"}
      data-slot="busy-label"
      className={cn(
        "inline-flex min-w-0 items-center justify-center gap-[inherit]",
        swap && "motion-swap",
      )}
    >
      {busy ? (
        <Loader2
          aria-hidden="true"
          className={cn("animate-spin", spinnerClassName)}
        />
      ) : (
        icon
      )}
      {busy ? (busyLabel ?? children) : children}
    </span>
  );
}
