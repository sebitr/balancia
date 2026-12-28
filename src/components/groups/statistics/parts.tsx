"use client";

import { type ReactNode } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { PUSH } from "@/components/motion/transitions";
import { Amount } from "@/components/money/amount";
import { cn } from "@/lib/utils";

/** Every card on the page: one surface, one hairline, one radius. */
export const CARD =
  "flex min-w-0 flex-col rounded-xl bg-card p-4 shadow-[0_0_0_1px_var(--border)] lg:p-5";

/** A card's own title. The page's name is the heading above it. */
export const CARD_TITLE = "text-base font-medium";

export const FOCUS =
  "rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

export function Chevron({ className }: { className?: string }) {
  return (
    <ChevronRight
      aria-hidden="true"
      className={cn("size-3.5 shrink-0 text-muted-foreground", className)}
    />
  );
}

/** A line of text that opens something, with the chevron that says so. */
export function TextLink({
  href,
  className,
  children,
}: {
  href: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Link
      href={href}
      transitionTypes={PUSH}
      className={cn(
        "inline-flex min-h-11 items-center gap-1 text-sm font-medium hover:underline lg:min-h-8",
        FOCUS,
        className,
      )}
    >
      {children}
      <Chevron />
    </Link>
  );
}

/**
 * A figure the rows above it add up to, over the double rule a ledger closes
 * with.
 */
export function RuledTotal({
  minorUnits,
  currency,
  className,
}: {
  minorUnits: string;
  currency: string;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "border-b-4 border-double border-foreground pb-0.5 whitespace-nowrap",
        className,
      )}
    >
      <Amount minorUnits={minorUnits} currency={currency} />
    </span>
  );
}

/** One named figure. Belongs directly inside a `<dl>`. */
export function Fact({
  label,
  minorUnits,
  currency,
  href,
}: {
  label: string;
  minorUnits: string;
  currency: string;
  /** The entries it is made of, when a list can show exactly those. */
  href?: string;
}) {
  const amount = (
    <Amount
      minorUnits={minorUnits}
      currency={currency}
      className="font-semibold whitespace-nowrap"
    />
  );
  return (
    <div className="flex min-w-0 flex-col">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="flex min-h-7 items-center text-sm">
        {href ? (
          <Link
            href={href}
            transitionTypes={PUSH}
            className={cn(
              "tap-target inline-flex items-center gap-1 hover:underline",
              FOCUS,
            )}
          >
            <span className="sr-only">{label}, </span>
            {amount}
            <Chevron />
          </Link>
        ) : (
          amount
        )}
      </dd>
    </div>
  );
}
