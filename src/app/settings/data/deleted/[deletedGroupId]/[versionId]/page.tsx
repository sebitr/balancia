import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { SettingsScreen } from "@/components/settings/settings-screen";
import { MakeCopyButton } from "@/components/snapshots/make-copy-button";
import { VersionDay } from "@/components/snapshots/version-day";
import { getDateFormatter } from "@/i18n/preferences";
import { getCurrentUser } from "@/lib/security/actor";
import { readDayView } from "@/modules/snapshots/day-view";
import { readDeletedGroupVersion } from "@/modules/snapshots/deleted";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("earlierVersions.deleted");
  return { title: t("title") };
}

/**
 * Frame T2's way in: one day of a group the reader deleted, read-only, as a
 * live group's day is drawn (S2), with "Restore as a new group" in its banner.
 * The banner says the group was deleted, so the day is not taken for a group
 * that still exists.
 */
export default async function DeletedGroupVersionPage({
  params,
}: PageProps<"/settings/data/deleted/[deletedGroupId]/[versionId]">) {
  const { deletedGroupId, versionId } = await params;
  const user = await getCurrentUser();
  if (!user) return null;

  const version = await readDeletedGroupVersion(
    user.userId,
    deletedGroupId,
    versionId,
  );
  if (!version) notFound();
  const { group } = version;

  const [t, tVersions, dates] = await Promise.all([
    getTranslations("earlierVersions.deleted"),
    getTranslations("earlierVersions"),
    getDateFormatter(),
  ]);
  const view = readDayView(version.content);
  const day = dates.plain(version.coversDay, "long");

  return (
    <SettingsScreen
      title={day}
      back={{ href: `/settings/data/deleted/${group.id}`, label: group.name }}
    >
      {view.ok ? (
        <>
          <div
            role="note"
            data-slot="version-banner"
            className="flex flex-col gap-3 rounded-xl border bg-muted/50 px-4 py-3.5 sm:flex-row sm:items-center"
          >
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-pretty">
                {tVersions("asOf", { name: view.groupName, date: day })}
              </p>
              <p className="mt-0.5 text-xs text-pretty text-muted-foreground">
                {t("readOnly", {
                  date: dates.at(group.deletedAt, {
                    style: "long",
                    timeZone: group.timezone,
                  }),
                })}
              </p>
            </div>
            <MakeCopyButton
              source={{ kind: "deleted", deletedGroupId: group.id }}
              versionId={version.id}
              groupName={view.groupName}
              coversDay={version.coversDay}
              entryCount={version.entryCount}
              peopleCount={view.peopleCount}
            />
          </div>
          <VersionDay view={view} />
        </>
      ) : (
        <p role="alert" className="text-sm text-pretty text-muted-foreground">
          {tVersions("unreadable")}
        </p>
      )}
    </SettingsScreen>
  );
}
