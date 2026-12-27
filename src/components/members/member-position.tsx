"use client";

import { useTranslations } from "next-intl";
import { Amount } from "@/components/money/amount";
import { BalanceArrow } from "@/components/money/balance-arrow";
import { TONE, toneFor } from "@/components/money/balance-tone";
import { cn } from "@/lib/utils";

/**
 * Where one member stands, in one currency.
 *
 * The headline is whichever figure the reader came for. On your own row that
 * is your net across the group; on somebody else's it is the single amount
 * between the two of you, and their net across the group moves down into a
 * sub-cell where it is context rather than the answer.
 *
 * Colour never carries the meaning alone: the amount has an arrow, and under
 * it the sentence it stands for — "You owe Marta", "Marta owes you". The
 * sentence used to be read out and never drawn, on the grounds that the
 * eyebrow already said whose position it was. But "Between you two" says who,
 * not which way, and a sighted reader was left with a red figure and an arrow
 * to decode. It is the dashboard's caption, indented under the figure the same
 * way.
 *
 * The arrow is the app's one pair: down and to the left for money coming to
 * the person the sentence is about, up and to the right for money going out.
 * It used to point straight up for a positive balance here and straight down
 * for a negative one, so the same debt turned its arrow over between the group
 * screen and this one.
 *
 * Settled up is a sentence and not a figure: "0.00" invites the reader to look
 * for what it refers to.
 *
 * Under the sentence, when the two of them are not square, sits what the
 * reader can do about it — `actions`, the settle screen's own buttons for this
 * same pair, handed in by the page. A screen that told you "You owe Marta" and
 * then offered nothing sent you to another screen to find the same figure
 * again before you could record that you had paid it.
 *
 * No figure here is ever cut short. The two under the headline used to be
 * truncated to their column, which is how "CHF 1,979.…" reached a phone;
 * they wrap now, label and figure both, because a balance with its last
 * digits missing is not a smaller balance, it is a wrong one.
 */

/** Which of three readers is looking, which decides all of the copy. */
export type PositionMode = "self" | "between" | "member";

export interface PositionView {
  readonly currency: string;
  /** Signed minor units: positive means the group owes them. */
  readonly net: string;
  /** Signed the reader's way: positive means this member would pay them. */
  readonly between: string;
  /** What everyone who would pay them owes, as a magnitude. */
  readonly owedBy: string;
  /** What they would pay out, as a magnitude. */
  readonly owes: string;
  readonly owedByCount: number;
  readonly owesCount: number;
  /** Everybody on either side of a simplified transfer with them. */
  readonly openCount: number;
  readonly openTotal: string;
  /** Whoever they owe the most, for the sentence that names one person. */
  readonly largestDebtTo: string | null;
}

/** Each reader's sentence, one per direction, in whole messages. */
const SENTENCES = {
  self: {
    positive: "heroYouGetBack",
    negative: "heroYouOwe",
    neutral: "heroYouSettled",
  },
  between: {
    positive: "heroOwesYou",
    negative: "heroYouOweThem",
    neutral: "heroBetweenSettled",
  },
  member: {
    positive: "heroGetsBack",
    negative: "heroOwes",
    neutral: "heroSettled",
  },
} as const;

