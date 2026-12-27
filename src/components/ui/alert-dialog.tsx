"use client";

import * as React from "react";
import { AlertDialog as AlertDialogPrimitive } from "@base-ui/react/alert-dialog";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import type { PropsOf } from "@/components/ui/props-of";
import {
  openOnCancel,
  useOpeningFocus,
  type OpenOn,
} from "@/components/ui/opening-focus";
import { useKeyboardInset } from "@/components/ui/use-keyboard-inset";

/** Page left showing around a dialog the keyboard has pushed up. */
const HEADROOM = 16;

function AlertDialog({
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Root>) {
  return <AlertDialogPrimitive.Root {...props} />;
}

function AlertDialogTrigger({
  ...props
}: PropsOf<typeof AlertDialogPrimitive.Trigger>) {
  return (
    <AlertDialogPrimitive.Trigger data-slot="alert-dialog-trigger" {...props} />
  );
}

function AlertDialogPortal({
  ...props
}: PropsOf<typeof AlertDialogPrimitive.Portal>) {
  return (
    <AlertDialogPrimitive.Portal data-slot="alert-dialog-portal" {...props} />
  );
}

/**
 * The scrim behind a dialog — and nothing once the dialog is closed.
 *
 * The `!` is the whole of it. A scrim stays mounted while it fades out, and it
 * is still `fixed inset-0` while it does, so without this it takes the click
 * made just after the dialog was answered. That is a hundred milliseconds when
 * all goes well, and there was once a way for it not to: a scrim nested inside
 * an open sheet could miss the end of its own fade and stay for good.
 *
 * Ten percent black over a sheet that is already dimmed is invisible, so what
 * the reader got was not a covered screen but a dead one — the dictate consent
 * dialog was answered once and nothing on the form responded again until the
 * page was reloaded.
 *
 * A closed overlay has no business receiving input whether it lingers for a
 * hundred milliseconds or forever.
 *
 * `forceRender`, because Base UI draws no scrim for a dialog opened from
 * inside another. Here the second one dims the first: the entry sheet behind
 * "Delete this?" is the thing being asked about, and it steps back.
 */
function AlertDialogOverlay({
  className,
  ...props
}: PropsOf<typeof AlertDialogPrimitive.Backdrop>) {
  return (
    <AlertDialogPrimitive.Backdrop
      data-slot="alert-dialog-overlay"
      forceRender
      className={cn(
        "fixed inset-0 z-50 motion-backdrop bg-black/10 supports-backdrop-filter:backdrop-blur-xs data-closed:pointer-events-none!",
        className,
      )}
      {...props}
    />
  );
}

function AlertDialogContent({
  className,
  size = "default",
  openOn = openOnCancel,
  style,
  ...props
}: PropsOf<typeof AlertDialogPrimitive.Popup> & {
  size?: "default" | "sm";
  /** Where the focus goes as it opens; the way out, unless said. */
  openOn?: OpenOn;
}) {
  /**
   * Centred in the room the keyboard has left, for the same reason
   * `DialogContent` is: two of these ask you to type before they will act —
   * the group name that confirms a deletion, the label on a new passkey — and
   * `top-1/2` centres in a layout viewport the keyboard slides over rather
   * than shortens.
   */
  const keyboard = useKeyboardInset();
  const { surfaceRef, initialFocus } = useOpeningFocus(openOn);

  return (
    <AlertDialogPortal>
      <AlertDialogOverlay />
      <AlertDialogPrimitive.Popup
        ref={surfaceRef}
        data-slot="alert-dialog-content"
        initialFocus={initialFocus}
        data-size={size}
        className={cn(
          "group/alert-dialog-content fixed top-1/2 left-1/2 z-50 grid w-full -translate-x-1/2 -translate-y-1/2 motion-dialog gap-4 overflow-y-auto overscroll-contain rounded-xl bg-popover p-4 text-popover-foreground ring-1 ring-foreground/10 outline-none data-[size=default]:max-w-xs data-[size=sm]:max-w-xs data-[size=default]:sm:max-w-sm",
          className,
        )}
        style={{
          top: `calc(50dvh - ${keyboard / 2}px)`,
          maxHeight: `calc(100dvh - ${keyboard + HEADROOM * 2}px)`,
          ...style,
        }}
        {...props}
      />
    </AlertDialogPortal>
  );
}

function AlertDialogHeader({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-dialog-header"
      className={cn(
        "grid grid-rows-[auto_1fr] place-items-center gap-1.5 text-center has-data-[slot=alert-dialog-media]:grid-rows-[auto_auto_1fr] has-data-[slot=alert-dialog-media]:gap-x-4 sm:group-data-[size=default]/alert-dialog-content:place-items-start sm:group-data-[size=default]/alert-dialog-content:text-left sm:group-data-[size=default]/alert-dialog-content:has-data-[slot=alert-dialog-media]:grid-rows-[auto_1fr]",
        className,
      )}
      {...props}
    />
  );
}

function AlertDialogFooter({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-dialog-footer"
      className={cn(
        "-mx-4 -mb-4 flex flex-col-reverse gap-2 rounded-b-xl border-t bg-muted/50 p-4 group-data-[size=sm]/alert-dialog-content:grid group-data-[size=sm]/alert-dialog-content:grid-cols-2 sm:flex-row sm:justify-end",
        className,
      )}
      {...props}
    />
  );
}

function AlertDialogMedia({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-dialog-media"
      className={cn(
        "mb-2 inline-flex size-10 items-center justify-center rounded-md bg-muted sm:group-data-[size=default]/alert-dialog-content:row-span-2 *:[svg:not([class*='size-'])]:size-6",
        className,
      )}
      {...props}
    />
  );
}

function AlertDialogTitle({
  className,
  ...props
}: PropsOf<typeof AlertDialogPrimitive.Title>) {
  return (
    <AlertDialogPrimitive.Title
      data-slot="alert-dialog-title"
      className={cn(
        "font-heading text-base font-medium sm:group-data-[size=default]/alert-dialog-content:group-has-data-[slot=alert-dialog-media]/alert-dialog-content:col-start-2",
        className,
      )}
      {...props}
    />
  );
}

function AlertDialogDescription({
  className,
  ...props
}: PropsOf<typeof AlertDialogPrimitive.Description>) {
  return (
    <AlertDialogPrimitive.Description
      data-slot="alert-dialog-description"
      className={cn(
        "text-sm text-balance text-muted-foreground md:text-pretty *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className,
      )}
      {...props}
    />
  );
}

/**
 * Goes ahead, and closes the dialog.
 *
 * Unless the handler calls `event.preventDefault()`, which keeps it open: the
 * ones that wait on the server do, so that a refusal has a dialog to come back
 * to, and close it themselves once the answer is yes.
 */
function AlertDialogAction({
  variant = "default",
  size = "default",
  onClick,
  ...props
}: PropsOf<typeof AlertDialogPrimitive.Close> &
  Pick<React.ComponentProps<typeof Button>, "variant" | "size">) {
  return (
    <AlertDialogPrimitive.Close
      data-slot="alert-dialog-action"
      render={<Button variant={variant} size={size} />}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented) event.preventBaseUIHandler();
      }}
      {...props}
    />
  );
}

function AlertDialogCancel({
  variant = "outline",
  size = "default",
  ...props
}: PropsOf<typeof AlertDialogPrimitive.Close> &
  Pick<React.ComponentProps<typeof Button>, "variant" | "size">) {
  return (
    <AlertDialogPrimitive.Close
      data-slot="alert-dialog-cancel"
      render={<Button variant={variant} size={size} />}
      {...props}
    />
  );
}

export {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogTitle,
  AlertDialogTrigger,
};
