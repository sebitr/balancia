"use client";

import type { ComponentProps } from "react";
import Link from "next/link";
import { useOfflineEntry } from "./offline-entry";

/**
 * The Edit on an expense's screen.
 *
 * Editing is a route, and a route is a request. With no network the press is
 * taken and the same form opens from the copy on the device, as Add's does
 * (`useOfflineAddFallback`).
 */
export function EditEntryLink({
  expenseId,
  onClick,
  ...props
}: ComponentProps<typeof Link> & { expenseId: string }) {
  const offline = useOfflineEntry();
  return (
    <Link
      {...props}
      onClick={(event) => {
        onClick?.(event);
        if (offline && !navigator.onLine) {
          event.preventDefault();
          offline.edit(expenseId);
        }
      }}
    />
  );
}
