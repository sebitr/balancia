"use client";

import Link from "next/link";
import { useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Archive, ChevronRight, HandCoins, Plus } from "lucide-react";
import { Amount } from "@/components/money/amount";
import { BalanceArrow } from "@/components/money/balance-arrow";
import { RemindButton } from "@/components/reminders/remind-button";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  openOnContent,
} from "@/components/ui/sheet";
import { useNumberLocale } from "@/i18n/format-context";
import { formatMoney, money } from "@/modules/currencies/money";
import type { RemindRecipient } from "@/modules/reminders/types";
import { PUSH } from "@/components/motion/transitions";
import { PositionBreakdown, type PositionView } from "./position-breakdown";
import { cn } from "@/lib/utils";
import { TONE, toneFor } from "@/components/money/balance-tone";
import { LABEL } from "@/components/ui/section-heading";

export type { PositionView as PositionHeroView } from "./position-breakdown";

/**
 * The card's two actions: halves of the card on a phone, where the thumb
 * wants the width, and their own width from `lg` up, where two buttons
 * stretched across 640px of card read as two banners rather than two choices.
 */
const ACTION =
  "h-[46px] flex-1 rounded-lg text-sm font-semibold lg:flex-none lg:px-4";

/**
 * The first answer on the screen: a large position, its human meaning and the
 * next useful action. The existing reminder and settlement flows stay intact;
 * this card only gives them the hierarchy the mobile overview calls for.
 */
