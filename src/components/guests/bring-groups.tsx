"use client";

import { useId, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Loader2, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { BalanceAmount } from "@/components/money/amount";
import { TONE, toneFor } from "@/components/money/balance-tone";
import { cn } from "@/lib/utils";
import type { BringableSeat } from "@/modules/guests/bring";
import {
  bringGroupsIntoAccountAction,
  putOffBringingGroupsAction,
} from "@/modules/guests/actions";
import type { SeatClaimOutcome } from "@/modules/guests/service";

/**
 * "Bring your groups into your account", boards B1 and B2 of the
 * people-across-groups design.
 *
 * Every seat this device holds, ticked by default, each with its group, the
 * name the seat has there, where it stands in each currency — one line per
 * currency, never a total — and how many expenses it is in. Nothing is
 * written until Confirm, and Confirm sends only which groups are ticked: the
 * server finds the seats in this browser's own cookie again, so a tick is a
 * choice among seats the device holds and never a way to one it does not.
 *
 * A seat in a group the account is already in cannot come (two seats in one
 * group are never merged here), so its row is disabled and says why, and that
 * its guest place stays on this device (§8, question 4).
 *
 * The same component is the standalone page `/bring-groups` and a screen of
 * the onboarding flow; each says where to go next through `onDone`.
 */
export function BringGroups({
  seats,
  accountName,
  onDone,
  onNotNow,
}: {
  seats: readonly BringableSeat[];
  accountName: string;
  /** Called after Confirm, with one outcome per ticked seat. */
  onDone: (outcomes: readonly SeatClaimOutcome[]) => void;
  /** Called after "Not now": every seat stays on this device. */
  onNotNow: () => void;
}) {
  const t = useTranslations("bringGroups");
  const [ticked, setTicked] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        seats.filter((seat) => !seat.alreadyAs).map((seat) => seat.groupId),
      ),
  );
  const [busy, setBusy] = useState<"confirm" | "later" | null>(null);

  const toggle = (groupId: string, on: boolean) =>
    setTicked((current) => {
      const next = new Set(current);
      if (on) next.add(groupId);
      else next.delete(groupId);
      return next;
    });

  // In the device's order, whatever order the ticks went in.
  const chosen = seats
    .filter((seat) => !seat.alreadyAs && ticked.has(seat.groupId))
    .map((seat) => seat.groupId);

  const confirm = async () => {
    setBusy("confirm");
    const result = await bringGroupsIntoAccountAction(chosen);
    setBusy(null);
    if (!result.ok || !result.data) {
      toast.error(result.error);
      return;
    }
    onDone(result.data);
  };

  const later = async () => {
    setBusy("later");
    // Whether or not the flag could be cleared, nothing was linked, and the
    // reader asked to move on.
    await putOffBringingGroupsAction();
    setBusy(null);
    onNotNow();
  };

  return (
    <div className="flex flex-1 flex-col gap-5">
      <div className="flex flex-col gap-2">
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          {t("title")}
        </h1>
        <p className="text-sm text-pretty text-muted-foreground">
          {t("intro", { count: seats.length })}
        </p>
        <p className="text-xs text-muted-foreground">
          {t.rich("signedInAs", {
            name: () => (
              <span className="font-medium text-foreground">{accountName}</span>
            ),
          })}
        </p>
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
          {t("legend")}
        </legend>
        <ul className="overflow-hidden rounded-2xl bg-card ring-1 ring-border">
          {seats.map((seat) => (
            <SeatRow
              key={seat.groupId}
              seat={seat}
              checked={!seat.alreadyAs && ticked.has(seat.groupId)}
              disabled={busy !== null}
              onCheckedChange={(on) => toggle(seat.groupId, on)}
            />
          ))}
        </ul>
      </fieldset>

      <p className="text-xs text-muted-foreground">{t("untickedStay")}</p>

      <div className="mt-auto flex flex-col gap-2.5 md:flex-row-reverse md:justify-end">
        <Button
          size="lg"
          disabled={busy !== null || chosen.length === 0}
          onClick={() => void confirm()}
        >
          {busy === "confirm" && (
            <Loader2 aria-hidden="true" className="size-4 animate-spin" />
          )}
          {t("confirm", { count: chosen.length })}
        </Button>
        <Button
          size="lg"
          variant="ghost"
          disabled={busy !== null}
          onClick={() => void later()}
        >
          {t("notNow")}
        </Button>
      </div>
    </div>
  );
}

