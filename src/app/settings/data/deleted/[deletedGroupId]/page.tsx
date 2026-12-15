import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { SettingsScreen } from "@/components/settings/settings-screen";
import { EarlierVersionsList } from "@/components/snapshots/earlier-versions-list";
import { getDateFormatter } from "@/i18n/preferences";
import { getCurrentUser } from "@/lib/security/actor";
import { listDeletedGroupVersions } from "@/modules/snapshots/deleted";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("earlierVersions.deleted");
  return { title: t("title") };
}

/**
 * Frame T1, opened: the earlier versions of a group the reader deleted, as
 * the group's own list draws them (S1), read-only. A day opens beside it,
 * and "Restore as a new group" is there.
 *
 * Only the account that deleted the group finds it here. Anyone else — the
 * group's other members included — is answered as for a page that does not
 * exist, and so is the owner once its thirty days are up.
 */
export default async function DeletedGroupPage({
  params,
}: PageProps<"/settings/data/deleted/[deletedGroupId]">) {
  const { deletedGroupId } = await params;
  const user = await getCurrentUser();
  if (!user) return null;

  const versions = await listDeletedGroupVersions(user.userId, deletedGroupId);
  if (!versions || versions.count === 0) notFound();
  const { group } = versions;

  const [t, tVersions, tSettings, dates] = await Promise.all([
    getTranslations("earlierVersions.deleted"),
    getTranslations("earlierVersions"),
    getTranslations("userSettings"),
    getDateFormatter(),
  ]);
  const deletedOn = dates.at(group.deletedAt, {
    style: "long",
    timeZone: group.timezone,
  });

  return (
    <SettingsScreen
      title={group.name}
      back={{ href: "/settings/data", label: tSettings("data") }}
    >
      <EarlierVersionsList
        basePath={`/settings/data/deleted/${group.id}`}
        versions={versions}
        dates={{
          day: (value) => dates.plain(value, "long"),
          short: (value) => dates.plain(value, "dayMonth"),
        }}
        words={{
          intro: t("pageIntro", { name: group.name, date: deletedOn }),
          recent: tVersions("recent"),
          monthly: tVersions("monthly"),
          empty: tVersions("copy.gone"),
          emptyBody: null,
          off: t("until", {
            date: dates.at(group.expiresAt, {
              style: "long",
              timeZone: group.timezone,
            }),
          }),
          notBackup: tVersions("notBackup"),
          entries: (count) => tVersions("entries", { count }),
          lastChangedBy: (name, isReader) =>
            isReader
              ? tVersions("lastChangedByYou")
              : tVersions("lastChangedBy", { name }),
          quiet: (from, to, short) =>
            from === to
              ? tVersions("quietOne", { date: short(from) })
              : tVersions("quietRange", { from: short(from), to: short(to) }),
        }}
      />
    </SettingsScreen>
  );
}
