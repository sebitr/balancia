"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { BringGroups } from "@/components/guests/bring-groups";
import type { BringableSeat } from "@/modules/guests/bring";
import { loadBringableSeatsAction } from "@/modules/guests/actions";
import type { SeatClaimOutcome } from "@/modules/guests/service";

/**
 * The onboarding flow's copy of "Bring your groups into your account".
 *
 * Reached on a personal invitation once an account exists: opening the link
 * minted a guest seat, and this device may hold others besides, so the
 * account is shown all of them before any is linked — the same checklist
 * `/bring-groups` draws, read only once a session exists to read it for.
 * With nothing left to show (the link was revoked in the meantime, say) it
 * says so by calling `onEmpty`, and the flow moves on without it.
 */
export function BringScreen({
  onDone,
  onNotNow,
  onEmpty,
}: {
  onDone: (outcomes: readonly SeatClaimOutcome[]) => void;
  onNotNow: () => void;
  onEmpty: () => void;
}) {
  const [loaded, setLoaded] = useState<{
    accountName: string;
    accountEmail: string;
    seats: BringableSeat[];
  } | null>(null);

  useEffect(() => {
    let live = true;
    void loadBringableSeatsAction().then((result) => {
      if (!live) return;
      if (!result.ok || !result.data || result.data.seats.length === 0) {
        onEmpty();
        return;
      }
      setLoaded(result.data);
    });
    return () => {
      live = false;
    };
    // Once per arrival on the screen: the rows are what the device held then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!loaded) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <Loader2
          aria-hidden="true"
          className="size-6 animate-spin text-muted-foreground"
        />
      </div>
    );
  }

  return (
    <BringGroups
      seats={loaded.seats}
      accountName={loaded.accountName}
      accountEmail={loaded.accountEmail}
      onDone={onDone}
      onNotNow={onNotNow}
    />
  );
}
