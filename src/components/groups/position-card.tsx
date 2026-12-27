"use client";

import Link from "next/link";
import { useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Bell, Check, ChevronRight, HandCoins, Minus } from "lucide-react";
import { Amount } from "@/components/money/amount";
import { BalanceArrow } from "@/components/money/balance-arrow";
import { TONE, toneFor } from "@/components/money/balance-tone";
import { RemindButton } from "@/components/reminders/remind-button";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  openOnContent,
} from "@/components/ui/sheet";
import type { RemindRecipient } from "@/modules/reminders/types";
import { PUSH } from "@/components/motion/transitions";
import { PositionBreakdown, type PositionView } from "./position-breakdown";
import { cn } from "@/lib/utils";

export type { PositionView as PositionCardView } from "./position-breakdown";

/**
 * The first answer on the screen: the currencies the reader is not square
 * in, as figures, then the two things to do about them.
 *
 * This was a tile per currency, level ones included, over a line saying that
 * the tiles must never be added up. A reader owed USD 8.88 and square in EUR
 * met a grey "Settled EUR" tile drawn with the same weight as the green one,
 * then a sentence about conversion, before reaching a button: the card
 * explained the system instead of stating the number. Now the figure that
 * matters is the headline, a currency that has come out level is one muted
 * line naming it, and the conversion rule waits in the sheet behind "How
 * this is calculated", beside the ledgers it is about.
 *
 * The figures still cannot be added up, and the layout no longer invites it:
 * each is its own line, in its own colour, with its own arrow, the way the
 * home screen stacks them.
 */