function SeatRow({
  seat,
  checked,
  disabled,
  onCheckedChange,
}: {
  seat: BringableSeat;
  checked: boolean;
  disabled: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  const t = useTranslations("bringGroups");
  const id = useId();
  const blocked = seat.alreadyAs !== null;
  const reasonId = `${id}-why`;

  return (
    <li className={cn("border-t first:border-t-0", blocked && "bg-muted/50")}>
      <label
        htmlFor={id}
        className={cn(
          "flex items-start gap-3 px-3.5 py-3.5 md:grid md:grid-cols-[auto_minmax(0,1fr)_auto_auto] md:items-center md:gap-4 md:px-4",
          blocked ? "cursor-not-allowed" : "cursor-pointer",
        )}
      >
        <Checkbox
          id={id}
          className="mt-0.5 size-5 md:mt-0"
          checked={checked}
          disabled={blocked || disabled}
          aria-describedby={blocked ? reasonId : undefined}
          onCheckedChange={(state) => onCheckedChange(state === true)}
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-baseline justify-between gap-2">
            <span
              className={cn(
                "truncate text-base font-medium",
                blocked && "text-muted-foreground",
              )}
            >
              {seat.name}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground md:hidden">
              {t("expenses", { count: seat.expenseCount })}
            </span>
          </span>
          <span className="truncate text-xs text-muted-foreground">
            {t("seat", { name: seat.seatName })}
          </span>
          {blocked ? (
            <>
              <span
                id={reasonId}
                className="mt-1 flex items-start gap-1.5 text-sm font-medium text-foreground"
              >
                <Lock aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                {t("already", { name: seat.alreadyAs })}
              </span>
              <span className="text-xs text-muted-foreground">
                {t("staysHere")}
              </span>
            </>
          ) : (
            <span className="mt-1 md:hidden">
              <Positions positions={seat.positions} />
            </span>
          )}
        </span>
        <span className="hidden text-xs text-muted-foreground md:block">
          {t("expenses", { count: seat.expenseCount })}
        </span>
        <span className="hidden md:block md:justify-self-end">
          {!blocked && <Positions positions={seat.positions} />}
        </span>
      </label>
    </li>
  );
}

/**
 * Where the seat stands, a line per currency.
 *
 * The figure carries its sign, icon and tone from `TONE` through
 * `BalanceAmount`, and the word beside it says the direction again, so the
 * colour never carries the meaning alone.
 */
function Positions({ positions }: { positions: BringableSeat["positions"] }) {
  const t = useTranslations("bringGroups");
  const tDashboard = useTranslations("dashboard");

  if (positions.length === 0) {
    return (
      <span className={cn("text-sm font-medium", TONE.neutral.ink)}>
        {t("settled")}
      </span>
    );
  }

  return (
    <span className="flex flex-col gap-0.5 md:items-end">
      {positions.map((position) => {
        const tone = toneFor(position.minorUnits);
        return (
          <span
            key={position.currency}
            className="flex items-baseline gap-1.5 text-sm"
          >
            <BalanceAmount
              minorUnits={position.minorUnits}
              currency={position.currency}
              showLabel={false}
              size="small"
              className="[&>svg]:size-[15px]"
            />
            <span aria-hidden="true" className={cn("text-xs", TONE[tone].ink)}>
              {tone === "positive"
                ? tDashboard("wordOwedToYou")
                : tDashboard("wordYouOwe")}
            </span>
          </span>
        );
      })}
    </span>
  );
}
