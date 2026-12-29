import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Amount } from "@/components/money/amount";
import { BalanceArrow } from "@/components/money/balance-arrow";
import { TONE, type BalanceTone } from "@/components/money/balance-tone";
import { LABEL } from "@/components/ui/section-heading";
import { cn } from "@/lib/utils";
import { formatMoney, money } from "@/modules/currencies/money";
import { readTotal, type PersonTotalView } from "./person-view";
import { useGroupNames } from "./use-group-names";

/**
 * What two people owe each other over every group they share, a figure to a
 * currency. Two currencies are never one figure.
 *
 * Drawn as a member's page draws the pair in one group (`MemberPosition`):
 * the figure, its arrow, and under them the sentence they stand for.
 *
 * Where repayments run both ways inside one currency, the figure is their
 * difference and the card says what that leaves out: both sides, on a bar
 * that shares one scale, and in words which repayment is made in which group.
 * The same amount each way is a difference of nothing and still two payments
 * to make, so it is said as "CHF 30 each way" and never as settled.
 */
export function BetweenYou({
  name,
  totals,
  numberLocale,
  children,
}: {
  name: string;
  totals: readonly PersonTotalView[];
  /** The reader's notation, for the figures written inside a sentence. */
  numberLocale: string;
  /** What follows the figures on the card, a phone's way to the explanation. */
  children?: ReactNode;
}) {
  const t = useTranslations("people.page");
  const tMember = useTranslations("memberStats");

  return (
    <section className="flex flex-col gap-3 rounded-xl bg-card p-4 shadow-[0_0_0_1px_var(--border)] lg:p-[18px]">
      <h2 className={LABEL}>{tMember("eyebrowBetween")}</h2>
      {totals.length === 0 ? (
        <div className="flex flex-col gap-1">
          <p className="text-xl font-semibold tracking-[-0.02em]">
            {t("nothing")}
          </p>
          <p className="text-sm text-pretty text-muted-foreground">
            {t("nothingBody")}
          </p>
        </div>
      ) : (
        <div
          className={cn(
            "grid gap-4 *:min-w-0 max-lg:*:[&:not(:first-child)]:border-t max-lg:*:[&:not(:first-child)]:pt-4",
            totals.length > 1 && "lg:grid-cols-2 lg:gap-6",
          )}
        >
          {totals.map((total) => (
            <Total
              key={total.currency}
              name={name}
              total={total}
              numberLocale={numberLocale}
            />
          ))}
        </div>
      )}
      {children}
    </section>
  );
}

function Total({
  name,
  total,
  numberLocale,
}: {
  name: string;
  total: PersonTotalView;
  numberLocale: string;
}) {
  const t = useTranslations("people.page");
  const tList = useTranslations("people.list");
  const tMember = useTranslations("memberStats");
  const { tone, net, bothWays } = readTotal(total);
  const { currency } = total;
  const written = (minorUnits: string) =>
    formatMoney(money(BigInt(minorUnits), currency), { locale: numberLocale });

  return (
    <div className="flex flex-col gap-3">
      {tone === "neutral" ? (
        <div className="flex flex-col gap-1">
          <p className="text-2xl font-semibold tracking-[-0.02em] wrap-anywhere">
            {tList("eachWay", { amount: written(total.youOwe) })}
          </p>
          <p className="text-sm font-medium">{t("sameAmount")}</p>
        </div>
      ) : (
        <div className={cn("flex flex-col gap-1", TONE[tone].ink)}>
          <p className="flex items-center gap-1.5 text-2xl font-semibold tracking-[-0.02em]">
            <BalanceArrow tone={tone} className="size-5" />
            <Amount
              minorUnits={net}
              currency={currency}
              className="min-w-0 wrap-anywhere"
            />
          </p>
          <p className="pl-[26px] text-sm font-medium">
            {tone === "positive"
              ? bothWays
                ? t("owedOverall")
                : tMember("heroOwesYou", { name })
              : bothWays
                ? t("oweOverall")
                : tMember("heroYouOweThem", { name })}
          </p>
        </div>
      )}
      {bothWays && (
        <>
          <Sides total={total} />
          <Explained name={name} total={total} written={written} tone={tone} />
        </>
      )}
    </div>
  );
}

/** Both sides from one centre line, each to the larger one's scale. */
function Sides({ total }: { total: PersonTotalView }) {
  const t = useTranslations("people.page");
  const owe = Number(total.youOwe);
  const owed = Number(total.owedToYou);
  const most = Math.max(owe, owed);
  const width = (side: number) => `${Math.max((side / most) * 100, 2)}%`;

  return (
    <div className="flex flex-col gap-2">
      <div aria-hidden="true" className="flex items-center gap-[3px]">
        <span className="flex h-2 flex-1 justify-end rounded-l-full bg-wash-2">
          <span
            className={cn("rounded-l-full", TONE.negative.fill)}
            style={{ width: width(owe) }}
          />
        </span>
        <span className="h-4 w-0.5 rounded-full bg-foreground" />
        <span className="flex h-2 flex-1 rounded-r-full bg-wash-2">
          <span
            className={cn("rounded-r-full", TONE.positive.fill)}
            style={{ width: width(owed) }}
          />
        </span>
      </div>
      <dl className="flex flex-wrap justify-between gap-x-6 gap-y-2">
        <Side
          tone="negative"
          label={t("youOwe")}
          minorUnits={total.youOwe}
          currency={total.currency}
        />
        <Side
          tone="positive"
          label={t("owedToYou")}
          minorUnits={total.owedToYou}
          currency={total.currency}
        />
      </dl>
    </div>
  );
}

function Side({
  tone,
  label,
  minorUnits,
  currency,
}: {
  tone: "positive" | "negative";
  label: string;
  minorUnits: string;
  currency: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col gap-0.5",
        tone === "positive" && "items-end",
      )}
    >
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "flex items-center gap-1 text-sm font-semibold",
          TONE[tone].ink,
        )}
      >
        <BalanceArrow tone={tone} className="size-3.5" />
        <Amount minorUnits={minorUnits} currency={currency} />
      </dd>
    </div>
  );
}

function Explained({
  name,
  total,
  written,
  tone,
}: {
  name: string;
  total: PersonTotalView;
  written: (minorUnits: string) => string;
  tone: BalanceTone;
}) {
  const t = useTranslations("people.page");
  const groupNames = useGroupNames();
  const values = {
    count: total.owedIn.length + total.oweIn.length,
    name,
    owedIn: groupNames(total.owedIn),
    oweIn: groupNames(total.oweIn),
  };
  return (
    <p className="border-t pt-3 text-sm text-pretty">
      {tone === "neutral"
        ? t("bothWaysEven", values)
        : t("bothWays", {
            ...values,
            owed: written(total.owedToYou),
            owe: written(total.youOwe),
          })}
    </p>
  );
}