export function PositionCard({
  positions,
  groupId,
  groupName,
  senderName,
  recipients,
  now,
}: {
  now?: string;
  positions: readonly PositionView[];
  groupId: string;
  groupName: string;
  senderName: string;
  recipients: readonly RemindRecipient[];
}) {
  const t = useTranslations("group");
  const tMoney = useTranslations("money");
  const format = useFormatter();
  const [positionOpen, setPositionOpen] = useState(false);

  const open = positions.filter(
    (position) => BigInt(position.minorUnits) !== 0n,
  );
  const level = positions.filter(
    (position) => BigInt(position.minorUnits) === 0n,
  );
  const settled = open.length === 0;
  const incoming = open.every((position) => BigInt(position.minorUnits) > 0n);
  const outgoing = open.every((position) => BigInt(position.minorUnits) < 0n);

  // One word for the lot when the figures agree on a side. When they do not,
  // the word rides with each figure instead, and the arrows already differ.
  const direction = settled
    ? null
    : incoming
      ? t("youGetBack")
      : outgoing
        ? t("youOwe")
        : null;

  return (
    <>
      <section
        aria-labelledby="your-position"
        className="flex flex-col gap-3.5 rounded-2xl bg-card p-4 ring-1 ring-border"
      >
        <div className="flex flex-col gap-1.5">
          <h2 id="your-position" className="text-xs text-muted-foreground">
            {t("yourPosition")}
          </h2>

          {settled ? (
            <p
              className={cn(
                "text-[1.875rem] leading-none font-semibold tracking-[-0.025em]",
                TONE.neutral.ink,
              )}
            >
              {tMoney("settledUpBadge")}
            </p>
          ) : (
            <ul className="flex flex-col gap-1">
              {open.map((position) => (
                <PositionFigure
                  key={position.currency}
                  position={position}
                  count={open.length}
                  worded={direction === null}
                />
              ))}
            </ul>
          )}

          {direction && (
            <p
              className={cn(
                "text-xs font-medium",
                incoming ? TONE.positive.ink : TONE.negative.ink,
              )}
            >
              {direction}
            </p>
          )}
        </div>

        {/* A currency that has come out level is named, not drawn. A "Settled
            EUR" tile beside a green one was a figure the reader had to parse
            to learn that there was nothing to parse. */}
        {!settled && level.length > 0 && (
          <p className="flex items-center gap-[5px] text-xs text-muted-foreground">
            <Minus aria-hidden="true" className="size-[15px] shrink-0" />
            {t("settledIn", {
              currencies: format.list(
                level.map((position) => position.currency),
                { type: "conjunction" },
              ),
            })}
          </p>
        )}

        {/* One row from `lg` up, as the hero's is: the buttons at their own
            width, "How this is calculated" at the far end. `contents` on a
            phone, where the two below stay children of the card's column. */}
        <div className="contents lg:flex lg:flex-wrap lg:items-center lg:gap-x-4 lg:gap-y-2">
          {/* Wraps for the reason the hero's row does: `flex-1` cannot shrink a
              button below its own label, so a pair that does not fit overflows
              the card rather than sharing it. */}
          <div className="flex flex-wrap items-center gap-2.5">
            <Button
              render={
                settled ? undefined : (
                  <Link
                    href={`/groups/${groupId}/settle`}
                    transitionTypes={PUSH}
                  />
                )
              }
              disabled={settled}
              aria-disabled={settled || undefined}
              size="lg"
              className="h-10 flex-1 rounded-lg text-sm font-semibold lg:flex-none lg:px-4"
            >
              {/* Settled keeps the tick — it is the one state that is done.
                  The live button shows money changing hands instead. */}
              {settled ? (
                <Check aria-hidden="true" className="size-4" />
              ) : (
                <HandCoins aria-hidden="true" className="size-4" />
              )}
              {t("settleUp")}
            </Button>

            {/* Only a reader who is owed something has anyone to remind:
                owing in every currency, this was a disabled "Reminded" about
                nobody, beside the one action that matters. */}
            {settled ? (
              <Button
                variant="outline"
                disabled
                aria-disabled="true"
                size="lg"
                className="h-10 flex-1 rounded-lg text-sm font-medium lg:flex-none lg:px-4"
              >
                <Bell aria-hidden="true" className="size-4" />
                {t("remindAll")}
              </Button>
            ) : outgoing ? null : (
              <RemindButton
                groupId={groupId}
                groupName={groupName}
                senderName={senderName}
                recipients={recipients}
                now={now}
                label={recipients.length === 1 ? t("remind") : t("remindAll")}
                variant="outline"
                className="h-10 flex-1 rounded-lg text-sm font-medium lg:flex-none lg:px-4"
              />
            )}
          </div>

          {!settled && (
            <button
              type="button"
              onClick={() => setPositionOpen(true)}
              className="-m-2 flex min-h-11 items-center self-start rounded-lg p-2 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none lg:ml-auto lg:self-center"
            >
              {t("howCalculated")}
              <ChevronRight aria-hidden="true" className="ml-0.5 size-3.5" />
            </button>
          )}
        </div>
      </section>

      <Sheet open={positionOpen} onOpenChange={setPositionOpen}>
        <SheetContent
          side="bottom"
          showCloseButton={false}
          // One block per currency, each a few lines: a short list on a desk.
          desk="md"
          openOn={openOnContent}
          className="mx-auto max-w-[430px] gap-0 overflow-y-auto rounded-t-[26px] bg-background px-5 pb-7 max-lg:max-h-[90svh] max-lg:data-[side=bottom]:border-t-0"
        >
          {/* `SheetContent` draws the grabber itself on a bottom sheet. Its
              own `mb-1` is the other half of the default `gap-4`, which this
              sheet turns off to space its children by hand — so the room under
              it is stated here instead. */}
          <SheetTitle className="mt-4 text-xl font-semibold tracking-[-0.02em]">
            {t("positionSheetTitle")}
          </SheetTitle>
          {/* The rule the card used to state under its tiles. It belongs
              here, where the ledgers it is about are drawn one under the
              other — and it is the sheet's description, so it is read out on
              the way in. */}
          <SheetDescription className="mt-1.5 text-sm text-pretty text-muted-foreground">
            {t("keptApart")}
          </SheetDescription>

          <div className="mt-[18px] flex flex-col gap-5">
            {positions.map((position) => (
              <PositionBreakdown
                key={position.currency}
                position={position}
                showCurrency={positions.length > 1}
              />
            ))}
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}

/**
 * One currency the reader is not square in: arrow, then the unsigned figure.
 *
 * The arrow and the colour follow the balance, so the direction survives
 * greyscale. The word sits beside the figure whenever the card has not already
 * said it once for every figure.
 */
function PositionFigure({
  position,
  count,
  worded,
}: {
  position: PositionView;
  count: number;
  worded: boolean;
}) {
  const t = useTranslations("group");
  const tone = toneFor(position.minorUnits);

  // The type steps down as the list grows, as the home screen's does, so
  // three currencies still sit in about the room one figure would take.
  const size = count <= 2 ? "text-[2.125rem]" : "text-[1.625rem]";

  return (
    <li className={cn("flex flex-wrap items-baseline gap-x-2", size)}>
      <BalanceArrow
        tone={tone}
        className={cn("size-[0.7em] self-center", TONE[tone].ink)}
      />
      <Amount
        minorUnits={position.minorUnits}
        currency={position.currency}
        signDisplay="never"
        className={cn(
          "leading-none font-semibold tracking-[-0.035em]",
          TONE[tone].ink,
        )}
      />
      {/* Seen, not only heard: a card that is owed in one currency and owes
          in another has no single word under it, and an arrow and a colour
          alone are what AGENTS.md rules out. */}
      {worded && (
        <span className={cn("text-xs font-medium", TONE[tone].ink)}>
          {" "}
          {tone === "positive" ? t("youGetBack") : t("youOwe")}
        </span>
      )}
    </li>
  );
}
