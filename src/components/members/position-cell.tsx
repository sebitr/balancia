"use client";

import { useTranslations } from "next-intl";
import { Amount } from "@/components/money/amount";
import { TONE, toneFor } from "@/components/money/balance-tone";
import { cn } from "@/lib/utils";
import type { PersonView } from "./people-card";

/**
 * Where somebody stands, at the end of their row on both widths.
 *
 * The figure with its sign and the word under it, both in the tone's ink. One
 * of them per currency the person is not square in, on one line each once
 * there are several, so a row in two currencies is not four lines tall.
 * Somebody square in all of them is "Settled up" in the neutral ink, never a
 * zero.
 */
export function PositionCell({
  person,
  isSelf,
}: {
  person: PersonView;
  isSelf: boolean;
}) {
  const t = useTranslations("membersPage.table");
  const tMoney = useTranslations("money");

  if (person.balances.length === 0) {
    return (
      <span
        className={cn(
          "text-sm font-medium whitespace-nowrap",
          TONE.neutral.ink,
        )}
      >
        {tMoney("settledUpBadge")}
      </span>
    );
  }

  const several = person.balances.length > 1;
  return (
    <span className="flex flex-col items-end gap-0.5">
      {person.balances.map(({ minorUnits, currency }) => {
        const tone = toneFor(minorUnits);
        const word = !isSelf
          ? tMoney(TONE[tone].labelKey)
          : t(tone === "positive" ? "youGetBack" : "youOwe");
        return (
          <span
            key={currency}
            className={cn(
              "flex items-end whitespace-nowrap",
              several ? "items-baseline gap-1.5" : "flex-col",
              TONE[tone].ink,
            )}
          >
            <Amount
              minorUnits={minorUnits}
              currency={currency}
              signDisplay="exceptZero"
              className={cn("font-semibold", several ? "text-sm" : "text-base")}
            />{" "}
            <span className="text-xs font-medium">{word}</span>
          </span>
        );
      })}
    </span>
  );
}
