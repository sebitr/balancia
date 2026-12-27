"use client";

import * as React from "react";
import { Separator as SeparatorPrimitive } from "@base-ui/react/separator";

import { cn } from "@/lib/utils";
import type { PropsOf } from "@/components/ui/props-of";

function Separator({
  className,
  orientation = "horizontal",
  decorative = true,
  ...props
}: PropsOf<typeof SeparatorPrimitive> & {
  /** A line and nothing more, which is not worth a word read aloud. */
  decorative?: boolean;
}) {
  return (
    <SeparatorPrimitive
      data-slot="separator"
      orientation={orientation}
      {...(decorative ? { role: "none", "aria-orientation": undefined } : null)}
      className={cn(
        "shrink-0 bg-border data-horizontal:h-px data-horizontal:w-full data-vertical:w-px data-vertical:self-stretch",
        className,
      )}
      {...props}
    />
  );
}

export { Separator };
