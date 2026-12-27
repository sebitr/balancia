"use client";

import { useId, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import Link from "next/link";
import { Combine, Lock } from "lucide-react";
import { BusyLabel } from "@/components/ui/busy-label";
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
 * group are never merged by ticking), so its row is disabled and says why,
 * and that its guest place stays on this device (§8, question 4). Under that
 * it offers "This is also me" (board F1), the account holder's way into
 * merging the two places: it opens the preview of that merge (F2), which
 * reads the guest place from this browser's cookie on the server, and
 * nothing moves until it is pressed there.
 *
 * Below the device's seats come the places found by the account's verified
 * address (board D1), under their own heading, so the reader can tell what
 * this browser proves from what somebody else typed. Those start unticked:
 * a link held on this device is the guest's own, but an address is only what
 * whoever added the seat wrote, and "Tick the ones that are you" is the
 * reader's call to make. They keep their balances, which the request an
 * owner sends (D3) does not show, because this offer only ever reaches the
 * verified owner of that address.
 *
 * The same component is the standalone page `/bring-groups` and a screen of
 * the onboarding flow; each says where to go next through `onDone`.
 */
export function BringGroups({
  seats,
  accountName,
  accountEmail,
  onDone,
  onNotNow,
}: {
  seats: readonly BringableSeat[];
  accountName: string;
  /** The reader's own address, which the rows found by it name. */
  accountEmail: string;
  /** Called after Confirm, with one outcome per ticked seat. */
  onDone: (outcomes: readonly SeatClaimOutcome[]) => void;
  /** Called after "Not now": every seat stays on this device. */
  onNotNow: () => void;
}) {
  const t = useTranslations("bringGroups");
  const onDevice = seats.filter((seat) => seat.found === "device");
  const byAddress = seats.filter((seat) => seat.found === "address");
  const [ticked, setTicked] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        onDevice.filter((seat) => !seat.alreadyAs).map((seat) => seat.groupId),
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
  const chosen = [...onDevice, ...byAddress]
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

  const rows = (list: readonly BringableSeat[]) => (
    <ul className="overflow-hidden rounded-2xl bg-card ring-1 ring-border">
      {list.map((seat) => (
        <SeatRow
          key={seat.groupId}
          seat={seat}
          checked={!seat.alreadyAs && ticked.has(seat.groupId)}
          disabled={busy !== null}
          onCheckedChange={(on) => toggle(seat.groupId, on)}
        />
      ))}
    </ul>
  );

  // Who added the address is not said: the seat's history is the group's,
  // and the reader is told only what is about them.
  const foundIntro = (
    <p className="text-sm text-pretty text-muted-foreground">
      {t.rich("foundIntro", {
        count: byAddress.length,
        email: accountEmail,
        address: (chunks) => (
          <span className="font-medium text-foreground">{chunks}</span>
        ),
      })}
    </p>
  );

  return (
    <div className="flex flex-1 flex-col gap-5">
      <div className="flex flex-col gap-2">
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          {onDevice.length > 0
            ? t("title")
            : t("foundTitle", { count: byAddress.length })}
        </h1>
        {onDevice.length > 0 ? (
          <p className="text-sm text-pretty text-muted-foreground">
            {t("intro", { count: onDevice.length })}
          </p>
        ) : (
          foundIntro
        )}
        <p className="text-xs text-muted-foreground">
          {t.rich("signedInAs", {
            name: () => (
              <span className="font-medium text-foreground">{accountName}</span>
            ),
          })}
        </p>
      </div>

      {onDevice.length > 0 && (
        <>
          <fieldset className="flex flex-col gap-2">
            <legend className={LEGEND}>{t("legend")}</legend>
            {rows(onDevice)}
          </fieldset>
          <p className="text-xs text-muted-foreground">{t("untickedStay")}</p>
        </>
      )}

      {byAddress.length > 0 && (
        <>
          {onDevice.length > 0 && foundIntro}
          <fieldset className="flex flex-col gap-2">
            <legend className={LEGEND}>{t("foundLegend")}</legend>
            {rows(byAddress)}
          </fieldset>
          <p className="text-xs text-muted-foreground">
            {t("foundUntickedStay")}
          </p>
        </>
      )}

      <div className="mt-auto flex flex-col gap-2.5 md:flex-row-reverse md:justify-end">
        <Button
          size="lg"
          disabled={busy !== null || chosen.length === 0}
          onClick={() => void confirm()}
        >
          <BusyLabel busy={busy === "confirm"}>
            {t("confirm", { count: chosen.length })}
          </BusyLabel>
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

const LEGEND =
  "mb-2 text-xs font-medium tracking-wide text-muted-foreground uppercase";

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
      {blocked && seat.found === "device" && (
        // Outside the label, which belongs to a checkbox that cannot move:
        // a link inside it would be a second control in one target.
        <div className="-mt-1.5 px-3.5 pb-3.5 pl-[46px] md:px-4 md:pl-[52px]">
          <Button
            render={<Link href={`/groups/${seat.groupId}/merge`} />}
            variant="outline"
            size="sm"
            className="h-10"
          >
            <Combine aria-hidden="true" />
            {t("alsoMe")}
          </Button>
        </div>
      )}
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
