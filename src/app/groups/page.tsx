import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Wordmark } from "@/components/brand/wordmark";
import { DeviceGroups } from "@/components/guests/device-groups";
import { FreshnessNotice } from "@/components/offline/freshness-notice";
import { Badge } from "@/components/ui/badge";
import { AreaMessages } from "@/i18n/area-messages";
import { getEnv } from "@/lib/env";
import { getCurrentUser, getDeviceGuestSessions } from "@/lib/security/actor";
import { listDeviceGroups } from "@/modules/guests/device";

/**
 * A guest's home: the groups this browser holds a guest seat in.
 *
 * Boards A1 and A4 of the people-across-groups design. Somebody signed in has
 * a home already and goes to it; their account, not this browser, is what
 * holds their groups. A guest with one group has nothing to choose between
 * and goes straight into it, as a guest always has. Two or more get the list,
 * and none gets the way back: the link again, or an account.
 *
 * Outside the app's shell, as the invite and registration screens are: the
 * shell's sidebar and header are a group's or an account's, and this is
 * neither.
 */

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("guestDevice");
  return { title: t("metaTitle") };
}

export default async function DeviceGroupsPage() {
  if (await getCurrentUser()) redirect("/dashboard");

  const held = await getDeviceGuestSessions();
  const [only] = held;
  if (only && held.length === 1) redirect(`/groups/${only.groupId}`);

  const [groups, t] = await Promise.all([
    listDeviceGroups(held),
    getTranslations("guestDevice"),
  ]);

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-3xl flex-col px-4 pb-8">
      <header className="flex h-(--app-header-h) items-center justify-between gap-3">
        <Wordmark />
        {groups.length > 0 && <Badge variant="outline">{t("badge")}</Badge>}
      </header>
      <main className="flex-1 pt-5">
        <div className="mb-4 empty:mb-0">
          <FreshnessNotice drawnAt={new Date().toISOString()} />
        </div>
        <AreaMessages area="guestDevice">
          <DeviceGroups
            groups={groups}
            registrationAllowed={getEnv().ALLOW_REGISTRATION}
          />
        </AreaMessages>
      </main>
    </div>
  );
}
