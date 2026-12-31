import type { Metadata } from "next";
import { cache } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ArrowLeft } from "lucide-react";
import { GroupIconTile } from "@/components/groups/group-icon";
import { KnownFace } from "@/components/members/known-people";
import { POP, PUSH } from "@/components/motion/transitions";
import { BetweenYou } from "@/components/people/between-you";
import { Fold } from "@/components/people/fold";
import { HowCalculated } from "@/components/people/how-calculated";
import { PersonGroups } from "@/components/people/person-groups";
import {
  HOME_BY_PERSON,
  toPersonRow,
  toPlaceView,
  type PlaceView,
} from "@/components/people/person-view";
import { SECTION_HEADING } from "@/components/ui/section-heading";
import { getNumberLocale } from "@/i18n/preferences";
import { getCurrentUser } from "@/lib/security/actor";
import { cn } from "@/lib/utils";
import { getUserPreferredCurrency } from "@/modules/auth/service";
import { loadPerson } from "@/modules/balances/people";

/**
 * One person, and what is between them and the reader in every group the two
 * share (`docs/design/people-across-groups.md` §12).
 *
 * The figures at the top answer "are we square?". The list under them is where
 * something is done about it, one group at a time, since a repayment belongs
 * to one group's books. There is no button for the whole sum and there must
 * not be one: nothing here could say which group the money was for.
 *
 * The address names one of the person's places, never their account, and works
 * for whoever shares an open or archived group with that place. Everybody else
 * gets the same not-found page as for an id nobody has.
 *
 * On a phone the explanation is a sheet; from `lg` it is on the page, beside
 * the figures once there is room for two columns.
 */

/** Once for the title and the page. */
const readPerson = cache(async (handle: string) => {
  const user = await getCurrentUser();
  // The layout has already redirected when there is no user.
  if (!user) return null;
  return loadPerson(user.userId, handle, {
    displayCurrency: await getUserPreferredCurrency(user.userId),
  });
});

export async function generateMetadata({
  params,
}: PageProps<"/people/[handle]">): Promise<Metadata> {
  const person = await readPerson((await params).handle);
  if (!person) notFound();
  return { title: person.name };
}

export default async function PersonPage({
  params,
}: PageProps<"/people/[handle]">) {
  const { handle } = await params;
  const [person, t, numberLocale] = await Promise.all([
    readPerson(handle),
    getTranslations("people.page"),
    getNumberLocale(),
  ]);
  if (!person) notFound();

  const { name } = person;
  const { totals } = toPersonRow(person);
  const places = person.places.map(toPlaceView);
  const archived = person.archived.map(toPlaceView);

  const explanation = (
    <div className="flex flex-col gap-3 text-sm text-pretty text-muted-foreground">
      <p>{t("howPlan", { name })}</p>
      <p>{t("howMoves", { name })}</p>
      {totals.length > 1 && <p>{t("howCurrencies")}</p>}
    </div>
  );

  return (
    <div
      data-layout="wide"
      className="flex flex-col gap-5 pb-[max(1rem,env(safe-area-inset-bottom))] lg:mx-auto lg:w-full lg:max-w-3xl lg:gap-[26px] xl:max-w-none"
    >
      <header className="flex items-center gap-2">
        <Link
          href={HOME_BY_PERSON}
          transitionTypes={POP}
          aria-label={t("back")}
          className="tap-target flex size-8.5 shrink-0 items-center justify-center rounded-full text-foreground transition-colors hover:bg-wash-2 focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none"
        >
          <ArrowLeft aria-hidden="true" className="size-4.5" />
        </Link>
        <KnownFace person={person} className="size-10" />
        <div className="flex min-w-0 flex-col pl-0.5">
          <h1 className="line-clamp-2 font-heading text-xl leading-tight font-semibold tracking-[-0.01em] wrap-anywhere">
            {name}
          </h1>
          <p className="text-xs text-muted-foreground">
            {t(person.guest ? "guestWithYou" : "withYou", {
              count: places.length,
            })}
          </p>
        </div>
      </header>

      <div className="flex flex-col gap-5 lg:gap-[26px] xl:grid xl:grid-cols-[minmax(0,1fr)_21.25rem] xl:items-start xl:gap-8">
        <div className="flex min-w-0 flex-col gap-5 lg:gap-[26px]">
          <BetweenYou name={name} totals={totals} numberLocale={numberLocale}>
            {totals.length > 0 && (
              <HowCalculated title={t("howTitle")} dismiss={t("gotIt")}>
                {explanation}
              </HowCalculated>
            )}
          </BetweenYou>

          {places.length > 0 && (
            <section>
              <h2 className={cn(SECTION_HEADING, "pb-2.5")}>
                {totals.length > 0 ? t("settleInEach") : t("byGroup")}
              </h2>
              <PersonGroups name={name} handle={handle} places={places} />
            </section>
          )}

          {archived.length > 0 && (
            <Fold label={t("archived")}>
              <ArchivedPlaces places={archived} />
            </Fold>
          )}
        </div>

        {totals.length > 0 && (
          <aside className="hidden flex-col gap-2.5 lg:flex xl:pt-1">
            <h2 className={SECTION_HEADING}>{t("howTitle")}</h2>
            {explanation}
          </aside>
        )}
      </div>
    </div>
  );
}

/**
 * Groups that are over, by name alone. Their books are not read, here or on
 * Home, so nothing is said about money: not a figure, and not that there is
 * none.
 */
function ArchivedPlaces({ places }: { places: readonly PlaceView[] }) {
  return (
    <ul>
      {places.map((place) => (
        <li key={place.participantId} className="border-t">
          <Link
            href={`/groups/${place.groupId}/members/${place.participantId}`}
            transitionTypes={PUSH}
            className="flex items-center gap-3 py-3 transition-colors hover:bg-wash-1 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none"
          >
            <GroupIconTile
              icon={place.icon}
              color={place.iconColor}
              name={place.groupName}
              muted
              className="size-10 rounded-xl bg-wash-2 text-neutral-balance-ink lg:size-9"
              iconClassName="size-[19px]"
            />
            <span className="min-w-0 flex-1 truncate text-base font-medium">
              {place.groupName}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
