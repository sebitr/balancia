import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/ui/page-header";
import { GroupStatistics } from "@/components/groups/group-statistics";
import { LiveChanges } from "@/components/groups/live-changes";
import { requireGroupAccess } from "@/lib/actions";
import { loadSpendingReport } from "@/modules/groups/group-stats-service";
import { spendingReportView } from "@/modules/groups/spending-report";
import { readGroupMark } from "@/modules/live/mark";

/**
 * What a group has spent.
 *
 * Reached from the "Statistics" row at the foot of the overview's spending
 * card. That card answers "what did this month come to"; this page answers what
 * a total cannot: which months made it, what it went on, who paid it, and which
 * expenses it was.
 *
 * One read for the whole page. Every period and currency comes out of the same
 * rows, so changing either costs no round trip and no two cards can disagree
 * about when they were read.
 */

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("groupStats");
  return { title: t("metaTitle") };
}

export default async function GroupStatsPage({
  params,
}: PageProps<"/groups/[groupId]/stats">) {
  const { groupId } = await params;
  const access = await requireGroupAccess(groupId);
  // Before anything it is about to show; see `readGroupMark`.
  const mark = await readGroupMark(access, "money");

  const [report, t, tCommon] = await Promise.all([
    loadSpendingReport(access),
    getTranslations("groupStats"),
    getTranslations("common"),
  ]);

  return (
    <div className="flex flex-col gap-3.5">
      <LiveChanges
        groupId={groupId}
        mark={mark}
        path={`/groups/${groupId}/stats`}
      />
      <PageHeader
        title={t("metaTitle")}
        // The lit tab names the screen from `lg`.
        titleUntil="lg"
        back={{
          href: `/groups/${groupId}`,
          label: tCommon("backToGroup"),
          // The group's tabs are above the screen from there up.
          until: "lg",
        }}
      />

      <GroupStatistics
        report={spendingReportView(report)}
        groupId={groupId}
        selfParticipantId={access.participantId ?? null}
      />
    </div>
  );
}
