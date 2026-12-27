"use client";

import * as React from "react";

import { cn } from "@/lib/utils";

function Label({
  className,
  onMouseDown,
  ...props
}: React.ComponentProps<"label">) {
  return (
    <label
      data-slot="label"
      onMouseDown={(event) => {
        onMouseDown?.(event);
        // Two quick taps on a label are two presses of what it names. The
        // browser would take them for a double click and select the word.
        const control = (event.target as Element).closest(
          "button, input, select, textarea",
        );
        if (!control && event.detail > 1) event.preventDefault();
      }}
      className={cn(
        "flex items-center gap-2 text-sm leading-none font-medium select-none group-data-[disabled=true]:pointer-events-none group-data-[disabled=true]:opacity-50 peer-disabled:cursor-not-allowed peer-disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

export { Label };
