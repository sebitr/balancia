import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import {
  ArrowRight,
  ArrowRightLeft,
  CircleCheck,
  Clock,
  Info,
  Receipt,
  Repeat,
} from "lucide-react";
import { TONE, toneFor } from "@/components/money/balance-tone";
import { getDateFormatter, getNumberLocale } from "@/i18n/preferences";
import { cn } from "@/lib/utils";
import { formatMoney, money } from "@/modules/currencies/money";
import type { MergePreview } from "@/modules/groups/merge";
import { NameChoice } from "./name-choice";
import { LABEL, SECTION_HEADING } from "@/components/ui/section-heading";

/**
 * What a merge of two places moves, F2 of board F — and the same body inside
 * F3's cards, where the person asked reads it before answering.
 *
 * Drawn on the server from `previewMerge`, which names places and never an
 * account. Every figure takes its tone from `TONE`, with its sign and a word
 * beside it, so the colour never says it alone; the accent paints nothing
 * here but the radio.
 *
 * `note` is the one paragraph that differs by who reads it and why:
 *  - `ownerWillBeAsked`: the account holder's own preview of a merge with a
 *    conflict — an owner is asked, and the reasons are listed.
 *  - `clean`: no conflict, so the account holder's press finishes it.
 *  - `askedAsOwner`: F3, an owner reading the reasons they are asked.
 *  - `askedAsAccount`: F3, the account holder asked about an owner's merge.
 *  - `none`: an owner's own preview, whose button says who is asked.
 */
export type MergeNote =
  "ownerWillBeAsked" | "clean" | "askedAsOwner" | "askedAsAccount" | "none";