export function MemberPosition({
  position,
  name,
  mode,
  wide = false,
  actions,
}: {
  position: PositionView;
  name: string;
  mode: PositionMode;
  /**
   * From `lg`, takes the whole row of a two-column grid, with the two smaller
   * figures beside the headline rather than under it.
   */
  wide?: boolean;
  /** What the reader can do about the figure: the settle screen's actions. */
  actions?: React.ReactNode;
}) {
  const t = useTranslations("memberStats");

  const headline = BigInt(mode === "between" ? position.between : position.net);
  const tone = toneFor(headline.toString());
  const magnitude = headline < 0n ? -headline : headline;

  const sentence = t(SENTENCES[mode][tone], { name });

  return (
    <section
      className={cn(
        "flex flex-col gap-3 rounded-[17px] bg-card p-3.5 shadow-[0_0_0_1px_var(--border)]",
        wide && "lg:col-span-2 lg:grid lg:grid-cols-2 lg:gap-6",
      )}
    >
      <div className="flex min-w-0 flex-col gap-3">
        <h2 className="text-2xs font-semibold tracking-[0.08em] text-muted-foreground uppercase">
          {mode === "self"
            ? t("balanceYou")
            : mode === "between"
              ? t("eyebrowBetween")
              : t("balanceThem", { name })}
        </h2>

        {tone === "neutral" ? (
          <p
            className={cn(
              "text-xl font-semibold tracking-[-0.02em]",
              TONE.neutral.ink,
            )}
          >
            {sentence}
          </p>
        ) : (
          <div className="flex flex-col gap-1">
            <p
              className={cn(
                "flex items-center gap-1.5 text-2xl font-semibold tracking-[-0.02em]",
                TONE[tone].ink,
              )}
            >
              <BalanceArrow tone={tone} className="size-5" />
              <Amount
                minorUnits={magnitude.toString()}
                currency={position.currency}
                className="min-w-0 wrap-anywhere"
              />
            </p>
            {/* Indented to the figure, past the arrow and its gap, so it reads
              as the figure's caption rather than as a line of its own. */}
            <p className={cn("pl-[26px] text-sm font-medium", TONE[tone].ink)}>
              {sentence}
            </p>
          </div>
        )}

        {actions}
      </div>

      <dl
        className={cn(
          "grid grid-cols-2 gap-3 border-t border-border pt-3",
          wide && "lg:content-center lg:border-t-0 lg:border-l lg:pt-0 lg:pl-6",
        )}
      >
        {mode === "between" ? (
          <>
            <SubCell
              label={t("balanceThem", { name })}
              minorUnits={position.net}
              currency={position.currency}
              tone="balance"
            />
            <SubCell
              label={t("openWith", { count: position.openCount })}
              minorUnits={position.openTotal}
              currency={position.currency}
              tone={null}
            />
          </>
        ) : (
          <>
            <SubCell
              label={
                mode === "self"
                  ? t("owedToYouBy", { count: position.owedByCount })
                  : t("owedByGroup", { count: position.owedByCount })
              }
              minorUnits={position.owedBy}
              currency={position.currency}
              tone="positive"
            />
            <SubCell
              label={
                mode === "self"
                  ? position.largestDebtTo && position.owesCount === 1
                    ? t("youStillOwe", { name: position.largestDebtTo })
                    : t("youOwePeople", { count: position.owesCount })
                  : t("stillToPay", { count: position.owesCount })
              }
              minorUnits={position.owes}
              currency={position.currency}
              tone="negative"
            />
          </>
        )}
      </dl>
    </section>
  );
}

/**
 * One of the two figures under the headline.
 *
 * `balance` is for a net position, whose label does not say which way it goes,
 * so a word follows the figure. The other toned two are magnitudes whose
 * label already does. Each takes the arrow and no sign, and a zero goes grey
 * rather than green or red: nothing outstanding is not a good or a bad thing,
 * it is the absence of one.
 */
function SubCell({
  label,
  minorUnits,
  currency,
  tone,
}: {
  label: string;
  minorUnits: string;
  currency: string;
  tone: "positive" | "negative" | "balance" | null;
}) {
  const tMoney = useTranslations("money");
  const value = BigInt(minorUnits);
  const resolved =
    tone === "balance" ? toneFor(value) : value === 0n ? "neutral" : tone;
  const magnitude = value < 0n ? -value : value;

  return (
    // Neither half is truncated: a label wraps onto a second line, and a
    // figure too wide for its column breaks rather than losing its last
    // digits behind an ellipsis.
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="text-2xs text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "text-sm font-semibold wrap-anywhere",
          resolved && TONE[resolved].ink,
        )}
      >
        {(resolved === "positive" || resolved === "negative") && (
          <BalanceArrow
            tone={resolved}
            className="mr-1 inline size-3.5 align-[-2px]"
          />
        )}
        <Amount minorUnits={magnitude.toString()} currency={currency} />
        {tone === "balance" && resolved && (
          <>
            {" "}
            <span className="text-xs font-medium">
              {tMoney(TONE[resolved].labelKey)}
            </span>
          </>
        )}
      </dd>
    </div>
  );
}