export function PositionHero({
  positions,
  groupId,
  groupName,
  senderName,
  recipients,
  canArchive,
  now,
}: {
  /** The server's clock, for "reminded 2 hours ago". */
  now?: string;
  positions: readonly PositionView[];
  groupId: string;
  groupName: string;
  senderName: string;
  recipients: readonly RemindRecipient[];
  canArchive: boolean;
}) {
  const t = useTranslations("group");
  const format = useFormatter();
  const [positionOpen, setPositionOpen] = useState(false);
  const open = positions.filter(
    (position) => BigInt(position.minorUnits) !== 0n,
  );
  const single = open.length === 1 ? open[0] : null;
  const settled = open.length === 0;
  const mixed =
    open.some((position) => BigInt(position.minorUnits) > 0n) &&
    open.some((position) => BigInt(position.minorUnits) < 0n);
  const positive = single && BigInt(single.minorUnits) > 0n;

  const subline = single
    ? positive
      ? single.counterparties.length === 1
        ? t("personOwesYou", { name: single.counterparties[0].name })
        : t("peopleOweYou", { count: single.counterparties.length })
      : single.counterparties.length === 1
        ? t("youOwePerson", { name: single.counterparties[0].name })
        : t("youOwePeople", {
            names: format.list(
              single.counterparties.map((party) => party.name),
              { type: "conjunction" },
            ),
          })
    : mixed
      ? t("overallMixed")
      : t("positionAcrossCurrencies");

  const remindLabel = recipients.length === 1 ? t("remind") : t("remindAll");

  /**
   * Settling is a screen, not a form.
   *
   * This used to open the record-a-payment dialog directly, which asked the
   * reader to fill in who, whom and how much — the three things the group's
   * own balances already answer. It now goes to the settle-up screen, which
   * states the transfers that clear the group and puts the same dialog behind
   * each one, prefilled.
   *
   * The glyph is money changing hands, not a tick. A tick on a button says
   * the thing is done, and this is the button for the reader who still owes.
   */
  const settlement = (primary: boolean) => (
    <Button
      render={
        <Link href={`/groups/${groupId}/settle`} transitionTypes={PUSH} />
      }
      variant={primary ? "default" : "outline"}
      size="lg"
      className={ACTION}
    >
      <HandCoins aria-hidden="true" className="size-4" />
      {t("settleUp")}
    </Button>
  );

  return (
    <>
      {/*
        The same figure, kept under the header once this card has scrolled off
        the top of it. Everything about how and when it appears is CSS — see
        "The position strip" in globals.css — and on a browser without
        scroll-driven animations it is not rendered at all.

        `aria-hidden`, because it is the second copy of a figure the screen
        already states. A screen reader reads the card above; a thumb halfway
        down the balances gets this.
      */}
      {!settled && (
        <div data-slot="position-strip" data-pinned="" aria-hidden="true">
          {/* The overview's own column at every width: the phone's, and from
              `lg` up the wide one its two columns sit in, gutters and all —
              see `<Screen>` — so the figure lines up with the card it copies. */}
          <div className="mx-auto flex w-full max-w-3xl items-baseline gap-2.5 px-4 py-2 lg:max-w-(--app-content-max) lg:px-6 xl:px-10">
            <span className="flex shrink-0 items-baseline gap-2.5">
              {open.map((position) => {
                const tone = toneFor(position.minorUnits);
                return (
                  <span
                    key={position.currency}
                    className={cn(
                      "flex items-center gap-1 text-sm font-semibold",
                      TONE[tone].ink,
                    )}
                  >
                    <BalanceArrow tone={tone} className="size-3.5" />
                    <Amount
                      minorUnits={position.minorUnits}
                      currency={position.currency}
                      signDisplay="never"
                    />
                  </span>
                );
              })}
            </span>
            {/* Truncated rather than wrapped: the strip is one line under the
                header, and a second line would push it over the content it is
                meant to sit above. */}
            <span className="truncate text-xs text-muted-foreground">
              {subline}
            </span>
          </div>
        </div>
      )}

      <section
        aria-labelledby="your-position"
        className="flex flex-col gap-3.5 rounded-xl bg-card p-5 ring-1 ring-border lg:p-4"
      >
        {/* Named on a desk, where the figure sits among other cards; a phone
            meets it first, under the group's name, and needs no label. */}
        <h2
          id="your-position"
          className="sr-only text-xs text-muted-foreground lg:not-sr-only lg:-mb-2"
        >
          {t("yourPosition")}
        </h2>

        {settled ? (
          <div className="flex flex-col gap-1.5">
            <span className={cn(LABEL, "text-neutral-balance-ink")}>
              {t("allSettled")}
            </span>
            <p className="text-lg font-medium">{t("noOutstandingBalances")}</p>
          </div>
        ) : (
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-col gap-1.5">
              {open.map((position) => (
                <HeroBalance
                  key={position.currency}
                  currency={position.currency}
                  minorUnits={position.minorUnits}
                  // With several, each line needs its own word: a group can
                  // be owed in one currency and owe in another. One line is
                  // already worded by the sentence under it on a phone; from
                  // `lg` it carries the word beside the figure as well.
                  worded={open.length > 1 ? "always" : "desk"}
                />
              ))}
            </div>

            <p className="truncate text-sm">{subline}</p>
          </div>
        )}

        {/* The actions and the way into the sheet, as one row from `lg` up:
            the buttons at their own width on the left, "How this is
            calculated" at the far end. On a phone this box is `contents` —
            it is not drawn, and the two below stay what they have always
            been, children of the card's own column. */}
        <div className="contents lg:flex lg:flex-wrap lg:items-center lg:gap-x-4 lg:gap-y-2">
          {/* Wraps, for the same reason the settle-up screen's row does: these
              are two `flex-1` buttons whose labels do not wrap, and
              `min-width: auto` holds each one at its label's min-content width,
              so neither ever gives width back and the second runs off the side
              of the phone. Below the width where both labels fit, the second
              takes its own line and `flex-1` gives it the full width. Nothing is
              measured or truncated, so the next language lands the same way. */}
          <div className="flex flex-wrap items-center gap-2">
            {settled ? (
              <>
                <Button
                  render={<Link href={`/groups/${groupId}/expenses/new`} />}
                  size="lg"
                  className={ACTION}
                >
                  <Plus aria-hidden="true" className="size-4" />
                  {t("addExpense")}
                </Button>
                {canArchive && (
                  <Button
                    render={
                      <Link
                        href={`/groups/${groupId}/settings`}
                        transitionTypes={PUSH}
                      />
                    }
                    variant="outline"
                    size="lg"
                    className={ACTION}
                  >
                    <Archive aria-hidden="true" className="size-4" />
                    {t("archiveGroup")}
                  </Button>
                )}
              </>
            ) : positive && recipients.length > 0 ? (
              <>
                <RemindButton
                  groupId={groupId}
                  groupName={groupName}
                  senderName={senderName}
                  recipients={recipients}
                  now={now}
                  label={remindLabel}
                  variant="default"
                  className={ACTION}
                />
                {settlement(false)}
              </>
            ) : (
              <>
                {settlement(true)}
                {/* Only a reader who is owed something has anyone to remind:
                    when they owe in every currency this would be a disabled
                    "Reminded" about nobody. */}
                {mixed && (
                  <RemindButton
                    groupId={groupId}
                    groupName={groupName}
                    senderName={senderName}
                    recipients={recipients}
                    now={now}
                    label={remindLabel}
                    variant="outline"
                    className={ACTION}
                  />
                )}
              </>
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
          className="mx-auto max-w-[430px] gap-0 overflow-y-auto rounded-t-3xl bg-background px-5 pb-7 max-lg:max-h-[90svh] max-lg:data-[side=bottom]:border-t-0"
        >
          {/* `SheetContent` draws the grabber itself on a bottom sheet. Its
              own `mb-1` is the other half of the default `gap-4`, which this
              sheet turns off to space its children by hand — so the room under
              it is stated here instead. */}
          <SheetTitle className="mt-4 text-xl font-semibold tracking-[-0.02em]">
            {t("positionSheetTitle")}
          </SheetTitle>
          {/* The sentences below explain the sheet; this stays for the screen
              reader, which hears it as what the dialog is about. */}
          <SheetDescription className="sr-only">
            {t("positionSheetDescription")}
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
 * The screen's headline figure: the arrow and the amount as written everywhere
 * else. The type steps down as the figure grows, so that "CHF 1,234,567.89"
 * still fits a 320px phone.
 */
function HeroBalance({
  currency,
  minorUnits,
  worded,
}: {
  currency: string;
  minorUnits: string;
  /** When to say which way it runs, in a word, beside the figure. */
  worded: "always" | "desk";
}) {
  const t = useTranslations("money");
  const tGroup = useTranslations("group");
  const locale = useNumberLocale();
  const tone = toneFor(minorUnits);
  const signed = BigInt(minorUnits);
  const { length } = formatMoney(
    money(signed < 0n ? -signed : signed, currency),
    { locale },
  );
  const size =
    length <= 10
      ? "text-[2.5rem]"
      : length <= 13
        ? "text-[2.5rem] max-[359px]:text-[2rem]"
        : "text-[2rem] max-[359px]:text-2xl sm:text-[2.5rem]";

  return (
    <p
      className={cn(
        "flex flex-wrap items-center gap-x-2 gap-y-1",
        size,
        TONE[tone].ink,
      )}
    >
      <BalanceArrow tone={tone} className="size-[0.7em]" />
      <Amount
        minorUnits={minorUnits}
        currency={currency}
        signDisplay="never"
        className="leading-[0.95] font-semibold tracking-[-0.03em]"
      />
      {worded === "always" ? (
        <span className="text-sm font-medium">{t(TONE[tone].labelKey)}</span>
      ) : (
        // The reader's own balance, so it is said to them, in the words the
        // several-currency card uses.
        <span className="hidden text-sm font-medium lg:inline">
          {tone === "positive" ? tGroup("youGetBack") : tGroup("youOwe")}
        </span>
      )}
    </p>
  );
}
