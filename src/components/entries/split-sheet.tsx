"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Check, Minus, Plus, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { rovingChoice } from "@/components/ui/roving-choice";
import { SlidingTray } from "@/components/ui/sliding-tray";
import { cn } from "@/lib/utils";
import type { SplitMethod } from "@/modules/expenses/split";
import type { SplitPreview } from "@/components/expenses/expense-form-logic";
import { PinnedActions, PinnedBody } from "./entry-sheet";
import { MemberAvatar, MemberPill, type EntryMember } from "./pills";
import type { SplitNote } from "./split-notes";
import {
  hasNoShare,
  readAdjustment,
  remainingCandidate,
  stepShare,
  typeAdjustment,
  writeAdjustment,
} from "./split-shortcuts";
import {
  KnownPeopleList,
  matchKnownPeople,
  useKnownPeople,
  type KnownPerson,
} from "@/components/members/known-people";
import { LABEL } from "@/components/ui/section-heading";

/**
 * Correcting who put the money in, and how it divides.
 *
 * Avatars instead of checkbox lists, because the corrections people actually
 * make are blunt — "Hervé paid this time", "Cyril wasn't there" — and each is
 * one tap on a face. The fiddly cases — exact amounts, percentages, weights —
 * are still available, one tab away, and only those tabs grow a numeric field
 * per person.
 *
 * Order is deliberate: Equally, Shares, Exact, Percent, then adjustments —
 * "equally, but Ana pays 5 more". The two that need no typing come first.
 *
 * Income says the same things in its own words. Money that came in was
 * *received by* somebody and *credited to* the group, and calling that "paid
 * by" reads as a mistake on a screen whose whole job is who owes what.
 *
 * On a desk the same component is laid out in place, on the entry dialog
 * under its amount, rather than behind a summary row in a sheet of its own —
 * see `inline`. The dialog has the room a phone does not, and a sheet raised
 * over a dialog is a second layer to dismiss on the way back to the form.
 */

const METHODS: readonly SplitMethod[] = [
  "equal",
  "shares",
  "exact",
  "percentage",
  "adjustment",
];

/**
 * The reader first, then everyone else in the order they came.
 *
 * Only ever for drawing. The split itself keeps member order — the remainder
 * of an equal split is handed out in it, see `toggle` — so moving the reader
 * to the front of a list on screen must not move them to the front of the
 * queue for the extra cent.
 */
function readerFirst<Member extends EntryMember>(
  members: readonly Member[],
  selfId: string | undefined,
): Member[] {
  const reader = members.filter((member) => member.id === selfId);
  return [...reader, ...members.filter((member) => member.id !== selfId)];
}

