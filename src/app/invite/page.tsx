import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { OnboardingFlow } from "@/components/onboarding/onboarding-flow";
import { GuestArrivalToast } from "@/components/guests/guest-arrival-toast";
import { getDateFormatter } from "@/i18n/preferences";
import { requireGroupAccess } from "@/lib/actions";
import { getCurrentActor, getDeviceGuestSessions } from "@/lib/security/actor";
import { getEnv } from "@/lib/env";
import { describeGuestSession } from "@/modules/guests/service";
import { loadDeviceGroupLinks } from "@/modules/guests/device";
import { loadProfileSetup } from "@/modules/profile/setup";
import { loadGroupOverview } from "@/modules/groups/overview";
import { loadJoinSummary } from "@/modules/join/service";

/**
 * Where an invitation link lands.
 *
 * The token is already gone by the time this renders: `/join/[token]` spends
 * it, sets the session cookie and redirects here, so the address bar, history
 * and any referrer carry nothing. This screen reads that cookie and does the
 * introducing — who invited them, what the group is, what they are owed — and
 * then hands over to the onboarding flow.
 *
 * This is the *personal* arrival: the link was addressed to one person, so the
 * group already knows a name for them and there is nothing to identify. What
 * is left to ask is only how they want to be kept — an account, a sign-in, or
 * a guest session that stays in this browser. All three keep what the guest
 * session is already holding; none of them strands anything.
 */

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("invite");
  return { title: t("metaTitle") };
}

export default async function InvitePage() {
  const actor = await getCurrentActor();
  // Somebody with no session at all reached this URL without a link.
  if (!actor) redirect("/join/error?reason=invalid");

  /*
   * A signed-in reader, which is two situations and not one.
   *
   * Either they arrived already signed in — nothing here is for them — or they
   * signed in a moment ago from inside the flow, and this render is the one
   * every Server Action triggers on the page it was called from. There is no
   * guest cookie left to load a group from in either case, so this hands the
   * flow an empty one: it captured the group on its first render and is still
   * holding it. Redirecting here instead, which is what this used to do, threw
   * people from their own arrival screen to the dashboard.
   */
  if (actor.kind === "user") {
    // The second of those two situations is what the profile is for: somebody
    // who signed in from inside the flow and is still standing on it. The
    // checklist a screen away should not ask them for a photo they have.
    const profile = await loadProfileSetup(actor.userId);
    return (
      <OnboardingFlow
        arrival="personal"
        group={null}
        account={{ name: actor.name, email: actor.email }}
        profile={profile}
      />
    );
  }

  const access = await requireGroupAccess(actor.groupId);
  const [overview, invitation, summary, held] = await Promise.all([
    loadGroupOverview(access),
    describeGuestSession(actor.sessionId),
    loadJoinSummary(actor.groupId),
    getDeviceGuestSessions(),
  ]);

  /*
   * The other groups this browser already held as a guest when the link was
   * opened. The link was added beside them, not in their place, and the
   * arrival says so by naming them (board A2). Their names only: what this
   * session may read of another group is nothing, and a name is what the
   * guest's own cookie already told them.
   */
  const otherNames = (
    await loadDeviceGroupLinks(held, { except: access.groupId })
  ).map((group) => group.name);
  const [tDevice, format] = await Promise.all([
    getTranslations("guestDevice"),
    getFormatter(),
  ]);

  const dates = await getDateFormatter();
  const env = getEnv();

  // One currency, one position: the case a sentence can carry. A group kept in
  // several is shown its largest, which is the one worth losing sleep over.
  const position = overview.positions[0] ?? null;

  return (
    <>
      {otherNames.length > 0 && (
        <GuestArrivalToast
          groupId={access.groupId}
          message={tDevice("arrived", { group: access.group.name })}
          description={tDevice("othersStay", {
            count: otherNames.length,
            groups: format.list(otherNames, { type: "conjunction" }),
          })}
        />
      )}
      <OnboardingFlow
        arrival="personal"
        inviterName={invitation.inviterName}
        knownName={actor.displayName}
        registrationAllowed={env.ALLOW_REGISTRATION}
        codeSignupAvailable={env.smtpEnabled}
        group={{
          groupId: access.groupId,
          summary: {
            groupName: summary.groupName,
            participantCount: summary.participantCount,
            expenseCount: summary.expenseCount,
            since: summary.since ? dates.plain(summary.since) : null,
            totals: summary.totals.map((total) => ({
              currency: total.currency,
              minorUnits: total.amount.toString(),
            })),
            faces: summary.faces.map((face) => face.displayName),
          },
          position: position
            ? {
                currency: position.currency,
                minorUnits: position.amount.toString(),
              }
            : null,
          // The settle-up prompt reads a payout method that does not exist in
          // the schema yet, so nothing raises one here.
          settleRequest: null,
        }}
      />
    </>
  );
}
