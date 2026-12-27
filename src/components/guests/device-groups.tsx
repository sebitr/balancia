"use client";

import { useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Link2, MoreHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toastUndoable } from "@/components/ui/sonner";
import { GroupIconTile } from "@/components/groups/group-icon";
import { BalanceAmount } from "@/components/money/amount";
import { TONE, toneFor } from "@/components/money/balance-tone";
import { PUSH } from "@/components/motion/transitions";
import { cn } from "@/lib/utils";
import {
  removeGroupFromDeviceAction,
  restoreGroupToDeviceAction,
} from "@/modules/guests/actions";
import type { DeviceGroupView } from "@/modules/guests/device";

/**
 * "Your groups on this device": every group this browser holds a guest seat
 * in, one card each, as boards A1, A3 and A4 of the people-across-groups
 * design draw them.
 *
 * A card says which seat is the reader's in that group, and where they stand
 * there in each currency — one line per currency, the word beside the figure,
 * never a total across groups or currencies. Its one action is Open.
 *
 * Taking a group off the device is in the card's options, and is a toast with
 * Undo and nothing before it (§8 of `docs/design/people-across-groups.md`):
 * the seat and its link are untouched, so nothing is lost that the link does
 * not bring back. The card leaves the list at once and comes back on Undo,
 * here rather than by asking the server again — which would send a reader
 * left with one group straight into it, from under the toast that offers to
 * undo what took them there.
 */
export function DeviceGroups({
  groups,
  registrationAllowed,
}: {
  groups: readonly DeviceGroupView[];
  registrationAllowed: boolean;
}) {
  const t = useTranslations("guestDevice");
  const tCommon = useTranslations("common");
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const shown = groups.filter((group) => !removed.has(group.groupId));

  const setGone = (groupId: string, gone: boolean) =>
    setRemoved((current) => {
      const next = new Set(current);
      if (gone) next.add(groupId);
      else next.delete(groupId);
      return next;
    });

  const remove = async (group: DeviceGroupView) => {
    setGone(group.groupId, true);
    const result = await removeGroupFromDeviceAction(group.groupId);
    if (!result.ok) {
      // Refused: the card goes back to what the cookie still holds.
      setGone(group.groupId, false);
      toast.error(result.error);
      return;
    }
    toastUndoable(t("removed", { group: group.name }), {
      label: tCommon("undo"),
      onUndo: async () => {
        const undone = await restoreGroupToDeviceAction(
          group.groupId,
          group.name,
        );
        if (undone.ok) setGone(group.groupId, false);
        else toast.error(undone.error);
      },
    });
  };

  if (shown.length === 0) {
    return <NoGroups registrationAllowed={registrationAllowed} />;
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1.5">
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          {t("title")}
        </h1>
        <p className="text-sm text-pretty text-muted-foreground">
          {t("intro")}
        </p>
      </div>

      <ul className="flex flex-col gap-2.5">
        {shown.map((group) => (
          <DeviceGroupCard
            key={group.groupId}
            group={group}
            onRemove={() => void remove(group)}
          />
        ))}
      </ul>
    </div>
  );
}

function DeviceGroupCard({
  group,
  onRemove,
}: {
  group: DeviceGroupView;
  onRemove: () => void;
}) {
  const t = useTranslations("guestDevice");
  const tDashboard = useTranslations("dashboard");

  return (
    <li className="flex flex-col gap-3 rounded-2xl bg-card px-3.5 pt-3.5 pb-3 ring-1 ring-border md:flex-row md:items-center md:gap-3.5 md:px-4 md:py-3.5">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <GroupIconTile
          icon={group.icon}
          color={group.iconColor}
          name={group.name}
          className="size-10 rounded-xl bg-accent text-accent-foreground"
          iconClassName="size-[19px]"
        />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-base font-medium">{group.name}</span>
          <span className="truncate text-xs text-muted-foreground">
            {t("seat", { name: group.seatName })}
            {" · "}
            {tDashboard("peopleCount", { count: group.participantCount })}
          </span>
        </span>
        <span className="md:hidden">
          <Options group={group} onRemove={onRemove} />
        </span>
      </div>

      <div className="flex items-center justify-between gap-3 border-t pt-3 md:border-t-0 md:pt-0">
        <Positions positions={group.positions} />
        <Button
          render={
            <Link href={`/groups/${group.groupId}`} transitionTypes={PUSH} />
          }
          variant="outline"
          size="sm"
        >
          {t("open")}
        </Button>
      </div>

      <span className="hidden md:block">
        <Options group={group} onRemove={onRemove} />
      </span>
    </li>
  );
}

/**
 * Where the reader stands in the group, a line per currency.
 *
 * The figure carries its sign, icon and tone from `TONE` through
 * `BalanceAmount`, and the word beside it says the direction again in the
 * reader's own terms, as the home screen's rows do.
 */
function Positions({ positions }: { positions: DeviceGroupView["positions"] }) {
  const t = useTranslations("guestDevice");
  const tDashboard = useTranslations("dashboard");

  if (positions.length === 0) {
    return (
      <span
        className={cn("text-sm font-medium", TONE.neutral.ink)}
        data-testid="device-group-settled"
      >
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

function Options({
  group,
  onRemove,
}: {
  group: DeviceGroupView;
  onRemove: () => void;
}) {
  const t = useTranslations("guestDevice");

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            aria-label={t("options", { group: group.name })}
          />
        }
      >
        <MoreHorizontal aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={onRemove}>{t("remove")}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Board A4, left: nothing on this device, and the two ways back. */
function NoGroups({ registrationAllowed }: { registrationAllowed: boolean }) {
  const t = useTranslations("guestDevice");

  return (
    <div className="flex flex-col gap-5 py-10">
      <span className="flex size-14 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <Link2 aria-hidden="true" className="size-6" />
      </span>
      <div className="flex flex-col gap-2">
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          {t("emptyTitle")}
        </h1>
        <p className="text-sm text-pretty text-muted-foreground">
          {t("emptyBody")}
        </p>
      </div>
      <div className="flex flex-col gap-2.5 sm:flex-row">
        <Button render={<Link href="/sign-in" />} size="lg">
          {t("signIn")}
        </Button>
        {registrationAllowed && (
          <Button
            render={<Link href="/register" />}
            size="lg"
            variant="outline"
          >
            {t("createAccount")}
          </Button>
        )}
      </div>
    </div>
  );
}
