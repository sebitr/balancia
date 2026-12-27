"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { useQueuedCount } from "@/components/offline/use-online";
import { ConfirmSheet } from "./confirm-sheet";
import { signOut } from "./sign-out";

/**
 * The question signing out asks, wherever it is asked from.
 *
 * Shared by the hub's text button and the Account screen's danger row, which
 * differ in how they look and in nothing they say or do. It used to be two
 * copies of the same sheet; the warning below is what made one worth having,
 * since a warning kept in two places is a warning that one of them loses.
 */
export function SignOutSheet({
  open,
  onOpenChange,
  demo = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * This is the public demo. Its visitor has no passkey or password to come
   * back with and its data is swept, so the usual promise would be false.
   */
  demo?: boolean;
}) {
  const t = useTranslations("userSettings");
  const [failed, setFailed] = useState(false);
  // An old failure is not news to somebody asking again, however the sheet
  // came to be closed in between.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setFailed(false);
  }

  return (
    <ConfirmSheet
      open={open}
      onOpenChange={onOpenChange}
      holdWhileBusy
      title={t("signOutTitle")}
      body={demo ? t("signOutBodyDemo") : t("signOutBody")}
      confirmLabel={t("signOut")}
      cancelLabel={t("signOutCancel")}
      // Ends the session, clears this device and redirects, so there is
      // nothing to close afterwards — the page it would have closed onto is
      // gone. With no server it does none of that, and the sheet stays to say
      // so. See `signOut`.
      onConfirm={async () => {
        // Cleared first, so a second failure is announced again.
        setFailed(false);
        if (!(await signOut())) setFailed(true);
      }}
    >
      <UnsentWarning />
      {failed ? (
        <p
          role="alert"
          className="text-xs leading-relaxed text-pretty text-destructive-ink"
        >
          {t("signOutFailed")}
        </p>
      ) : null}
    </ConfirmSheet>
  );
}

/**
 * How many entries signing out would throw away, when there are any.
 *
 * Signing out deletes the device's offline store, and the outbox is in it:
 * expenses typed with no network that have not reached the server yet exist
 * nowhere else. That is the one thing on this device a person would want back,
 * so the sheet says so before the tap rather than after — and "Stay signed in"
 * is right under it, the way to keep them until they have gone.
 *
 * Mounted only while the sheet is open, so the count is read when it is
 * asked for and not on every visit to settings. Every entry on the device is
 * counted, whoever typed it, because every one of them is about to go.
 */
function UnsentWarning() {
  const t = useTranslations("userSettings");
  const count = useQueuedCount();
  if (count === 0) return null;

  return (
    <p
      role="alert"
      className="text-xs leading-relaxed text-pretty text-destructive-ink"
    >
      {t("signOutUnsent", { count })}
    </p>
  );
}
