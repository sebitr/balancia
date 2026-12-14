import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Wordmark } from "@/components/brand/wordmark";
import { BringGroupsScreen } from "@/components/guests/bring-groups-screen";
import { AreaMessages } from "@/i18n/area-messages";
import { getCurrentUser } from "@/lib/security/actor";
import { listBringableSeats } from "@/modules/guests/bring";

/**
 * "Bring your groups into your account", on a page of its own.
 *
 * Boards B1–B3 of the people-across-groups design. Home sends an account
 * here after it has signed in on a device that holds guest seats (see
 * `offerGuestSeats`); the onboarding flow shows the same checklist as one of
 * its own screens instead. Nothing is linked by arriving, and the page may be
 * opened as often as anybody likes: the checklist only ever lists the seats
 * this browser's cookie holds and the places the account's verified address
 * finds, and only Confirm links any of them.
 *
 * Outside the app's shell, as the invite and registration screens are: the
 * sidebar would offer a way round a question that takes one press to answer.
 */

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("bringGroups");
  return { title: t("metaTitle"), robots: { index: false, follow: false } };
}

export default async function BringGroupsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in");

  const seats = await listBringableSeats(user.userId);
  // Nothing on this device to bring, or no longer: Home is where it goes.
  if (seats.length === 0) redirect("/dashboard");

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="border-b">
        <div className="mx-auto flex h-(--app-header-h) w-full max-w-5xl items-center justify-between gap-3 px-4 md:px-8">
          <Wordmark />
          <span className="truncate text-sm font-medium">{user.name}</span>
        </div>
      </header>
      <main className="flex flex-1 flex-col px-4 py-5 md:px-8 md:py-14">
        <div className="mx-auto flex w-full max-w-[40rem] flex-1 flex-col md:flex-none md:rounded-2xl md:bg-card md:p-8 md:ring-1 md:ring-border">
          <AreaMessages area="bringGroups">
            <BringGroupsScreen
              seats={seats}
              accountName={user.name}
              accountEmail={user.email}
            />
          </AreaMessages>
        </div>
      </main>
    </div>
  );
}
