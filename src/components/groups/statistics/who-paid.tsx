"use client";

import { useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Amount } from "@/components/money/amount";
import { PUSH } from "@/components/motion/transitions";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";
import type { ReportCurrencyView } from "@/modules/groups/spending-report";
import { CARD, CARD_TITLE, FOCUS, RuledTotal } from "./parts";

type Member = ReportCurrencyView["members"][number];

/** How many people stand before the others wait behind a button. */
const PEOPLE = 6;

/**
 * What each person put on the table, against what was theirs.
 *
 * Neither figure is a debt and neither is coloured like one. Paying more than
 * your share is a habit, and it may have been paid back the same evening: who
 * owes whom is the overview's to say, and the foot of the card leads there.
 */
export function WhoPaid({
  entry,
  groupId,
}: {
  entry: ReportCurrencyView;
  groupId: string;
}) {
  const t = useTranslations("groupStats");
  const [all, setAll] = useState(false);
  const { members, currency } = entry;

  // The reader is always on the first screenful, whatever they paid.
  const folds = !all && members.length > PEOPLE + 1;
  const shown = folds ? leading(members) : members;

  const widest = members.reduce((most, { paid, share }) => {
    const larger = BigInt(paid) > BigInt(share) ? BigInt(paid) : BigInt(share);
    return larger > most ? larger : most;
  }, 0n);
  const placeOf = (amount: string) =>
    widest === 0n ? 0 : Number((BigInt(amount) * 1000n) / widest) / 10;

  return (
    <section className={CARD} aria-label={t("whoTitle")}>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 className={CARD_TITLE}>{t("whoTitle")}</h2>
        <span
          aria-hidden="true"
          className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
        >
          <span className="h-3 w-0.5 bg-foreground" />
          {t("theirShare")}
        </span>
      </div>

      <ul>
        {shown.map((member) => (
          <li key={member.participantId} className="border-t border-border">
            <Link
              href={`/groups/${groupId}/members/${member.participantId}`}
              transitionTypes={PUSH}
              className={cn(
                "-mx-2 flex gap-2.5 px-2 py-3 hover:bg-wash-1",
                FOCUS,
              )}
            >
              <Avatar className="size-7 shrink-0">
                <AvatarFallback
                  hueKey={member.isSelf ? undefined : member.participantId}
                  className={cn(
                    "text-2xs font-semibold",
                    member.isSelf
                      ? "bg-primary/15 text-primary-ink"
                      : "bg-accent text-accent-foreground",
                  )}
                >
                  {member.name.trim().charAt(0).toUpperCase()}
                </AvatarFallback>
              </Avatar>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex min-h-7 items-center justify-between gap-2.5 text-sm">
                  <span className="min-w-0 truncate font-medium">
                    {member.isSelf ? t("you") : member.name}
                  </span>{" "}
                  <Amount
                    minorUnits={member.paid}
                    currency={currency}
                    display="none"
                    className="font-semibold whitespace-nowrap"
                  />
                </span>{" "}
                <span
                  aria-hidden="true"
                  className="relative my-1.5 block h-2 rounded-full bg-wash-2"
                >
                  <span
                    data-slot="paid-bar"
                    className="block h-2 rounded-full bg-chart-1"
                    style={{ width: `${placeOf(member.paid)}%` }}
                  />
                  {/* Ringed in the card's own colour, or it is lost on a bar
                      nearly as dark as it is. */}
                  <span
                    data-slot="share-tick"
                    className="absolute -top-1 h-4 w-0.5 -translate-x-1/2 bg-foreground ring-2 ring-card"
                    style={{ left: `${placeOf(member.share)}%` }}
                  />
                </span>{" "}
                <span className="mt-0.5 text-xs text-muted-foreground">
                  <Difference member={member} currency={currency} />
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>

      {folds && (
        <button
          type="button"
          onClick={() => setAll(true)}
          className={cn(
            "min-h-11 border-t border-border text-left text-sm font-medium hover:underline",
            FOCUS,
          )}
        >
          {t("showEveryone", { count: members.length })}
        </button>
      )}

      <p className="mt-auto flex items-baseline justify-between gap-3 border-t border-foreground pt-2.5 text-sm font-semibold">
        <span>{t("total")}</span>
        <RuledTotal minorUnits={entry.totalSpent} currency={currency} />
      </p>

      <p className="mt-3.5 text-xs leading-relaxed text-muted-foreground">
        {t.rich("beforeRepayments", {
          link: (chunks) => (
            <Link
              href={`/groups/${groupId}`}
              transitionTypes={PUSH}
              className={cn(
                "tap-target font-medium text-foreground underline underline-offset-2",
                FOCUS,
              )}
            >
              {chunks}
            </Link>
          ),
        })}
      </p>
    </section>
  );
}

/** How far what somebody paid is from what was theirs, said in words. */
function Difference({
  member,
  currency,
}: {
  member: Member;
  currency: string;
}) {
  const t = useTranslations("groupStats");
  const difference = BigInt(member.paid) - BigInt(member.share);
  if (difference === 0n) return t(member.isSelf ? "evenYours" : "evenTheirs");
  const above = difference > 0n;
  const key = member.isSelf
    ? above
      ? "aboveYours"
      : "belowYours"
    : above
      ? "aboveTheirs"
      : "belowTheirs";
  return t.rich(key, {
    amount: () => (
      <Amount
        minorUnits={(above ? difference : -difference).toString()}
        currency={currency}
        display="none"
        className="whitespace-nowrap"
      />
    ),
  });
}

function leading(members: readonly Member[]): readonly Member[] {
  const first = members.slice(0, PEOPLE);
  const self = members.find((member) => member.isSelf);
  return self === undefined || first.includes(self)
    ? first
    : [...first.slice(0, PEOPLE - 1), self];
}
