import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/ui/page-header";
import { VersionDay } from "@/components/snapshots/version-day";
import { MakeCopyButton } from "@/components/snapshots/make-copy-button";
import { requireGroupAccess } from "@/lib/actions";
import { getDateFormatter } from "@/i18n/preferences";
import { readDayView } from "@/modules/snapshots/day-view";
import { readEarlierVersion } from "@/modules/snapshots/service";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("earlierVersions");
  return { title: t("title") };
}

/**
 * Frame S2: one kept day, read-only. The banner says whose group and which
 * day, so a screenshot of it cannot be taken for today's; the owner's one
 * action is to make a copy of it, and nothing on the screen writes to the
 * group itself.
 */
export default async function EarlierVersionPage({
  params,
}: PageProps<"/groups/[groupId]/versions/[versionId]">) {
  const { groupId, versionId } = await params;
  const access = await requireGroupAccess(groupId);
  if (!access.permissions.viewEarlierVersions) notFound();

  const version = await readEarlierVersion(access, versionId);
  if (!version) notFound();

  const [t, dates] = await Promise.all([
    getTranslations("earlierVersions"),
    getDateFormatter(),
  ]);
  const view = readDayView(version.content);
  const day = dates.plain(version.coversDay, "long");

  return (
    <div data-layout="wide" className="flex flex-col gap-4 lg:max-w-3xl">
      <PageHeader
        title={day}
        underGroup
        // Kept from `lg` too: the lit tab leads to the settings, not here.
        back={{ href: `/groups/${groupId}/versions`, label: t("title") }}
      />
      {view.ok ? (
        <>
          <div
            role="note"
            data-slot="version-banner"
            className="flex flex-col gap-3 rounded-xl border bg-muted/50 px-4 py-3.5 sm:flex-row sm:items-center"
          >
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-pretty">
                {t("asOf", { name: view.groupName, date: day })}
              </p>
              <p className="mt-0.5 text-xs text-pretty text-muted-foreground">
                {t("readOnly")}
              </p>
            </div>
            {access.permissions.copyEarlierVersion && (
              <MakeCopyButton
                source={{ kind: "group", groupId: access.groupId }}
                versionId={version.id}
                groupName={view.groupName}
                coversDay={version.coversDay}
                entryCount={version.entryCount}
                peopleCount={view.peopleCount}
              />
            )}
          </div>
          <VersionDay view={view} />
        </>
      ) : (
        <p role="alert" className="text-sm text-pretty text-muted-foreground">
          {t("unreadable")}
        </p>
      )}
    </div>
  );
}