export function SplitSheet({
  members,
  selfId,
  title,
  totalFormatted,
  currency,
  payerId,
  onPayerChange,
  includedIds,
  onIncludedChange,
  method,
  onMethodChange,
  values,
  onValueChange,
  onGiveRemaining,
  preview,
  note,
  received = false,
  alwaysSplit,
  onAlwaysSplitChange,
  onAddGuest,
  addKnown,
  several = false,
  onSeveralChange,
  payerAmounts,
  onPayerAmountChange,
  payerNote,
  onJustOnePaid,
  onSplitPaymentEqually,
  onGiveRest,
  onDone,
  inline = false,
}: {
  members: readonly EntryMember[];
  /**
   * The reader, who is "You" on every pill and row here, and first in each.
   *
   * The name stays what it is everywhere else; this sheet is the reader
   * looking at their own entry, and finding themselves last under a name
   * they would never call themselves was the one thing on it they had to
   * read twice.
   */
  selfId?: string;
  title: string;
  totalFormatted: string;
  /** The entry's currency, which an exact amount is typed in. */
  currency: string;
  payerId: string;
  onPayerChange: (id: string) => void;
  includedIds: readonly string[];
  onIncludedChange: (ids: readonly string[]) => void;
  method: SplitMethod;
  onMethodChange: (method: SplitMethod) => void;
  values: Readonly<Record<string, string>>;
  onValueChange: (participantId: string, value: string) => void;
  /**
   * Adds what an exact split is still short of to one person's amount.
   *
   * Absent hides the shortcut, which is only ever offered for a shortfall: an
   * overage has no "rest" to hand anybody, and the note already names it.
   */
  onGiveRemaining?: (participantId: string) => void;
  preview: SplitPreview;
  /**
   * What the split comes to, in words: what it does not add up to, or who
   * pays a visible extra cent. Null when there is nothing worth saying.
   */
  note: SplitNote | null;
  /** Income was received and credited, not paid and owed. */
  received?: boolean;
  /**
   * Whether the group is remembering this split, or null when there is
   * nothing worth remembering.
   *
   * Null for equal-between-everyone, which is what a new entry already does:
   * offering to remember the default would be offering to remember nothing.
   */
  alwaysSplit: boolean | null;
  onAlwaysSplitChange: (always: boolean) => void;
  /**
   * Creates somebody with a name and no account, and puts them in the split.
   *
   * Absent when the reader may not add people to this group, which is the
   * only reason the row would not be there.
   */
  onAddGuest?: (name: string) => Promise<void>;
  /**
   * Picking somebody from the reader's other groups instead of typing them
   * (board C1): a seat, and a request to their account if they have one, in
   * the split at once. The group is named so the list can be asked for; the
   * server answers with only the people this reader may add here.
   */
  addKnown?: {
    readonly groupId: string;
    readonly onAdd: (person: KnownPerson) => Promise<void>;
  };
  /**
   * Whether more than one person put the money in.
   *
   * Absent `onSeveralChange` hides the option entirely, which is what an
   * income and a repayment get: one has a receiver, the other has a pair, and
   * neither has anything to divide the *paying* between.
   */
  several?: boolean;
  onSeveralChange?: (several: boolean) => void;
  /** Per participant, as typed. Only read while `several`. */
  payerAmounts?: Readonly<Record<string, string>>;
  onPayerAmountChange?: (participantId: string, value: string) => void;
  /**
   * What the amounts do not add up to, already worded, or null when they do.
   *
   * The balance engine refuses an expense whose contributions miss its total,
   * so this is the difference between a fixable warning and a failed save.
   */
  payerNote?: string | null;
  /** The three ways people actually fix a shortfall. */
  onJustOnePaid?: () => void;
  onSplitPaymentEqually?: () => void;
  onGiveRest?: (participantId: string) => void;
  onDone: () => void;
  /**
   * Laid out in place on the form rather than in a sheet: no title and no
   * total above it — the form's own amount is beside it — no Done under it,
   * since there is nothing to close, and the people's rows in two columns
   * with nothing to scroll but the form itself. The entry dialog on a desk.
   */
  inline?: boolean;
}) {
  const t = useTranslations("addEntry.split");

  const everyone = members.map((member) => member.id);
  /** Who the pills and rows are drawn for, in the order they are drawn. */
  const shown = readerFirst(members, selfId);
  /** "You" for the reader, as the select every per-person label takes. */
  const you = (id: string) => (id === selfId ? "yes" : "no");
  const nameOf = (member: EntryMember) =>
    member.id === selfId ? t("you") : member.displayName;

  // Rebuilt in member order rather than appended: the equal-split remainder is
  // handed out in this order, so a list that reordered itself on every tap
  // would quietly move who absorbs the extra cent.
  const toggle = (id: string) => {
    onIncludedChange(
      includedIds.includes(id)
        ? includedIds.filter((current) => current !== id)
        : everyone.filter(
            (current) => includedIds.includes(current) || current === id,
          ),
    );
  };

  const allocationFor = (id: string) =>
    preview.ok
      ? preview.allocations.find((entry) => entry.participantId === id)
      : undefined;

  /*
   * The fields typed into since this method was chosen, for "give the
   * remaining". Kept for this visit to the sheet only: it is a guess at which
   * figure is still "whatever is left", and a reader who comes back later has
   * moved on from the order they typed in.
   */
  const [edited, setEdited] = useState<ReadonlySet<string>>(() => new Set());
  const chooseMethod = (next: SplitMethod) => {
    // The method already chosen: nothing changes, so nothing is forgotten.
    if (next === method) return;
    setEdited(new Set());
    onMethodChange(next);
  };
  const typeValue = (id: string, value: string) => {
    setEdited((current) => new Set(current).add(id));
    onValueChange(id, value);
  };

  /** The people in the split, in member order — the order the units go in. */
  const rows = members.filter((member) => includedIds.includes(member.id));

  /*
   * Under the exact amounts when they fall short, the payer panel's "give the
   * rest" for the split: the subtraction somebody would otherwise do in their
   * head. Never for an overage, which has no rest to give, and which the
   * note above already names.
   */
  const remainingTo =
    method === "exact" && note?.key === "stillToAssign" && onGiveRemaining
      ? remainingCandidate({
          participantIds: rows.map((member) => member.id),
          values,
          edited,
          currency,
        })
      : null;
  const remainingMember = rows.find((member) => member.id === remainingTo);

  const payerKeys = rovingChoice({
    // The arrows walk the faces in the order they are drawn.
    values: shown.map((member) => member.id),
    selected: several ? null : payerId,
    onSelect: onPayerChange,
  });

  const methodTabs = (
    <SlidingTray
      highlightClassName="rounded-[calc(var(--radius-xl)_-_--spacing(1))] bg-accent"
      className={cn(
        "flex gap-1 rounded-xl bg-muted p-1",
        inline && "inline-flex shrink-0",
      )}
    >
      {METHODS.map((candidate) => (
        <button
          key={candidate}
          type="button"
          onClick={() => chooseMethod(candidate)}
          aria-pressed={candidate === method}
          data-chosen={candidate === method || undefined}
          aria-label={t(`methods.${candidate}`)}
          className={cn(
            // From its own width rather than an equal fifth: "Gleichmäßig"
            // needs more of a phone than "%" does.
            "tap-target h-9 flex-auto rounded-[calc(var(--radius-xl)_-_--spacing(1))] text-xs whitespace-nowrap transition-colors",
            // Each as wide as its whole name: a desk has the room the short
            // labels were cut for.
            inline && "flex-none px-3 text-sm",
            candidate === method
              ? "bg-accent font-semibold text-foreground"
              : "font-medium text-muted-foreground",
          )}
        >
          {inline ? t(`methods.${candidate}`) : t(`methodTabs.${candidate}`)}
        </button>
      ))}
    </SlidingTray>
  );
  const methodHint = (
    <p
      className={cn(
        "text-xs text-muted-foreground",
        inline ? "min-w-0 flex-1" : "-mt-2",
      )}
    >
      {t(`hints.${method}`)}
    </p>
  );

  const body = (
    <>
      <section className="space-y-2">
        <h3 className={LABEL}>{t(received ? "receivedBy" : "paidBy")}</h3>
        {/* Wrapping pills rather than a row of equal columns: a group of ten
              would otherwise divide the width ten ways and truncate every name
              to its first letter.

              The radio group is `contents`, so the faces and the "several"
              pill after it still wrap as one line of pills, while only the
              faces are the group — "several" is a switch of its own, and inside
              a radio group it was announced as one more person to choose. */}
        <div className="flex flex-wrap gap-2">
          <div
            role="radiogroup"
            aria-label={t(received ? "receivedBy" : "paidBy")}
            className="contents"
          >
            {shown.map((member) => (
              <MemberPill
                key={member.id}
                name={member.displayName}
                hueKey={member.id}
                shownAs={nameOf(member)}
                // Both halves of this sheet carry a control per person. The
                // colours tell them apart on screen; these names do it for
                // anyone who is not looking at the screen.
                label={t(received ? "receiverOption" : "payerOption", {
                  name: member.displayName,
                  you: you(member.id),
                })}
                selected={!several && member.id === payerId}
                onToggle={() => onPayerChange(member.id)}
                tone="payer"
                guest={member.guest}
                choice
                keys={payerKeys(member.id)}
              />
            ))}
          </div>
          {/*
           * The last option, and dashed like every other "not one of these":
           * two people splitting a deposit at the counter is real, and it was
           * a permanent segmented control above these faces for a choice that
           * goes the other way ninety-five times in a hundred.
           *
           * A toggle rather than a radio, because it is one: pressing it
           * again turns it back off, which no radio does.
           */}
          {onSeveralChange && (
            <button
              type="button"
              aria-pressed={several}
              onClick={() => onSeveralChange(!several)}
              className={cn(
                "tap-target inline-flex h-10 items-center gap-2 rounded-full border pr-3 pl-1 text-sm transition-colors",
                several
                  ? "border-payer bg-payer/15 font-semibold text-foreground"
                  : "border-dashed border-border bg-wash-1 font-normal text-muted-foreground",
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  "grid size-[30px] shrink-0 place-items-center rounded-full border border-dashed",
                  several ? "border-payer/40" : "border-border",
                )}
              >
                <Users className="size-4" />
              </span>
              <span className="truncate">{t("several")}</span>
            </button>
          )}
        </div>

        {several && payerAmounts && onPayerAmountChange && (
          <MultiPayerPanel
            members={members}
            selfId={selfId}
            amounts={payerAmounts}
            onAmountChange={onPayerAmountChange}
            note={payerNote}
            onJustOne={onJustOnePaid}
            onSplitEqually={onSplitPaymentEqually}
            onGiveRest={onGiveRest}
          />
        )}
      </section>

      <section className="space-y-2">
        {/* No "Everyone" / "Just me" shortcuts: everyone is already the state
              this sheet opens in, and the pills below reach either end in a tap
              or two. Two more controls that mostly restate the selection cost
              more attention than they save. */}
        <h3 className={LABEL}>{t(received ? "creditedTo" : "splitBetween")}</h3>
        <div className="flex flex-wrap gap-2">
          {shown.map((member) => (
            <MemberPill
              key={member.id}
              name={member.displayName}
              hueKey={member.id}
              shownAs={nameOf(member)}
              label={t("includeOption", {
                name: member.displayName,
                you: you(member.id),
              })}
              selected={includedIds.includes(member.id)}
              onToggle={() => toggle(member.id)}
              guest={member.guest}
            />
          ))}
          {/*
           * Somebody who is not on this instance and does not need to be.
           * A split should not require everyone to have the app: the flatmate
           * who never signed up is still owed their share, and inviting them
           * first is a step between a person and the entry they are trying to
           * write.
           */}
          {onAddGuest && (
            <AddGuestPill
              onAdd={onAddGuest}
              addKnown={addKnown}
              label={t("addSomeone")}
            />
          )}
        </div>
      </section>

      {/* Five to a row at 360px leaves each tab some 60px, and "À parts
            égales" does not fit in that at the phone's 13px: it broke over two
            lines beside others that did not. So a tab shows a short label
            where the language needs one — "Égal", "%", "+/−" — and is still
            called by the method's whole name, which is what a screen reader
            says. On a desk the hint is beside them, where the room is. */}
      {inline ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {methodTabs}
          {methodHint}
        </div>
      ) : (
        <>
          {methodTabs}
          {methodHint}
        </>
      )}

      {/* The rows are a scroll container of their own past a few people, and
            they must overflow rather than compress: a squashed row is how a
            ten-person split loses its amounts. In place on a desk they are as
            many columns as have room for a name beside an exact amount — two
            across the whole dialog, one where the split has a column of it —
            and the form is what scrolls. */}
      <ul
        className={
          inline
            ? "grid grid-cols-[repeat(auto-fill,minmax(18rem,1fr))] gap-x-2 rounded-lg bg-wash-1 px-1 py-1"
            : "max-h-[38vh] overflow-x-hidden overflow-y-auto rounded-lg bg-wash-1 [&>*]:shrink-0"
        }
      >
        {readerFirst(rows, selfId).map((member) => {
          const allocation = allocationFor(member.id);
          const adjustment =
            method === "adjustment" ? readAdjustment(values[member.id]) : null;
          const field = method !== "equal" && (
            <Input
              inputMode="decimal"
              aria-label={t(`inputLabels.${method}`, {
                name: member.displayName,
                you: you(member.id),
              })}
              className={cn(
                "h-9 tabular-nums",
                // An exact split has no allocation column beside it, so the
                // field takes that width back rather than leaving a gap: it
                // is the one method whose typing is an amount, and amounts
                // are the long thing to type. A share is a digit or two
                // between its steppers.
                method === "exact"
                  ? "w-[154px] text-right"
                  : method === "shares"
                    ? "w-11 px-1 text-center"
                    : method === "adjustment"
                      ? "w-[72px] px-2 text-right"
                      : "w-[72px] text-right",
              )}
              placeholder={method === "shares" ? "1" : "0"}
              value={adjustment ? adjustment.figure : (values[member.id] ?? "")}
              onChange={(event) =>
                typeValue(
                  member.id,
                  adjustment
                    ? typeAdjustment(values[member.id], event.target.value)
                    : event.target.value,
                )
              }
            />
          );
          return (
            <li
              key={member.id}
              className={
                inline
                  ? "flex h-13 min-w-0 items-center gap-3 px-3"
                  : "flex h-15 items-center gap-3 border-b border-border p-3 last:border-b-0"
              }
            >
              <MemberAvatar
                name={member.displayName}
                hueKey={member.id}
                selected
                tone={member.id === payerId ? "payer" : "primary"}
                guest={member.guest}
              />
              <span className="min-w-0 flex-1 truncate text-sm">
                {nameOf(member)}
              </span>

              {/* A share is 1, 2 or 3 nearly every time, and a keyboard is a
                    lot of screen for one digit: a step either side, the field
                    still there for a 1.5. */}
              {method === "shares" ? (
                <span className="flex shrink-0 items-center gap-2">
                  <StepButton
                    label={t("shareFewer", {
                      name: member.displayName,
                      you: you(member.id),
                    })}
                    disabled={hasNoShare(values[member.id])}
                    onClick={() =>
                      typeValue(member.id, stepShare(values[member.id], -1))
                    }
                  >
                    <Minus aria-hidden="true" className="size-3.5" />
                  </StepButton>
                  {field}
                  <StepButton
                    label={t("shareMore", {
                      name: member.displayName,
                      you: you(member.id),
                    })}
                    onClick={() =>
                      typeValue(member.id, stepShare(values[member.id], 1))
                    }
                  >
                    <Plus aria-hidden="true" className="size-3.5" />
                  </StepButton>
                </span>
              ) : adjustment ? (
                <span className="flex shrink-0 items-center gap-1.5">
                  <StepButton
                    label={t("payLess", {
                      name: member.displayName,
                      you: you(member.id),
                    })}
                    pressed={adjustment.less}
                    onClick={() =>
                      typeValue(
                        member.id,
                        writeAdjustment(!adjustment.less, adjustment.figure),
                      )
                    }
                  >
                    {adjustment.less ? (
                      <Minus aria-hidden="true" className="size-3.5" />
                    ) : (
                      <Plus aria-hidden="true" className="size-3.5" />
                    )}
                  </StepButton>
                  {field}
                </span>
              ) : (
                field
              )}

              {/* Shares and percentages need telling what they came to; an
                    exact amount is already the number in the field, and
                    printing it twice per row reads as two different figures
                    that happen to agree. */}
              {method !== "exact" && (
                <span className="w-[70px] shrink-0 text-right text-sm tabular-nums">
                  {allocation?.formatted ?? "—"}
                </span>
              )}
            </li>
          );
        })}
      </ul>

      {/* Which way the split is out and by how much, or who pays a cent
            more than somebody who asked for the same — whichever is true. The
            row on the form says the first one too, once the sheet is shut. */}
      {note && (
        <p
          className={cn(
            "text-xs",
            note.tone === "error"
              ? "text-destructive-ink"
              : "text-muted-foreground",
          )}
        >
          {t(`notes.${note.key}`, note.params)}
        </p>
      )}

      {remainingTo && remainingMember && onGiveRemaining && (
        <div className="-mt-2 flex flex-wrap gap-1.5">
          <ShortcutButton
            onClick={() => {
              setEdited((current) => new Set(current).add(remainingTo));
              onGiveRemaining(remainingTo);
            }}
          >
            {t("giveRemaining", {
              amount: String(note?.params?.amount ?? ""),
              name: remainingMember.displayName,
              you: you(remainingMember.id),
            })}
          </ShortcutButton>
        </div>
      )}

      {/*
       * "We always split 30/30/40" is the most-asked-for thing in this
       * category, and re-entering a fixed uneven split every time is the
       * actual grind. Shown only once the split differs from
       * equal-between-everyone, because that is already what a new entry
       * does and remembering it would remember nothing.
       */}
      {alwaysSplit !== null && (
        <label className="flex min-h-[52px] items-center justify-between gap-3 rounded-xl bg-card px-4 py-2.5 shadow-hairline">
          <span className="min-w-0">
            <span className="block text-sm font-medium">
              {t("alwaysTitle")}
            </span>
            <span className="block text-xs text-muted-foreground">
              {t("alwaysHint")}
            </span>
          </span>
          <Switch
            checked={alwaysSplit}
            onCheckedChange={onAlwaysSplitChange}
            aria-label={t("alwaysTitle")}
          />
        </label>
      )}
    </>
  );

  if (inline) return <div className="flex flex-col gap-4">{body}</div>;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Held above the scroll, so the total every share is a part of stays
          in sight while the shares are typed. */}
      <div className="mb-4 flex shrink-0 items-baseline justify-between gap-3">
        <SheetTitle className="text-lg font-semibold tracking-[-0.02em]">
          {title}
        </SheetTitle>
        <span className="text-sm text-muted-foreground tabular-nums">
          {totalFormatted}
        </span>
      </div>

      {/* `flex-1`: the sheet has a height of its own (see the form's
          `sheet === "split"` class), and the body takes all of it that the
          title and the button leave, so rows appearing or going under the
          chips never move the chips. */}
      <PinnedBody className="flex-1">{body}</PinnedBody>

      {/* Pinned rather than last. At the end of the sheet it was below the
          edge on any split worth opening this for, and the exact amounts put
          a keyboard over whatever was left of it. */}
      <PinnedActions>
        <Button
          type="button"
          size="lg"
          className="h-13"
          // Nothing to be done with an empty split but put somebody back in
          // it, and the note above says so.
          disabled={includedIds.length === 0}
          onClick={onDone}
        >
          {t("done")}
        </Button>
      </PinnedActions>
    </div>
  );
}

