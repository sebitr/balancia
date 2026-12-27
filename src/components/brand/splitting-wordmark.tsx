"use client";

import { useEffect, useRef, useState } from "react";
import { BalanciaMark, Wordmark } from "@/components/brand/wordmark";

/**
 * The last share starts 140ms late and runs for 1000ms. Clearing the flag any
 * earlier cuts it off while it is still fading, and it blinks out.
 */
const SPLIT_MS = 1150;

/**
 * Whether the mark is splitting now, and where to hang the listener.
 *
 * It listens on the link the mark stands in and not on the mark: a link grown
 * to a finger's size (`tap-target`) lies over everything in it, so the pointer
 * never comes over the mark itself.
 */
function useSplitting() {
  const ref = useRef<HTMLSpanElement>(null);
  const [splitting, setSplitting] = useState(false);

  useEffect(() => {
    const mark = ref.current;
    if (!mark) return;
    const target = mark.closest<HTMLElement>("a, button") ?? mark;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const start = (event: PointerEvent) => {
      if (event.pointerType === "touch" || timer) return;
      setSplitting(true);
      timer = setTimeout(() => {
        timer = null;
        setSplitting(false);
      }, SPLIT_MS);
    };
    target.addEventListener("pointerenter", start);
    return () => {
      target.removeEventListener("pointerenter", start);
      if (timer) clearTimeout(timer);
    };
  }, []);

  return { ref, "data-splitting": splitting || undefined };
}

/**
 * The wordmark, which splits the bill when a pointer comes over it: the dot
 * shrinks away, three shares fall past the rule into the pan, the pan dips to
 * catch them and the dot re-forms. The product in one second.
 *
 * It runs once per hover-in and always to the end — leaving early does not cut
 * it short, and coming back while it runs does not restart it. Only a mouse or
 * a pen starts it: a tap on a phone is a navigation, and the animation would
 * be playing on the page being left. The keyframes are in `globals.css`,
 * under `prefers-reduced-motion: no-preference`, so a reader who asked for
 * less motion sees the mark hold still.
 */
export function SplittingWordmark(
  props: Omit<React.ComponentProps<typeof Wordmark>, "shares">,
) {
  return <Wordmark {...props} shares {...useSplitting()} />;
}

/** The mark alone, doing the same. */
export function SplittingMark({ className }: { className?: string }) {
  return (
    <span className="flex shrink-0" {...useSplitting()}>
      <BalanciaMark className={className} shares />
    </span>
  );
}
