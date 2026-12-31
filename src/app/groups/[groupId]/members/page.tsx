import type { Metadata } from "next";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { GroupLinkRow } from "@/components/groups/group-link-row";
import { hasJoined } from "@/components/members/access";
import { PeopleCard, type PersonView } from "@/components/members/people-card";
import { peopleLedger } from "@/components/members/people-ledger";
import { inReadingOrder } from "@/components/members/reading-order";
import { LiveChanges } from "@/components/groups/live-changes";
import { requireGroupAccess } from "@/lib/actions";
import { runningSeriesByPerson } from "@/modules/recurring/service";
import { nameInGroup } from "@/lib/security/authorization";
import { describeJoinLink } from "@/lib/security/join-link";
import { loadGroupBalances } from "@/modules/balances/service";
import {
  listParticipants,
  type ParticipantSummary,
} from "@/modules/groups/service";
import { seatsWithPayoutsFor } from "@/modules/payouts/seat";
import { listRemindRecipients } from "@/modules/reminders/service";
import { readGroupMark } from "@/modules/live/mark";

/**
 * Who shares the expenses in this group, where each of them stands, and who
 * cannot see it yet.
 *
 * This Server Component owns the facts and `PeopleCard` below owns the screen:
 * the headline, the two lists and which row is open. Balances arrive as
 * minor-unit strings per currency and are never collapsed into one number.
 *
 * The figures come off the balances the overview reads too, so a row costs no
 * query of its own beyond the reminder list, which is empty — and free — for a
 * reader nobody owes.
 *
 * The group-wide link closes the list of people who are not in yet, as one
 * row. Settings is where it is *administered*; this is where the question that
 * reaches for it gets asked — a row saying somebody has no way in yet is the
 * whole reason anyone wants the link — and sending a reader to another screen
 * to answer it was two taps for the one thing the two screens have in common.
 */

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("membersPage");
  return { title: t("title") };
}

/** Which of the three access states a person is in. */
function accessOf(participant: ParticipantSummary): PersonView["access"] {
  if (participant.userId) return "account";
  return participant.hasActiveInvitation ? "link" : "none";
}

export default async function MembersPage({
  params,
}: PageProps<"/groups/[groupId]/members">) {
  const { groupId } = await params;
  const access = await requireGroupAccess(groupId);
  // Before anything it is about to show; see `readGroupMark`.
  const mark = await readGroupMark(access, "all");

  // The link is read only for the readers who could do anything with it; the
  // rest of the group pays nothing for a card they are not shown. Nobody can
  // in an archived group: it is closed to newcomers, and its link is refused.
  const invites =
    access.permissions.manageGroupLink && access.group.archivedAt === null;
  const [participants, balances, joinLink, recipients, payouts, series] =
    await Promise.all([
      listParticipants(access.groupId),
      loadGroupBalances(access),
      invites ? describeJoinLink(access.groupId) : null,
      // The same list the settle screen's Remind reads; it shares this render's
      // balances rather than reading them again.
      listRemindRecipients(access),
      seatsWithPayoutsFor(access),
      runningSeriesByPerson(access.groupId),
    ]);

  /*
   * Every currency this person is not square in. A group can hold balances in
   * several at once, so this is a list: "settle up first" has to name all of
   * what is outstanding, not whichever currency happened to sort first.
   */
  const outstanding = new Map<
    string,
    { minorUnits: string; currency: string }[]
  >();
  for (const entry of balances.currencies) {
    for (const balance of entry.balances) {
      if (balance.amount === 0n) continue;
      const list = outstanding.get(balance.participantId) ?? [];
      list.push({
        minorUnits: balance.amount.toString(),
        currency: entry.currency,
      });
      outstanding.set(balance.participantId, list);
    }
  }

  /*
   * Addresses are for the people who signed in, never for a guest link.
   *
   * A link is a bearer credential that gets forwarded, and the address on a
   * row is the owner's sign-in address or one somebody typed for a person who
   * is not on the app — neither is the business of whoever the link reached.
   * Everything a guest reader needs from a row survives without it: the name,
   * and whether they have an account, which `access` below already says.
   */
  const showsEmail = access.actor.kind !== "guest";

  // One instant for the whole render, so everything the screen says about time
  // is a subtraction the browser can repeat and get the same answer.
  const now = new Date();

  const unordered: PersonView[] = participants.map((participant) => ({
    id: participant.id,
    name: participant.displayName,
    email: showsEmail ? (participant.email ?? "") : "",
    isOwner: participant.role === "owner",
    access: accessOf(participant),
    awaitingAnswer: participant.awaitingAnswer,
    savedPayouts: payouts.has(participant.id),
    recurring: series.get(participant.id),
    link:
      participant.hasActiveInvitation && participant.invitationCreatedAt
        ? {
            createdAt: participant.invitationCreatedAt.toISOString(),
            expiresAt: participant.invitationExpiresAt?.toISOString() ?? null,
            lastUsedAt: participant.invitationLastUsedAt?.toISOString() ?? null,
            expired:
              participant.invitationExpiresAt !== null &&
              participant.invitationExpiresAt <= now,
          }
        : null,
    balances: outstanding.get(participant.id) ?? [],
  }));

  const [t, locale, format] = await Promise.all([
    getTranslations("membersPage"),
    getLocale(),
    getFormatter(),
  ]);
  const people = inReadingOrder(unordered, access.participantId, locale);

  const ledger = peopleLedger(
    balances.spendingFacts,
    participants.map((participant) => participant.id),
    access.group.currencyMode === "converted"
      ? access.group.baseCurrency
      : null,
    balances.currencies,
  );

  const senderName = nameInGroup(access);

  return (
    <>
      <LiveChanges
        groupId={groupId}
        mark={mark}
        path={`/groups/${groupId}/members`}
      />
      {/* `data-layout="wide"` asks the screen for its room (see `Screen`). */}
      <div data-layout="wide" className="flex flex-col gap-[18px]">
        <PeopleCard
          groupId={access.groupId}
          groupName={access.group.name}
          archived={access.group.archivedAt !== null}
          people={people}
          viewerId={access.participantId}
          canManage={access.permissions.manageParticipants}
          canInvite={access.permissions.manageInvitations}
          canRemove={access.permissions.removeParticipants}
          canLeave={access.permissions.leaveGroup}
          canEmail={showsEmail}
          ledger={ledger}
          recipients={recipients}
          senderName={senderName}
          now={now.toISOString()}
          groupLink={
            invites ? (
              <GroupLinkRow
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
                everyoneIsIn={people.every(hasJoined)}
                now={now.toISOString()}
              />
            ) : null
          }
        />

        <div className="flex flex-col gap-1.5 px-1 text-xs text-pretty text-muted-foreground">
          {ledger && ledger.others.length > 0 && (
            <p>
              {t("table.footerCurrencies", {
                currency: ledger.currency,
                others: format.list(ledger.others),
              })}
            </p>
          )}
          <p>{t("footnote")}</p>
        </div>
      </div>
    </>
  );
}
