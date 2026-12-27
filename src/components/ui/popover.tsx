"use client";

import * as React from "react";
import { Popover as PopoverPrimitive } from "@base-ui/react/popover";

import { cn } from "@/lib/utils";
import type { PropsOf } from "@/components/ui/props-of";
import { useOpeningFocus, type OpenOn } from "@/components/ui/opening-focus";

function Popover({
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Root>) {
  return <PopoverPrimitive.Root {...props} />;
}

function PopoverTrigger({
  ...props
}: PropsOf<typeof PopoverPrimitive.Trigger>) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />;
}

function PopoverContent({
  className,
  align = "center",
  alignOffset,
  side,
  sideOffset = 4,
  collisionPadding = 0,
  anchor,
  openOn,
  ...props
}: Omit<PropsOf<typeof PopoverPrimitive.Popup>, "ref"> &
  Pick<
    React.ComponentProps<typeof PopoverPrimitive.Positioner>,
    | "align"
    | "alignOffset"
    | "side"
    | "sideOffset"
    | "collisionPadding"
    /** What it hangs from, where that is not its trigger. */
    | "anchor"
  > & {
    /** Where the focus goes as it opens; its first control, unless said. */
    openOn?: OpenOn;
  }) {
  const { surfaceRef, initialFocus } = useOpeningFocus(openOn);

  return (
    // The layer is the portal's, so that what a modal popover lays over the
    // page to catch a press outside it lies over a sticky header too.
    <PopoverPrimitive.Portal className="relative z-50">
      <PopoverPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        // Above or below, never beside: these are as wide as a phone has room
        // for, and a tall one scrolls inside `--available-height` instead.
        collisionAvoidance={{ fallbackAxisSide: "none" }}
        anchor={anchor}
        // With the trigger, not with the page: half of these hang from
        // something in a sheet, which does not move when the page does.
        positionMethod="fixed"
      >
        <PopoverPrimitive.Popup
          ref={surfaceRef}
          data-slot="popover-content"
          initialFocus={initialFocus}
          className={cn(
            "flex w-72 origin-(--transform-origin) motion-popup flex-col gap-2.5 rounded-lg bg-popover p-2.5 text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-hidden",
            className,
          )}
          {...props}
        />
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  );
}

function PopoverHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="popover-header"
      className={cn("flex flex-col gap-0.5 text-sm", className)}
      {...props}
    />
  );
}

function PopoverTitle({ className, ...props }: React.ComponentProps<"h2">) {
  return (
    <div
      data-slot="popover-title"
      className={cn("font-medium", className)}
      {...props}
    />
  );
}

function PopoverDescription({
  className,
  ...props
}: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="popover-description"
      className={cn("text-muted-foreground", className)}
      {...props}
    />
  );
}

export {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
};
