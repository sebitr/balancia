import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { useTranslations } from "next-intl";
import { getTranslations } from "next-intl/server";
import { History } from "lucide-react";
import { ArchiveRow, DeleteRow } from "@/components/groups/danger-zone";
import { ExportSetting } from "@/components/groups/export-setting";
import { GroupDetailsRows } from "@/components/groups/group-details-rows";
import { GroupNotificationsRow } from "@/components/groups/group-notifications-row";
import { InviteLinkSetting } from "@/components/groups/invite-link-setting";
import { LeaveGroup } from "@/components/members/leave-group";
import { runningSeriesByPerson } from "@/modules/recurring/service";
import { outstandingFrom } from "@/components/members/outstanding";
import {
  SettingsGroup,
  SettingsRows,
} from "@/components/settings/settings-card";
import {
  SettingsFactRow,
  SettingsLinkRow,
} from "@/components/settings/settings-row";
import { getDateFormatter, getNumberLocale } from "@/i18n/preferences";
import { requireGroupAccess } from "@/lib/actions";
import type { GroupAccess } from "@/lib/security/authorization";
import { describeJoinLink } from "@/lib/security/join-link";
import { loadGroupBalances } from "@/modules/balances/service";
import {
  countUnclaimedParticipants,
  getGroupProfile,
} from "@/modules/groups/service";
import { isGroupIcon, isGroupIconColor } from "@/modules/groups/icons";
import { listMutedGroups } from "@/modules/notifications/service";
import { summarizeEarlierVersions } from "@/modules/snapshots/service";

/**
 * The group's own settings: a short list of rows, each showing what it is set
 * to.
 *
 * It was six cards that explained themselves in place, some fourteen help
 * texts of equal weight, and nobody could find the one thing they had come
 * for. So a row says its name and its value and nothing else, and what there
 * is to know is said in the panel or the confirmation it opens, at the moment
 * it matters. A sentence added here for safety is how the page fills up again.
 *
 * In order: what the group is and how it reaches people; its data; the ways to
 * end it. The owner has every row. A member has the three that are theirs —
 * whether the group may notify them, its data, and leaving — and is not told
 * about the rest. A guest has none, so has no Settings among the group's
 * places, and an address typed or kept is sent to the group.
 *
 * Archived, the way back stands first, and what the server would refuse is not
 * offered: the link says it is closed, and there is no import.
 *
 * What is not here is somewhere better: Activity has its own place, recurring
 * expenses are reached from the transactions, and the currency is on every
 * amount and, from `lg`, beside the group's name.
 */

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("settingsPage");
  return { title: t("title") };
}

