"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import type { BringableSeat } from "@/modules/guests/bring";
import type { SeatClaimOutcome } from "@/modules/guests/service";
import { BringGroups } from "./bring-groups";

/**
 * The checklist as a page of its own, and where it goes once answered.
 *
 * One group brought in lands on `/register/done`, the receipt that shows the
 * group, the expenses that came with the seat and that its old link no longer
 * opens it. Several land on Home with the groups in it, said in a toast
 * (board B3) — a receipt per group would be a page per group to click past.
 * "Not now", and a Confirm that brought nothing in, go Home as it was.
 */
export function BringGroupsScreen({
  seats,
  accountName,
  accountEmail,
}: {
  seats: readonly BringableSeat[];
  accountName: string;
  accountEmail: string;
}) {
  const t = useTranslations("bringGroups");
  const router = useRouter();

  const home = () => {
    router.push("/dashboard");
    router.refresh();
  };

  const done = (outcomes: readonly SeatClaimOutcome[]) => {
    const claimed = outcomes.filter((outcome) => outcome.status === "claimed");
    const [only] = claimed;
    if (only && claimed.length === 1) {
      router.push(`/register/done?group=${only.groupId}`);
      router.refresh();
      return;
    }
    if (claimed.length > 1) {
      toast.success(t("broughtIn", { count: claimed.length }), {
        description: t("broughtInBody", { count: claimed.length }),
      });
    }
    home();
  };

  return (
    <BringGroups
      seats={seats}
      accountName={accountName}
      accountEmail={accountEmail}
      onDone={done}
      onNotNow={home}
    />
  );
}
