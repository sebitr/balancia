"use client";

import { useEffect, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * The phone's way in, kept within reach on a long page.
 *
 * It is on screen only between the two places that already offer the same
 * button — after the hero's has scrolled away and before the closing section
 * arrives — so there are never two "Create your account" in view at once. Until
 * a script has looked, it is hidden, and hidden means out of the tab order and
 * out of the accessibility tree, not merely transparent.
 */
export function MobileCtaBar({
  heroId,
  closingId,
  children,
}: {
  heroId: string;
  closingId: string;
  children: ReactNode;
}) {
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const hero = document.getElementById(heroId);
    const closing = document.getElementById(closingId);
    if (!hero || typeof IntersectionObserver === "undefined") return;

    const update = () => {
      const heroBox = hero.getBoundingClientRect();
      const heroGone = heroBox.bottom < 0;
      const closingReached = closing
        ? closing.getBoundingClientRect().top < window.innerHeight
        : false;
      setShown(heroGone && !closingReached);
    };
    const observer = new IntersectionObserver(update, {
      threshold: [0, 1],
    });
    observer.observe(hero);
    if (closing) observer.observe(closing);
    return () => observer.disconnect();
  }, [heroId, closingId]);

  return (
    <div
      inert={!shown}
      className={cn(
        "fixed inset-x-0 bottom-0 z-40 flex gap-2.5 border-t border-white/12 bg-marketing-plum/96 px-4 pt-2.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] transition-[opacity,transform] duration-300 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none md:hidden",
        shown ? "translate-y-0 opacity-100" : "translate-y-full opacity-0",
      )}
    >
      {children}
    </div>
  );
}