export default async function GroupSettingsPage({
  params,
}: PageProps<"/groups/[groupId]/settings">) {
  const { groupId } = await params;
  const access = await requireGroupAccess(groupId);
  if (access.actor.kind === "guest") redirect(`/groups/${groupId}`);

  const [t, dates] = await Promise.all([
    getTranslations("settingsPage"),
    getDateFormatter(),
  ]);
  const archived = access.group.archivedAt !== null;
  const manage = access.permissions.manageGroupSettings;
  const invites = access.permissions.manageInvitations;
  const leaves = access.permissions.leaveGroup;
  // Each of these is read for one row, so a reader who cannot see that row
  // pays for none of it.
  const [
    profile,
    joinLink,
    unclaimedCount,
    muted,
    versions,
    outstanding,
    series,
  ] = await Promise.all([
    manage ? getGroupProfile(access.groupId) : null,
    invites && !archived ? describeJoinLink(access.groupId) : null,
    invites && !archived ? countUnclaimedParticipants(access.groupId) : 0,
    listMutedGroups(access.actor.userId),
    access.permissions.viewEarlierVersions
      ? summarizeEarlierVersions(access)
      : null,
    leaves ? readOutstanding(access) : null,
    leaves ? runningSeriesByPerson(access.groupId) : null,
  ]);
  // One instant for the whole render, so the link's "in 6 days" is a
  // subtraction the browser can repeat and get the same answer.
  const now = new Date().toISOString();

  const notifications = (
    <GroupNotificationsRow
      groupId={access.groupId}
      muted={muted.includes(access.groupId)}
    />
  );
  const exports = access.permissions.exportData;
  const showsVersions =
    versions !== null &&
    // An archived group changes no more, so there will be no first one.
    (versions.count > 0 || (versions.keeping && !archived));

  return (
    // Wide from `lg` like the group's other screens, so its header stays where
    // it is; the list itself keeps a readable width, because a label and its
    // value read as a pair only while the eye can cross between them.
    <div data-layout="wide" className="flex flex-col gap-5 lg:max-w-2xl">
      {/* From `lg` the lit tab says it; kept for a screen reader. */}
      <h1 className="font-heading text-2xl font-semibold tracking-tight lg:sr-only">
        {t("title")}
      </h1>

      {manage && archived && (
        <SettingsGroup>
          <ArchiveRow groupId={access.groupId} archived />
        </SettingsGroup>
      )}

      <SettingsGroup>
        {profile ? (
          <GroupDetailsRows
            groupId={access.groupId}
            name={profile.name}
            description={profile.description}
            icon={isGroupIcon(profile.icon) ? profile.icon : null}
            color={
              isGroupIconColor(profile.iconColor) ? profile.iconColor : null
            }
            timezone={access.group.timezone}
            link={
              invites && (
                <InviteLinkSetting
                  groupId={access.groupId}
                  groupName={access.group.name}
                  link={
                    joinLink
                      ? {
                          status: joinLink.status,
                          url: joinLink.url,
                          expiresAt: joinLink.expiresAt?.toISOString() ?? null,
                        }
                      : null
                  }
                  archived={archived}
                  unclaimedCount={unclaimedCount}
                  now={now}
                />
              )
            }
          >
            {notifications}
          </GroupDetailsRows>
        ) : (
          notifications
        )}
      </SettingsGroup>

      {(exports || showsVersions) && (
        <SettingsGroup>
          <SettingsRows>
            {exports && (
              <ExportSetting
                groupId={access.groupId}
                canImport={access.permissions.importData && !archived}
              />
            )}
            {showsVersions && (
              <EarlierVersionsRow
                groupId={access.groupId}
                newest={
                  versions.newest && dates.plain(versions.newest, "dayMonth")
                }
              />
            )}
          </SettingsRows>
        </SettingsGroup>
      )}

      {(manage || leaves) && (
        <SettingsGroup>
          <SettingsRows>
            {manage && !archived && (
              <ArchiveRow groupId={access.groupId} archived={false} />
            )}
            {manage && (
              <DeleteRow
                groupId={access.groupId}
                groupName={access.group.name}
                // The owner, who alone sees Delete, can always read the summary.
                recoverable={
                  versions !== null && versions.keeping && versions.count > 0
                }
              />
            )}
            {leaves && (
              <LeaveGroup
                groupId={access.groupId}
                groupName={access.group.name}
                isOwner={false}
                archived={archived}
                outstanding={outstanding}
                recurring={series?.get(access.participantId ?? "")}
                asRow
              />
            )}
          </SettingsRows>
        </SettingsGroup>
      )}
    </div>
  );
}

/**
 * The way into the days this server kept, with the newest as its value.
 *
 * Before the first night there is nothing to open, and the row says when there
 * will be. What the versions are, and that they are not a backup, is said on
 * their own screen.
 */
function EarlierVersionsRow({
  groupId,
  newest,
}: {
  groupId: string;
  /** Already written out. Null until there is a version to open. */
  newest: string | null;
}) {
  const t = useTranslations("earlierVersions");

  if (newest === null) {
    return (
      <SettingsFactRow
        icon={History}
        label={t("title")}
        summary={t("fromTonight")}
      />
    );
  }
  return (
    <SettingsLinkRow
      href={`/groups/${groupId}/versions`}
      icon={History}
      label={t("title")}
      summary={newest}
    />
  );
}

/** What the reader is not square in, in every currency: it holds them here. */
async function readOutstanding(access: GroupAccess) {
  const [{ currencies }, locale] = await Promise.all([
    loadGroupBalances(access),
    getNumberLocale(),
  ]);
  const open = currencies.flatMap((entry) =>
    entry.balances
      .filter(
        (balance) =>
          balance.participantId === access.participantId &&
          balance.amount !== 0n,
      )
      .map((balance) => ({
        minorUnits: balance.amount.toString(),
        currency: entry.currency,
      })),
  );
  return outstandingFrom(open, locale);
}