export async function MergePreviewBody({
  preview,
  you,
  nameChoice,
  note,
  heading,
  columns = false,
}: {
  preview: MergePreview;
  /** The reader's own place, which reads "you". */
  you: string | null;
  /** Whether the reader chooses the name that stays (the account holder). */
  nameChoice: boolean;
  note: MergeNote;
  /** Rendered above the places; F3's card puts its own title there. */
  heading?: ReactNode;
  /**
   * Two columns from `lg` up, as the 1280 frame draws the page: who and where
   * they stand on the left, what moves and who is asked on the right. A card
   * in the inbox stays one column at every width.
   */
  columns?: boolean;
}) {
  const t = await getTranslations("mergePlaces");
  const tMoney = await getTranslations("money");
  const tDashboard = await getTranslations("dashboard");
  const tList = await getTranslations("expensesList");
  const locale = await getNumberLocale();
  const dates = await getDateFormatter();

  const from = preview.merged.name;
  const to = preview.kept.name;
  const amount = (minorUnits: string, currency: string) => {
    const value = BigInt(minorUnits);
    return formatMoney(money(value < 0n ? -value : value, currency), {
      locale,
    });
  };

  const name = (id: string, plain: string) =>
    id === you ? (
      <>
        {plain}{" "}
        <span className="font-normal text-muted-foreground">{t("you")}</span>
      </>
    ) : (
      plain
    );

  /** A balance with its sign, tone and word: never colour alone. */
  const figure = (
    minorUnits: string,
    currency: string,
    isYou: boolean,
    tail?: string,
  ) => {
    const tone = toneFor(minorUnits);
    const word =
      tone === "neutral"
        ? tMoney("settledUp")
        : isYou
          ? tone === "positive"
            ? tDashboard("wordOwedToYou")
            : tDashboard("wordYouOwe")
          : tMoney(TONE[tone].labelKey);
    return (
      <span className="flex flex-col">
        <span
          className={cn("text-sm font-medium tabular-nums", TONE[tone].ink)}
        >
          {tone === "neutral" ? "" : `${TONE[tone].sign} `}
          {amount(minorUnits, currency)}
        </span>
        <span className={cn("text-xs", TONE[tone].ink)}>
          {tail ? `${word} · ${tail}` : word}
        </span>
      </span>
    );
  };

  const keptCurrencies = preview.keptPositions.length
    ? preview.keptPositions
    : [];
  const sharedRepayments = preview.conflicts.repayments;
  const movingRepayments = Math.max(
    0,
    preview.counts.repayments - sharedRepayments.length,
  );
  const reasons = [
    ...preview.conflicts.expenses.map((expense) =>
      t("sharedExpense", { expense }),
    ),
    ...preview.conflicts.recurring.map((expense) =>
      t("sharedExpense", { expense }),
    ),
    ...sharedRepayments.map((repayment) =>
      t("paidAmount", {
        from: repayment.fromMerged ? from : to,
        to: repayment.fromMerged ? to : from,
        amount: amount(repayment.amount, repayment.currency),
      }),
    ),
  ];
  const ownerName = preview.ownerName ?? "";
  // On its own screen these head the page; in a notification they sit in a card.
  const headingClass = columns ? SECTION_HEADING : LABEL;

  return (
    <div
      className={cn(
        "flex flex-col gap-5",
        columns && "lg:grid lg:grid-cols-2 lg:items-start lg:gap-6",
      )}
    >
      {heading}
      <div className="flex min-w-0 flex-col gap-5">
        <section className="flex flex-col gap-2">
          <h2 className={headingClass}>{t("places")}</h2>
          <ul className={LIST}>
            <li className="flex items-center gap-3 px-3.5 py-3">
              <Face name={from} />
              <span className="min-w-0 flex-1 truncate text-sm font-semibold">
                {from}
              </span>
              <Badge outline>{t("mergedIn")}</Badge>
            </li>
            <li className="flex items-center gap-3 px-3.5 py-3">
              <Face name={to} />
              <span className="min-w-0 flex-1 truncate text-sm font-semibold">
                {name(preview.kept.id, to)}
              </span>
              <Badge>{t("kept")}</Badge>
            </li>
          </ul>
        </section>

        {nameChoice && from !== to && (
          <NameChoice
            kept={to}
            merged={from}
            legend={t("nameThatStays")}
            legendClassName={headingClass}
            keptCaption={t("nameOfKept")}
          />
        )}

        <section className="flex flex-col gap-2">
          <h2 className={headingClass}>
            {t("balancesIn", { group: preview.groupName })}
          </h2>
          <div role="table" className={LIST}>
            <div
              role="row"
              className={cn(
                ROW,
                "py-2 text-xs font-medium tracking-[0.04em] text-muted-foreground uppercase",
              )}
            >
              <span role="columnheader">
                <span className="sr-only">{t("places")}</span>
              </span>
              <span role="columnheader">{t("before")}</span>
              <span role="columnheader">{t("after")}</span>
            </div>
            {keptCurrencies.map((position) => (
              <div role="row" key={`kept-${position.currency}`} className={ROW}>
                <span role="cell" className={WHO}>
                  <Face name={to} small />
                  <span className="truncate">{name(preview.kept.id, to)}</span>
                </span>
                <span role="cell">
                  {figure(
                    position.before,
                    position.currency,
                    preview.kept.id === you,
                  )}
                </span>
                <span role="cell">
                  {figure(
                    position.after,
                    position.currency,
                    preview.kept.id === you,
                  )}
                </span>
              </div>
            ))}
            {preview.mergedPositions.map((position) => (
              <div
                role="row"
                key={`merged-${position.currency}`}
                className={ROW}
              >
                <span role="cell" className={WHO}>
                  <Face name={from} small />
                  <span className="truncate">{from}</span>
                </span>
                <span role="cell">
                  {figure(position.before, position.currency, false)}
                </span>
                <span role="cell" className="flex flex-col">
                  <span className="text-sm text-muted-foreground">—</span>
                  <span className="text-xs text-muted-foreground">
                    {t("mergedIn")}
                  </span>
                </span>
              </div>
            ))}
            {preview.others.flatMap((other) =>
              other.positions.map((position) => (
                <div
                  role="row"
                  key={`${other.id}-${position.currency}`}
                  className={ROW}
                >
                  <span role="cell" className={WHO}>
                    <Face name={other.name} small />
                    <span className="truncate">
                      {name(other.id, other.name)}
                    </span>
                  </span>
                  <span role="cell">
                    {figure(
                      position.amount,
                      position.currency,
                      other.id === you,
                    )}
                  </span>
                  <span role="cell">
                    {figure(
                      position.amount,
                      position.currency,
                      other.id === you,
                      t("unchanged"),
                    )}
                  </span>
                </div>
              )),
            )}
          </div>
          <p
            className={cn(
              "flex items-center gap-2 rounded-xl px-3.5 py-2.5 text-sm font-medium",
              TONE.positive.tint,
            )}
          >
            <CircleCheck
              aria-hidden="true"
              className={cn("size-4 shrink-0", TONE.positive.ink)}
            />
            {t("nobodyElse")}
          </p>
        </section>
      </div>

      <div className="flex min-w-0 flex-col gap-5">
        <section className="flex flex-col gap-2">
          <h2 className={headingClass}>{t("whatMoves")}</h2>
          <ul className={LIST}>
            {preview.counts.expenses > 0 && (
              <Move
                icon={<Receipt />}
                title={t("expenses", { count: preview.counts.expenses })}
              >
                <span className="text-xs text-muted-foreground">
                  {preview.sharedExpenses.length > 0
                    ? t("expensesMove", { from, to })
                    : t("shareMoves", { from, to })}
                </span>
                {preview.sharedExpenses.map((expense, index) => {
                  const together = (
                    BigInt(expense.keptShare) + BigInt(expense.mergedShare)
                  ).toString();
                  return (
                    <span
                      key={index}
                      className="mt-1.5 flex flex-col gap-1 rounded-xl bg-muted px-3 py-2.5"
                    >
                      <span className="flex flex-wrap items-center gap-1.5 text-xs font-medium">
                        {expense.description} ·{" "}
                        {amount(expense.amount, expense.currency)} ·{" "}
                        <span className="font-normal text-muted-foreground">
                          {t("split", { method: expense.splitMethod })}
                        </span>
                        <Badge outline>{t("bothPlaces")}</Badge>
                      </span>
                      <span className="flex flex-wrap items-center gap-1.5 text-xs">
                        {to} {amount(expense.keptShare, expense.currency)} +{" "}
                        {from} {amount(expense.mergedShare, expense.currency)}
                        <ArrowRight
                          aria-hidden="true"
                          className="size-3.5 text-muted-foreground"
                        />
                        <span className="font-semibold">
                          {to} {amount(together, expense.currency)}
                        </span>
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {[
                          ...expense.others.map(
                            (other) =>
                              `${other.name} ${amount(other.share, expense.currency)}`,
                          ),
                          t("everyoneElseKeeps"),
                        ].join(" · ")}
                      </span>
                    </span>
                  );
                })}
              </Move>
            )}
            {preview.counts.recurring > 0 && (
              <Move
                icon={<Repeat />}
                title={t("recurring", { count: preview.counts.recurring })}
              >
                <span className="text-xs text-muted-foreground">
                  {t("shareMoves", { from, to })}
                </span>
              </Move>
            )}
            {movingRepayments > 0 && (
              <Move
                icon={<ArrowRightLeft />}
                title={t("repayments", { count: movingRepayments })}
              >
                <span className="text-xs text-muted-foreground">
                  {t("repaymentsMove", { from, to })}
                </span>
              </Move>
            )}
            {sharedRepayments.length > 0 && (
              <Move
                icon={<ArrowRightLeft />}
                title={t("repaymentsKept", { count: sharedRepayments.length })}
              >
                {sharedRepayments.map((repayment, index) => (
                  <span
                    key={index}
                    className="flex items-baseline justify-between gap-2"
                  >
                    <span className="text-sm">
                      {tList("settlementTitle", {
                        from: repayment.fromMerged ? from : to,
                        to: repayment.fromMerged ? to : from,
                      })}{" "}
                      <span className="text-xs text-muted-foreground">
                        · {dates.plain(repayment.settledOn)}
                      </span>
                    </span>
                    <span className="text-sm font-medium whitespace-nowrap tabular-nums">
                      {amount(repayment.amount, repayment.currency)}
                    </span>
                  </span>
                ))}
                <span className="self-start">
                  <Badge>
                    {preview.kept.id === you
                      ? t("betweenYourOwn")
                      : t("betweenOwn", { name: to })}
                  </Badge>
                </span>
                <span className="text-xs text-muted-foreground">
                  {t("changesNoOne")}
                </span>
              </Move>
            )}
          </ul>
        </section>

        {note === "clean" && (
          <p className="text-sm text-pretty text-muted-foreground">
            {t("clean")}
          </p>
        )}
        {note === "askedAsAccount" && (
          <p className="text-sm text-pretty text-muted-foreground">
            {t("askedBecauseAccount", { to, group: preview.groupName })}
          </p>
        )}
        {(note === "ownerWillBeAsked" || note === "askedAsOwner") &&
          reasons.length > 0 && (
            <div className="flex gap-2.5 rounded-xl border border-border bg-muted/60 px-3.5 py-3">
              <Info
                aria-hidden="true"
                className="mt-0.5 size-4 shrink-0 text-muted-foreground"
              />
              <div className="flex min-w-0 flex-col gap-1">
                <p className="text-sm font-medium text-pretty">
                  {note === "askedAsOwner"
                    ? t("askedBecauseOwner", { group: preview.groupName })
                    : t("ownerAsked", {
                        owner: ownerName,
                        group: preview.groupName,
                      })}
                </p>
                <ul className="flex list-disc flex-col gap-0.5 pl-4 text-xs">
                  {reasons.map((reason, index) => (
                    <li key={index}>{reason}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}

        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Clock aria-hidden="true" className="size-3.5 shrink-0" />
          {t("undoable")}
        </p>
      </div>
    </div>
  );
}

const LIST =
  "flex flex-col overflow-hidden rounded-xl bg-card ring-1 ring-border [&>*+*]:border-t [&>*+*]:border-border";
const ROW =
  "grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)] items-center gap-2 px-3.5 py-2.5";
const WHO = "flex min-w-0 items-center gap-2 text-sm font-medium";

function Face({ name, small = false }: { name: string; small?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-full bg-accent font-semibold text-accent-foreground",
        small ? "size-7 text-xs" : "size-9 text-sm",
      )}
    >
      {[...name][0]?.toUpperCase() ?? "?"}
    </span>
  );
}

function Badge({
  outline = false,
  children,
}: {
  outline?: boolean;
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex h-[19px] shrink-0 items-center rounded-full px-2 text-2xs font-semibold",
        outline
          ? "border border-border font-medium text-muted-foreground"
          : "bg-secondary text-secondary-foreground",
      )}
    >
      {children}
    </span>
  );
}

function Move({
  icon,
  title,
  children,
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
}) {
  return (
    <li className="flex gap-3 px-3.5 py-3">
      <span
        aria-hidden="true"
        className="mt-0.5 text-muted-foreground [&>svg]:size-4"
      >
        {icon}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="text-sm font-semibold">{title}</span>
        {children}
      </span>
    </li>
  );
}