/**
 * Who paid what, once more than one person did.
 *
 * An amount per person and the three shortcuts that fix the commonest
 * shortfalls. It sits inside the "Paid by" section rather than below the
 * split, because it answers that section's question — dividing the *paying*
 * is not dividing the *owing*, and two amount lists side by side is exactly
 * the confusion this sheet was built to remove.
 */
function MultiPayerPanel({
  members,
  selfId,
  amounts,
  onAmountChange,
  note,
  onJustOne,
  onSplitEqually,
  onGiveRest,
}: {
  members: readonly EntryMember[];
  /** The reader, "You" and first here as on the rest of the sheet. */
  selfId?: string;
  amounts: Readonly<Record<string, string>>;
  onAmountChange: (participantId: string, value: string) => void;
  note?: string | null;
  onJustOne?: () => void;
  onSplitEqually?: () => void;
  onGiveRest?: (participantId: string) => void;
}) {
  const t = useTranslations("addEntry.split");

  /*
   * Who "the rest" goes to: the first person with no amount against them, or
   * the first person at all when everyone has one. It is the likeliest answer
   * and it costs a tap to change — the same trade the payer row itself makes.
   */
  const restCandidate =
    members.find((member) => (amounts[member.id] ?? "").trim() === "") ??
    members[0];
  const you = (id: string) => (id === selfId ? "yes" : "no");

  return (
    <div className="space-y-2 rounded-xl bg-card p-3 shadow-hairline">
      <ul>
        {readerFirst(members, selfId).map((member) => (
          <li
            key={member.id}
            className="flex h-13 items-center gap-3 border-b border-border px-1 last:border-b-0"
          >
            <MemberAvatar
              name={member.displayName}
              hueKey={member.id}
              selected={(amounts[member.id] ?? "").trim() !== ""}
              tone="payer"
              guest={member.guest}
            />
            <span className="flex-1 truncate text-sm">
              {member.id === selfId ? t("you") : member.displayName}
            </span>
            <Input
              value={amounts[member.id] ?? ""}
              onChange={(event) =>
                onAmountChange(member.id, event.target.value)
              }
              inputMode="decimal"
              placeholder="0.00"
              aria-label={t("payerAmount", {
                name: member.displayName,
                you: you(member.id),
              })}
              className="h-9 w-24 text-right tabular-nums"
            />
          </li>
        ))}
      </ul>

      {/*
       * Not decoration: the balance engine refuses an expense whose
       * contributions miss its total, so this line is the difference between
       * something fixable and a failed save.
       */}
      {note && <p className="px-1 text-xs text-destructive-ink">{note}</p>}

      <div className="flex flex-wrap gap-1.5">
        {onJustOne && (
          <ShortcutButton onClick={onJustOne}>
            {t("justOnePaid")}
          </ShortcutButton>
        )}
        {onSplitEqually && (
          <ShortcutButton onClick={onSplitEqually}>
            {t("splitPayment")}
          </ShortcutButton>
        )}
        {onGiveRest && restCandidate && (
          <ShortcutButton onClick={() => onGiveRest(restCandidate.id)}>
            {t("giveRest", {
              name: restCandidate.displayName,
              you: you(restCandidate.id),
            })}
          </ShortcutButton>
        )}
      </div>
    </div>
  );
}

