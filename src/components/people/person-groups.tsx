import Link from "next/link";
import { useTranslations } from "next-intl";
import { Check, ChevronRight } from "lucide-react";
import {
  PERSON_PARAM,
  withFragment,
} from "@/components/entries/drawer-fragment";
import { settleIntentPath } from "@/components/entries/settle-intent";
import { filterParams, NO_FILTER } from "@/components/expenses/list-filter";
import { withQuery } from "@/components/expenses/list-query";
import { GroupIconTile } from "@/components/groups/group-icon";
import { BalanceAmount } from "@/components/money/amount";
import { TONE, toneFor } from "@/components/money/balance-tone";
import { PUSH } from "@/components/motion/transitions";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { PlaceView } from "./person-view";

/**
 * The groups two people share, each with what is open between them there.
 *
 * This is where a total is settled, a group at a time, because a repayment is
 * an entry in one group's books. On a phone a row opens the person inside that
 * group, which has the buttons, the ways to pay and the entries. A desk has
 * the width for the first and the last of those on the row itself.
 *
 * A group with nothing open keeps its place and says so: after a repayment the
 * row must not move, or the next press lands on another group's.
 */
export function PersonGroups({
  name,
  handle,
  places,
}: {
  /** What the page calls them, against what one group may. */
  name: string;
  handle: string;
  places: readonly PlaceView[];
}) {
  return (
    <ul className="overflow-hidden rounded-xl bg-card shadow-[0_0_0_1px_var(--border)]">
      {places.map((place) => (
        <PlaceRow
          key={place.participantId}
          place={place}
          name={name}
          handle={handle}
        />
      ))}
    </ul>
  );
}

function PlaceRow({
  place,
  name,
  handle,
}: {
  place: PlaceView;
  name: string;
  handle: string;
}) {
  const t = useTranslations("people.page");
  const open = place.amounts.length > 0;
  const facts = [
    place.left && t("leftOpen", { name: place.name }),
    place.name !== name && t("calledHere", { name: place.name }),
  ].filter(Boolean);
  // The words alone, until a sentence follows them.
  const nothing = facts.length > 0 ? `${t("nothing")}.` : t("nothing");
  const notes = open ? facts : [nothing, ...facts];

  return (
    <li className="relative flex items-center gap-3 border-t p-3.5 transition-colors first:border-t-0 motion-reduce:transition-none max-lg:hover:bg-wash-1">
      <GroupIconTile
        icon={place.icon}
        color={place.iconColor}
        name={place.groupName}
        muted={!open}
        className={cn(
          "size-10 rounded-xl",
          open
            ? "bg-accent text-accent-foreground"
            : "bg-wash-2 text-neutral-balance-ink",
        )}
        iconClassName="size-[19px]"
      />
      <div className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
        <Link
          href={`/groups/${place.groupId}/members/${place.participantId}`}
          transitionTypes={PUSH}
          // Below `lg` the link is the whole row, by its `::after`.
          className="line-clamp-2 rounded-sm text-base font-medium tracking-[-0.01em] wrap-anywhere after:absolute after:inset-0 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-lg:focus-visible:ring-0 max-lg:focus-visible:after:ring-2 max-lg:focus-visible:after:ring-ring max-lg:focus-visible:after:ring-inset lg:after:hidden lg:hover:underline"
        >
          {place.groupName}
        </Link>
        {notes.length > 0 && (
          <p className="text-xs text-pretty text-muted-foreground">
            {notes.join(" ")}
          </p>
        )}
        {open && (
          <Link
            href={withQuery(
              `/groups/${place.groupId}/expenses`,
              filterParams({
                ...NO_FILTER,
                people: [place.participantId],
              }).toString(),
            )}
            transitionTypes={PUSH}
            aria-label={t("seeEntriesIn", { group: place.groupName })}
            className="hidden items-center rounded-sm text-xs text-muted-foreground underline decoration-border underline-offset-4 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none lg:-mb-1 lg:inline-flex lg:min-h-6"
          >
            {t("seeEntries")}
          </Link>
        )}
      </div>

      {open ? (
        <div className="flex shrink-0 flex-col items-end gap-1.5 lg:gap-2">
          {place.amounts.map((amount) => (
            <OpenAmount
              key={amount.currency}
              place={place}
              handle={handle}
              {...amount}
            />
          ))}
        </div>
      ) : (
        <Check
          aria-hidden="true"
          className="size-4 shrink-0 text-neutral-balance-ink"
        />
      )}
      <ChevronRight
        aria-hidden="true"
        className="size-4 shrink-0 text-muted-foreground lg:hidden"
      />
    </li>
  );
}

function OpenAmount({
  place,
  handle,
  minorUnits,
  currency,
}: {
  place: PlaceView;
  handle: string;
  minorUnits: string;
  currency: string;
}) {
  const t = useTranslations("settleUp");
  const tHome = useTranslations("dashboard");
  const tone = toneFor(minorUnits);
  const owed = tone === "positive";
  const said = owed ? t("iWasPaid") : t("iPaid", { name: place.name });

  return (
    <div className="flex items-center gap-3">
      <span className="flex flex-col items-end lg:flex-row lg:items-center lg:gap-1.5">
        <BalanceAmount
          minorUnits={minorUnits}
          currency={currency}
          showLabel={false}
          className="text-base whitespace-nowrap lg:text-sm lg:font-semibold [&>svg]:size-[15px]"
        />
        <span aria-hidden="true" className={cn("text-xs", TONE[tone].ink)}>
          {owed ? tHome("wordOwedToYou") : tHome("wordYouOwe")}
        </span>
      </span>
      <Button
        render={
          <Link
            href={withFragment(
              settleIntentPath(place.groupId, {
                fromParticipantId: owed ? place.participantId : place.selfId,
                toParticipantId: owed ? place.selfId : place.participantId,
                currency,
              }),
              { [PERSON_PARAM]: handle },
            )}
            // Several rows say the same few words, so the group goes on after
            // them, and after them it must go: a voice user says what they see.
            aria-label={`${said}, ${place.groupName}`}
          />
        }
        variant="outline"
        className="hidden h-9 max-w-48 min-w-33 rounded-md px-3.5 lg:inline-flex"
      >
        <span className="truncate">{said}</span>
      </Button>
    </div>
  );
}
