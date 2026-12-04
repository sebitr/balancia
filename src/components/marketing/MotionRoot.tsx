"use client";

import type { ReactNode } from "react";
import { LazyMotion, MotionConfig, domAnimation } from "motion/react";

/**
 * What the homepage's moving parts share: the small feature set (no layout
 * animations, which is two thirds of the library), and the reader's own
 * setting for reduced motion, honoured by every `m` element under it.
 */
export function MotionRoot({ children }: { children: ReactNode }) {
  return (
    <LazyMotion features={domAnimation}>
      <MotionConfig reducedMotion="user">{children}</MotionConfig>
    </LazyMotion>
  );
}