function ShortcutButton({
  children,
  onClick,
}: {
  children: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="tap-target h-9 rounded-lg border border-border bg-wash-1 px-3 text-xs text-muted-foreground transition-colors hover:bg-muted"
    >
      {children}
    </button>
  );
}

/**
 * One share more or fewer.
 *
 * Drawn at 28px so two of them and the field between fit a 360px row beside
 * a name and an amount, and hit at 44px through `tap-target`. The 8px gap
 * either side of the field is what keeps the two hit areas off it: each one
 * reaches 8px past its own edge.
 *
 * Named for the person and the direction, because a row of "minus" and
 * "plus" buttons says nothing to somebody who cannot see which row they are
 * on.
 */
function StepButton({
  label,
  onClick,
  disabled = false,
  pressed,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  /** Set on a switch, such as the sign of an adjustment; absent on a step. */
  pressed?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "tap-target grid size-7 shrink-0 place-items-center rounded-full border border-border bg-card text-muted-foreground transition-colors hover:bg-muted disabled:opacity-40",
        pressed && "bg-accent text-foreground",
      )}
    >
      {children}
    </button>
  );
}

/**
 * The dashed pill that adds somebody who has not joined.
 *
 * Opens into a name field in place rather than a dialog over the sheet: this
 * is one field on the way to finishing an entry, and a modal on top of a modal
 * is a second thing to dismiss before getting back to what you were doing.
 *
 * Stays open while the request is in flight and closes when the person
 * exists, so a slow network reads as "still working" rather than as a field
 * that swallowed a name.
 */
