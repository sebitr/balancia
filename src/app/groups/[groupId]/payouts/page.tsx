import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { PayoutMethodsCard } from "@/components/payouts/payout-methods-card";
import { PageHeader } from "@/components/ui/page-header";
import { requireGroupAccess } from "@/lib/actions";
import { getPayoutAddress, listPayoutMethods } from "@/modules/payouts/service";

/**
 * How a guest wants to be paid back, in the group their link opens.
 *
 * The same card as `/settings/payouts`, on a screen of the group's because a
 * guest has no settings. An account that lands here is sent to its own: its
 * details follow it into every group, and there is nothing to say per group.
 *
 * It says two things an account's screen does not need to: that whoever has
 * the personal link can change this, and that the group is told when it
 * changes. Both are true of nothing else on file about where money goes, and
 * somebody should read them before typing an IBAN.
 */

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("payouts");
  return { title: t("title") };
}

export default async function SeatPayoutsPage({
  params,
}: PageProps<"/groups/[groupId]/payouts">) {
  const { groupId } = await params;
  const access = await requireGroupAccess(groupId);
  if (access.actor.kind !== "guest") redirect("/settings/payouts");
  // An archived group takes no changes, and this screen is nothing else.
  if (access.group.archivedAt) redirect(`/groups/${groupId}`);

  const owner = { participantId: access.actor.participantId };
  const t = await getTranslations("payouts");
  const tSettle = await getTranslations("settleUp");
  const [methods, address] = await Promise.all([
    listPayoutMethods(owner),
    getPayoutAddress(owner),
  ]);

  return (
    <div className="flex flex-col gap-3.5">
      <PageHeader
        title={t("title")}
        back={{ href: `/groups/${groupId}`, label: tSettle("backToGroup") }}
      />
      <div className="space-y-0.5 px-1.5 text-xs leading-relaxed text-pretty">
        <p>{t("intro")}</p>
        <p className="text-muted-foreground">{t("introPrivacy")}</p>
        <p className="text-muted-foreground">{t("guestLinkNote")}</p>
      </div>
      <PayoutMethodsCard
        initial={methods}
        initialAddress={address}
        seatIn={groupId}
      />
    </div>
  );
}
