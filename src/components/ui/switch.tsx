"use client";

import * as React from "react";
import { Switch as SwitchPrimitive } from "@base-ui/react/switch";

import { cn } from "@/lib/utils";
import type { PropsOf } from "@/components/ui/props-of";

/**
 * The hit area reaches 44px tall below `md` (18px box + 2×14px) and 34px at
 * the desk, where a pointer needs less; the box itself never changes.
 *
 * `lg` is the settings size.
 *
 * A switch inside a form row sits beside a label that names it, and `default`
 * is scaled to that. A settings row *is* the control — the label is the row's
 * subject rather than a caption on a field — and it is the only thing on the
 * right of a 44px row, so it is drawn at the size the design gives it there
 * rather than borrowed from a form.
 */
function Switch({
  className,
  size = "default",
  ...props
}: PropsOf<typeof SwitchPrimitive.Root> & {
  size?: "sm" | "default" | "lg";
}) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      data-size={size}
      // A real button, for the reasons in `checkbox.tsx`.
      nativeButton
      render={<button />}
      className={cn(
        "peer group/switch relative inline-flex shrink-0 items-center rounded-full border border-transparent transition-colors outline-none after:absolute after:-inset-x-3 after:-inset-y-3.5 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 data-[size=default]:h-[18.4px] data-[size=default]:w-[32px] data-[size=lg]:h-[23px] data-[size=lg]:w-[38px] data-[size=sm]:h-[14px] data-[size=sm]:w-[24px] md:after:-inset-y-2 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 data-checked:bg-primary data-unchecked:bg-input dark:data-unchecked:bg-input/80 data-disabled:cursor-not-allowed data-disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block rounded-full bg-background ring-0 motion-settle group-data-[size=default]/switch:size-4 group-data-[size=lg]/switch:size-[19px] group-data-[size=sm]/switch:size-3 group-data-[size=default]/switch:data-checked:translate-x-[calc(100%-2px)] group-data-[size=lg]/switch:data-checked:translate-x-[calc(100%-2px)] group-data-[size=sm]/switch:data-checked:translate-x-[calc(100%-2px)] dark:data-checked:bg-primary-foreground group-data-[size=default]/switch:data-unchecked:translate-x-0 group-data-[size=lg]/switch:data-unchecked:translate-x-0 group-data-[size=sm]/switch:data-unchecked:translate-x-0 dark:data-unchecked:bg-foreground"
      />
    </SwitchPrimitive.Root>
  );
}

export { Switch };
