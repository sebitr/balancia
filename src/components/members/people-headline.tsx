"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useNumberLocale } from "@/i18n/format-context";
import { formatMoney, money } from "@/modules/currencies/money";
import type { RemindRecipient } from "@/modules/reminders/types";
import type { PersonView } from "./people-card";
import type { PeopleLedger } from "./people-ledger";

type Sum = { readonly minorUnits: string; readonly currency: string };

/** What a list of debts comes to, per currency, in the order first met. */
function perCurrency(recipients: readonly RemindRecipient[]): Sum[] {
  const sums = new Map<string, bigint>();
  for (const { amount, currency } of recipients.flatMap((one) => one.debts)) {
    sums.set(currency, (sums.get(currency) ?? 0n) + BigInt(amount));
  }
  return [...sums].map(([currency, sum]) => ({
    minorUnits: sum.toString(),
    currency,
  }));
}

/**
 * The first line of the People screen: who owes the reader and how much, or
 * where the reader stands when nobody does.
 *
 * One or two people are named and more are counted. Several currencies are
 * listed and never added up. On a phone the figure takes a line of its own;
 * it is the same sentence, broken by its markup rather than written twice.
 */
export function PeopleHeadline({
  id,
  people,
  viewerId,
  recipients,
  ledger,
}: {
  id: string;
  people: readonly PersonView[];
  viewerId: string | null;
  recipients: readonly RemindRecipient[];
  ledger: PeopleLedger | null;
}) {
  const t = useTranslations("membersPage.headline");
  const format = useFormatter();
  const locale = useNumberLocale();

  const figures = (sums: readonly Sum[]) =>
    format.list(
      sums.map(({ minorUnits, currency }) => {
        const value = BigInt(minorUnits);
        return formatMoney(money(value < 0n ? -value : value, currency), {
          locale,
        });
      }),
    );
  const figure = (chunks: React.ReactNode) => (
    <span className="block text-lg font-semibold text-foreground tabular-nums lg:inline">
      {chunks}
    </span>
  );

  const mine =
    people.find((person) => person.id === viewerId)?.balances ?? null;
  const owing = mine?.filter(({ minorUnits }) => BigInt(minorUnits) < 0n) ?? [];

  const sentence =
    recipients.length > 0
      ? t.rich("owed", {
          count: recipients.length,
          names: format.list(recipients.map(({ name }) => name)),
          amount: figures(perCurrency(recipients)),
          figure,
        })
      : owing.length > 0
        ? t.rich("youOwe", { amount: figures(owing), figure })
        : mine && mine.length > 0
          ? t.rich("youGetBack", { amount: figures(mine), figure })
          : !ledger
            ? t("people", { count: people.length })
            : people.every((person) => person.balances.length === 0)
              ? t("allSettled")
              : mine
                ? t("youSettled")
                : t("people", { count: people.length });
  // A sentence with no figure in it is the headline itself, at both widths.
  const plain = typeof sentence === "string";

  return (
    <div className="min-w-0 flex-1">
      <h2
        id={id}
        className={
          plain
            ? "text-lg font-semibold tracking-tight text-pretty"
            : "text-sm text-pretty text-muted-foreground lg:text-lg lg:font-semibold lg:tracking-tight lg:text-foreground"
        }
      >
        {sentence}
      </h2>
      <p className="hidden text-sm text-muted-foreground lg:block">
        {ledger
          ? t("spent", {
              amount: figures(ledger.spent),
              count: people.length,
            })
          : t("nothingSpent")}
      </p>
    </div>
  );
}