function AddGuestPill({
  onAdd,
  addKnown,
  label,
}: {
  onAdd: (name: string) => Promise<void>;
  addKnown?: {
    readonly groupId: string;
    readonly onAdd: (person: KnownPerson) => Promise<void>;
  };
  label: string;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const known = useKnownPeople(
    addKnown?.groupId ?? null,
    open && Boolean(addKnown),
  );
  const matches = addKnown ? matchKnownPeople(known, name) : [];

  const pick = async (person: KnownPerson) => {
    if (!addKnown || saving) return;
    setSaving(true);
    try {
      await addKnown.onAdd(person);
      setName("");
      setOpen(false);
    } finally {
      setSaving(false);
    }
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="tap-target inline-flex h-10 items-center gap-2 rounded-full border border-dashed border-border pr-3 pl-1 text-sm font-normal text-muted-foreground transition-colors hover:bg-muted"
      >
        <span
          aria-hidden="true"
          className="grid size-[30px] shrink-0 place-items-center rounded-full border border-dashed border-border"
        >
          <Plus className="size-4" />
        </span>
        <span className="truncate">{label}</span>
      </button>
    );
  }

  const submit = async () => {
    const trimmed = name.trim();
    // Guarded here and not only by the disabled attribute: a keyboard Enter
    // reaches this whatever the button looks like.
    if (trimmed === "" || saving) return;
    setSaving(true);
    try {
      await onAdd(trimmed);
      setName("");
      setOpen(false);
    } finally {
      setSaving(false);
    }
  };

  const field = (
    <span className="inline-flex items-center gap-1.5">
      <Input
        autoFocus
        // Esc closes this field and not the dialog around it, when the split
        // is laid out on the entry dialog: see `add-entry-drawer.tsx`.
        data-own-escape=""
        value={name}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            void submit();
          }
          if (event.key === "Escape") setOpen(false);
        }}
        placeholder={label}
        aria-label={label}
        maxLength={120}
        className="h-10 w-40"
      />
      <button
        type="button"
        onClick={() => void submit()}
        disabled={name.trim() === "" || saving}
        aria-label={label}
        className="tap-target grid size-10 shrink-0 place-items-center rounded-full border border-border bg-wash-1 text-muted-foreground disabled:opacity-50"
      >
        <Check aria-hidden="true" className="size-4" />
      </button>
    </span>
  );

  if (matches.length === 0) return field;

  // The pills wrap; the list takes a line of its own under the field, so it
  // reads as the field's answer rather than as more people in the split.
  return (
    <>
      {field}
      <KnownPeopleList
        people={matches}
        query={name}
        disabled={saving}
        onPick={(person) => void pick(person)}
        className="basis-full"
      />
    </>
  );
}
