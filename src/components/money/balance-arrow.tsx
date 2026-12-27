import { ArrowDownLeft, ArrowUpRight, Minus } from "lucide-react";
import type { BalanceTone } from "@/components/money/balance-tone";
import { cn } from "@/lib/utils";

/** In comes to whoever the line is about, out goes from them. */
const GLYPH = {
  positive: ArrowDownLeft,
  negative: ArrowUpRight,
  neutral: Minus,
} as const;

/**
 * The direction of a balance, drawn. Picked by tone, so "Ada gets back" takes
 * the same arrow as "you get back". Hidden from assistive technology: the word
 * beside the figure is what says it, and every caller has to supply one.
 */
export function BalanceArrow({
  tone,
  className,
}: {
  tone: BalanceTone;
  className?: string;
}) {
  const Glyph = GLYPH[tone];
  return (
    <Glyph aria-hidden="true" className={cn("size-4 shrink-0", className)} />
  );
}
