"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import type { PropsOf } from "@/components/ui/props-of";
import { useOpeningFocus, type OpenOn } from "@/components/ui/opening-focus";
import { useKeyboardInset } from "@/components/ui/use-keyboard-inset";
import { DIALOG_WIDTH, type DialogSize } from "@/components/ui/dialog-size";
import { XIcon } from "lucide-react";

/** Page left showing around a dialog the keyboard has pushed up. */
const HEADROOM = 16;

function Dialog({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root {...props} />;
}

function DialogTrigger({ ...props }: PropsOf<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogPortal({ ...props }: PropsOf<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogClose({ ...props }: PropsOf<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

/**
 * Inert once closed, and drawn over a dialog as well as over a page, both for
 * the reasons spelled out in `alert-dialog.tsx`.
 */
function DialogOverlay({
  className,
  ...props
}: PropsOf<typeof DialogPrimitive.Backdrop>) {
  return (
    <DialogPrimitive.Backdrop
      data-slot="dialog-overlay"
      forceRender
      className={cn(
        "fixed inset-0 isolate z-50 motion-backdrop bg-black/10 supports-backdrop-filter:backdrop-blur-xs data-closed:pointer-events-none!",
        className,
      )}
      {...props}
    />
  );
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  size = "sm",
  openOn,
  style,
  ...props
}: PropsOf<typeof DialogPrimitive.Popup> & {
  showCloseButton?: boolean;
  /**
   * How wide it may grow, by what it holds — see `dialog-size.ts`. `sm`, a
   * question and its answer, unless it says otherwise.
   */
  size?: DialogSize;
  /** Where the focus goes as it opens; its first control, unless said. */
  openOn?: OpenOn;
}) {
  /**
   * A dialog centres itself in the room the keyboard has left.
   *
   * `top-1/2` centres in the *layout* viewport, and a phone keyboard does not
   * shorten that — it slides over it. So the dialog that asks for a
   * settlement's amount, date and note put all three, and the button that
   * submits them, behind the keyboard as soon as the first field took focus.
   * Re-centring on what the visual viewport has left is what a native sheet
   * does, and what `SheetContent` already does one file over.
   *
   * The height cap comes with it, keyboard or not: without one, a dialog
   * taller than the screen grows off both edges at once and nothing scrolls,
   * because nothing has overflowed.
   */
  const keyboard = useKeyboardInset();
  const { surfaceRef, initialFocus } = useOpeningFocus(openOn);
  // The close button's name, in the reader's language — see `SheetContent`.
  const tCommon = useTranslations("common");

  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Popup
        ref={surfaceRef}
        data-slot="dialog-content"
        initialFocus={initialFocus}
        className={cn(
          "fixed top-1/2 left-1/2 z-50 grid w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 motion-dialog gap-4 overflow-y-auto overscroll-contain rounded-xl bg-popover p-4 text-sm text-popover-foreground ring-1 ring-foreground/10 outline-none",
          DIALOG_WIDTH[size],
          className,
        )}
        style={{
          top: `calc(50dvh - ${keyboard / 2}px)`,
          maxHeight: `calc(100dvh - ${keyboard + HEADROOM * 2}px)`,
          ...style,
        }}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            render={
              <Button
                variant="ghost"
                className="absolute top-2 right-2"
                size="icon-sm"
              />
            }
          >
            <XIcon />
            <span className="sr-only">{tCommon("close")}</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Popup>
    </DialogPortal>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-2", className)}
      {...props}
    />
  );
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean;
}) {
  const tCommon = useTranslations("common");

  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "-mx-4 -mb-4 flex flex-col-reverse gap-2 rounded-b-xl border-t bg-muted/50 p-4 sm:flex-row sm:justify-end",
        className,
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close render={<Button variant="outline" />}>
          {tCommon("close")}
        </DialogPrimitive.Close>
      )}
    </div>
  );
}

function DialogTitle({
  className,
  ...props
}: PropsOf<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(
        "font-heading text-base leading-none font-medium",
        className,
      )}
      {...props}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: PropsOf<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        "text-sm text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className,
      )}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
};
