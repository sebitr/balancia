import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/ui/page-header";
import { EarlierVersionsList } from "@/components/snapshots/earlier-versions-list";
import { requireGroupAccess } from "@/lib/actions";
import { getDateFormatter } from "@/i18n/preferences";
import { listEarlierVersions } from "@/modules/snapshots/service";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("earlierVersions");
  return { title: t("title") };
}

/**
 * Frame S1: the days this server kept the group as it stood, under "Last 30
 * days" and "Each month". Members and owners alike; a guest, who cannot
 * export the group, cannot read it here either.
 */
export default async function EarlierVersionsPage({
  params,
}: PageProps<"/groups/[groupId]/versions">) {
  const { groupId } = await params;
  const access = await requireGroupAccess(groupId);
  if (!access.permissions.viewEarlierVersions) notFound();

  const [versions, t, tCommon, dates] = await Promise.all([
    listEarlierVersions(access),
    getTranslations("earlierVersions"),
    getTranslations("common"),
    getDateFormatter(),
  ]);

  return (
    // Wide from `lg` like the group's other screens, with the group's header
    // above it; the list itself stays at a readable width.
    <div data-layout="wide" className="flex flex-col gap-4 lg:max-w-3xl">
      <PageHeader
        title={t("title")}
        underGroup
        back={{
          href: `/groups/${groupId}/settings`,
          label: tCommon("backToGroupSettings"),
          until: "lg",
        }}
      />
      <EarlierVersionsList
        basePath={`/groups/${access.groupId}/versions`}
        versions={versions}
        dates={{
          day: (value) => dates.plain(value, "long"),
          short: (value) => dates.plain(value, "dayMonth"),
        }}
        words={{
          intro: t("pageIntro"),
          recent: t("recent"),
          monthly: t("monthly"),
          empty: versions.keeping ? t("empty") : t("offEmpty"),
          emptyBody: versions.keeping ? t("emptyBody") : null,
          off: versions.keeping ? null : t("off"),
          notBackup: t("notBackup"),
          entries: (count) => t("entries", { count }),
          lastChangedBy: (name, isReader) =>
            isReader ? t("lastChangedByYou") : t("lastChangedBy", { name }),
          quiet: (from, to, short) =>
            from === to
              ? t("quietOne", { date: short(from) })
              : t("quietRange", { from: short(from), to: short(to) }),
        }}
      />
    </div>
  );
}
