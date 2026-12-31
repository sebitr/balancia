import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { SettingsScreen } from "@/components/settings/settings-screen";
import { SettingsCard } from "@/components/settings/settings-card";
import { ExportPanel } from "@/components/settings/export-panel";
import { ImportPanel } from "@/components/settings/import-panel";
import { DeletedGroupsCard } from "@/components/snapshots/deleted-groups-card";
import { getDateFormatter } from "@/i18n/preferences";
import { getCurrentUser } from "@/lib/security/actor";
import { listGroupsForUser } from "@/modules/groups/service";
import { listRecentImportRunsForUser } from "@/modules/imports/service";
import { listDeletedGroups } from "@/modules/snapshots/deleted";
import { cn } from "@/lib/utils";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("userSettings");
  return { title: t("data") };
}

/**
 * Getting data out of Balancia, and getting somebody else's data in.
 *
 * Both are per-group operations reached from an account-level screen, which is
 * why each starts by naming a group. That is the honest shape: expenses belong
 * to a group, there is no such thing as exporting "the account", and a button
 * that pretended otherwise would have to pick a group anyway.
 *
 * Below them, only for somebody who has deleted a group in the last thirty
 * days, the groups this server is holding for them to restore (frame T1).
 */
export default async function DataSettingsPage() {
  const user = await getCurrentUser();
  if (!user) return null;

  const t = await getTranslations("userSettings");
  const tDeleted = await getTranslations("earlierVersions.deleted");
  const dates = await getDateFormatter();

  const [groups, runs, deleted] = await Promise.all([
    listGroupsForUser(user.userId),
    listRecentImportRunsForUser(user.userId),
    listDeletedGroups(user.userId),
  ]);

  // Importing writes expenses, so it is offered only where this account is
  // allowed to write them. The wizard authorizes again on arrival.
  const writable = groups.filter((group) => group.archivedAt === null);

  return (
    <SettingsScreen
      title={t("data")}
      back={{ href: "/settings", label: t("backToSettings") }}
    >
      <SettingsCard title={t("exportTitle")} description={t("exportHelp")}>
        <ExportPanel
          groups={groups.map((group) => ({ id: group.id, name: group.name }))}
        />
      </SettingsCard>

      <SettingsCard title={t("importTitle")} description={t("importHelp")}>
        <ImportPanel
          groups={writable.map((group) => ({ id: group.id, name: group.name }))}
        />

        {runs.length > 0 && (
          <ul className="mt-3.5 -mb-1 space-y-2.5 border-t border-border pt-3.5">
            {runs.map((run) => (
              <li key={run.id} className="flex items-baseline gap-3">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-mono text-xs">
                    {run.fileName}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {t("importedInto", {
                      count: run.rowsImported,
                      group: run.groupName,
                    })}
                  </span>
                </span>
                <span
                  className={cn(
                    "shrink-0 text-xs font-medium",
                    run.status === "completed" && "text-positive-ink",
                    run.status === "failed" && "text-destructive-ink",
                    run.status !== "completed" &&
                      run.status !== "failed" &&
                      "text-muted-foreground",
                  )}
                >
                  {t(`importStatus.${run.status}`)}
                  {" · "}
                  {dates.at(run.completedAt ?? run.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </SettingsCard>

      <DeletedGroupsCard
        groups={deleted.map((group) => ({
          id: group.id,
          name: group.name,
          deletedOn: tDeleted("deletedOn", {
            date: dates.at(group.deletedAt, {
              style: "dayMonth",
              timeZone: group.timezone,
            }),
          }),
          daysLeft: tDeleted("daysLeft", { count: group.daysLeft }),
        }))}
        words={{ title: tDeleted("title"), help: tDeleted("cardHelp") }}
      />
    </SettingsScreen>
  );
}
