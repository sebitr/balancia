import { Download, Minus } from "lucide-react";
import { Amount } from "@/components/money/amount";
import { BalanceArrow } from "@/components/money/balance-arrow";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { initialOf } from "./initials";
import { cn } from "@/lib/utils";
import {
  TONE,
  toneFor,
  type BalanceTone,
} from "@/components/money/balance-tone";
import { LABEL, SECTION_HEADING } from "@/components/ui/section-heading";

/**
 * The read-only half of the entry vocabulary.
 *
 * `add-entry-form` and its blocks are how an entry is written; this is how one
 * is read back. The three detail screens — an expense, a revenue, a repayment —
 * are the same skeleton with different words in it: a header card that states
 * what kind of transaction this is and what it came to, one or two party cards
 * that name everybody it touched, the files, and the actions.
 *
 * Everything here is presentational and stays on the server. The only client
 * components in the tree are the leaves that have to be — `Amount`, which reads
 * the reader's number notation from context, and Base UI's `Avatar`.
 *
 * Sizes are scale steps. They arrived from the handoff as literals — the
 * screens were drawn at 390pt, so `text-[13px]` was written meaning thirteen
 * pixels on a phone — and a literal does render the size it names. What it
 * cannot do is move: `globals.css` lifts every step by a point below `md`, and
 * a literal sits out that lift. Two of them had drifted under the floor that
 * way (a 10px uppercase label above each field of the meta strip, an 11px
 * chip), and the row titles read a point under the `text-sm` the rest of the
 * app sets the same rows in. The mapping back was 10/11/12 -> `text-2xs`,
 * 13 -> `text-xs`, 14 -> `text-sm`, 17 -> `text-base`.
 *
 * The 40px figure below stays a literal: display numerals on a balance hero
 * are the scale's one documented exception, and this is one of them.
 */

/** Which of the three a screen is. Decides the chip. */
export type EntryTone = "expense" | "revenue" | "settlement";

/**
 * Colour marks the exception. An expense is what an entry is unless it says
 * otherwise, so its chip is plum on plum and carries no tone of its own. It
 * used to wear the accent, which put a coral chip above a coral-red figure
 * and, with a mint accent, a green expense chip beside the green income one.
 */
const CHIP_TONE: Record<EntryTone, string> = {
  expense: "bg-secondary text-secondary-foreground",
  revenue: "bg-positive/15 text-positive-ink",
  settlement: "bg-payer/15 text-payer-ink",
};

const DISC_TONE: Record<EntryTone, string> = {
  expense: "bg-wash-4",
  revenue: "bg-positive/25",
  settlement: "bg-payer/25",
};

/** Every card on these screens: one surface, one hairline, one radius. */
export function DetailCard({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "overflow-hidden rounded-xl bg-card shadow-[0_0_0_1px_var(--border)]",
        className,
      )}
    >
      {children}
    </div>
  );
}

/**
 * A labelled group of rows.
 *
 * The split method rides beside the label rather than up in the header strip,
 * because it describes the rows below it and nothing else on the screen.
 */
export function Section({
  label,
  chip,
  children,
}: {
  label: string;
  chip?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex min-w-0 items-center gap-2">
        <h2 className={SECTION_HEADING}>{label}</h2>
        {chip}
      </div>
      {children}
    </section>
  );
}

/** The chip that names the transaction's kind, tinted and led by a glyph. */
export function TypeChip({
  tone,
  icon: Icon,
  label,
}: {
  tone: EntryTone;
  icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  label: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex h-[26px] shrink-0 items-center gap-1.5 rounded-full pr-2.5 pl-[5px] text-xs font-semibold",
        CHIP_TONE[tone],
      )}
    >
      <span
        className={cn(
          "grid size-[18px] shrink-0 place-items-center rounded-full",
          DISC_TONE[tone],
        )}
      >
        <Icon aria-hidden={true} className="size-[11px]" />
      </span>
      {label}
    </span>
  );
}

/**
 * A neutral fact about the entry — its category, how it was paid.
 *
 * The `small` form is the one that rides beside a section label rather than in
 * the header strip: it sits on a `text-2xs` line rather than a `text-base` one,
 * so it comes down a step to match.
 */
export function MetaChip({
  icon: Icon,
  small = false,
  children,
}: {
  icon?: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  small?: boolean;
  children: React.ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-full bg-secondary font-medium text-secondary-foreground",
        small
          ? "h-[22px] gap-[5px] px-[9px] text-2xs"
          : "h-[26px] gap-1.5 px-2.5 text-xs",
      )}
    >
      {Icon && (
        <Icon
          aria-hidden={true}
          className={cn("shrink-0", small ? "size-[11px]" : "size-3")}
        />
      )}
      {children}
    </span>
  );
}

/** Outlined rather than filled: a count is not a fact about the money. */
export function CountChip({
  icon: Icon,
  label,
  children,
}: {
  icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  /** Read instead of the bare figure, which on its own says nothing. */
  label: string;
  children: React.ReactNode;
}) {
  return (
    <span className="inline-flex h-[26px] shrink-0 items-center gap-1.5 rounded-full border border-input px-2.5 text-xs font-medium text-muted-foreground">
      <Icon aria-hidden={true} className="size-[11px] shrink-0" />
      <span aria-hidden="true">{children}</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

/**
 * Which side of the figure this reader's notation puts the currency on.
 *
 * The handoff draws `− CHF 364.00`, which is where an English reader expects
 * it — and every other figure on the screen goes through `Intl`, which in
 * French puts it after. Left as drawn, one screen said `− CHF 364,00` at the
 * top and `121,33 CHF` in every row underneath.
 */
function currencyLeads(locale: string, currency: string): boolean {
  const parts = new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
  }).formatToParts(1);
  const at = parts.findIndex((part) => part.type === "currency");
  return at !== -1 && at < parts.findIndex((part) => part.type === "integer");
}

/**
 * The figure the whole screen is about, and the line that says what it means
 * to whoever is reading.
 *
 * The total is a fact about the entry, the same for everybody in it, so it
 * carries no sign and no colour. It used to be a red "− 90.00" on every
 * expense — the "you owe" red, in front of the person who had paid for the
 * table and was owed most of it. The direction belongs to each person's part
 * in the money rather than to the total, and the `caption` under it is where
 * the reader's own part is said, in words and in its money tone.
 *
 * The currency sits on the figure's baseline at a third of its size: it
 * qualifies the number rather than competing with it. The row wraps rather
 * than running off the card, so a seven-figure total on a narrow phone puts
 * its currency on a line of its own instead of losing digits under the edge.
 *
 * From `lg` the card is as wide as a table, so the figure takes the left of
 * it and the reader's part the right, rather than one under the other.
 *
 * That makes this one of the two exceptions written out at `formatMoney`; the
 * caption under it, like every other figure on the screen, is in the app's
 * one notation.
 */
export function BigAmount({
  minorUnits,
  currency,
  locale,
  caption,
}: {
  minorUnits: string;
  currency: string;
  /** The reader's number notation, which decides where the currency sits. */
  locale: string;
  /** The reader's own part in it, one line under the figure. */
  caption?: React.ReactNode;
}) {
  const leads = currencyLeads(locale, currency);
  const qualifier = (
    <span className="text-base font-medium text-muted-foreground">
      {currency}
    </span>
  );

  return (
    <div className="flex flex-col gap-2 lg:flex-row lg:flex-wrap lg:items-center lg:justify-between lg:gap-x-6 lg:text-right">
      <span className="flex flex-wrap items-baseline gap-x-2 leading-none">
        {leads && qualifier}
        <span className="text-[40px] font-semibold tracking-[-0.03em]">
          <Amount minorUnits={minorUnits} currency={currency} display="none" />
        </span>
        {!leads && qualifier}
      </span>
      {caption}
    </div>
  );
}

/**
 * The reader's part in an entry, as one sentence under its total.
 *
 * The sentence arrives whole from the catalogue; the part of it that carries
 * a direction — "you get back €60.00" — comes wrapped in a `StakeTone`, and
 * only that part is coloured. Colour is the last cue here, never the first:
 * the words already say which way the money goes.
 */
export function StakeLine({
  quiet = false,
  children,
}: {
  /** For a reader with no part in the entry: nothing to stand out. */
  quiet?: boolean;
  children: React.ReactNode;
}) {
  return (
    <p
      className={cn(
        "text-sm font-medium",
        quiet ? "text-muted-foreground" : "text-foreground",
      )}
    >
      {children}
    </p>
  );
}

/** The directional half of a `StakeLine`, in its money tone. */
export function StakeTone({
  tone,
  children,
}: {
  tone: BalanceTone;
  children: React.ReactNode;
}) {
  return (
    <span className={cn("font-semibold", TONE[tone].ink)}>{children}</span>
  );
}

/** One field of the strip under the amount: its name, then what it says. */
export function MetaField({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-[3px]", className)}>
      <span className={LABEL}>{label}</span>
      <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium">
        {children}
      </span>
    </div>
  );
}

/** Separated from the amount above it, and the width of the card. */
export function MetaStrip({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "grid grid-cols-2 gap-3 border-t border-border pt-3.5",
        className,
      )}
    >
      {children}
    </div>
  );
}

/**
 * Which of three things a face is: whoever put the money in, you, or anybody
 * else. Amber is the payer and wins over coral: a reader who paid is amber,
 * because the payer is usually in the split as well and coral would hide the
 * one role that matters for who is owed. Coral is "this is you" everywhere
 * else in the app.
 */
export type PersonTone = "other" | "self" | "payer";

const AVATAR_TONE: Record<PersonTone, string> = {
  other: "bg-secondary font-semibold text-secondary-foreground",
  self: "bg-primary/18 font-bold text-primary-ink",
  payer: "bg-payer font-bold text-payer-foreground",
};

export function PersonAvatar({
  name,
  tone = "other",
  small = false,
}: {
  name: string;
  tone?: PersonTone;
  /** The 22px form, for the two faces inside a meta field. */
  small?: boolean;
}) {
  return (
    <Avatar className={cn("shrink-0", small ? "size-[22px]" : "size-[30px]")}>
      <AvatarFallback
        className={cn(small ? "text-2xs" : "text-xs", AVATAR_TONE[tone])}
      >
        {initialOf(name)}
      </AvatarFallback>
    </Avatar>
  );
}

/**
 * Every row in these cards is 56px and states its own height.
 *
 * No vertical padding: a row that grew with its contents would leave the two
 * party cards on the same screen at different row heights, and the figures in
 * them would stop lining up across the gap between them.
 */
export const ROW = "flex min-h-[56px] items-center gap-2.5 px-3.5 lg:px-4";

/** A person and one figure — who paid, who received. */
export function PartyRow({
  name,
  label = name,
  tone,
  minorUnits,
  currency,
}: {
  name: string;
  /** What the row calls them, when that is not their name: "You". */
  label?: string;
  tone: PersonTone;
  minorUnits: string;
  currency: string;
}) {
  return (
    <div className={ROW}>
      <PersonAvatar name={name} tone={tone} />
      <span className="min-w-0 flex-1 truncate text-sm font-semibold">
        {label}
      </span>
      <Amount
        minorUnits={minorUnits}
        currency={currency}
        className="shrink-0 text-sm font-semibold"
      />
    </div>
  );
}

/**
 * Who an entry was split between, one line per person.
 *
 * This was a three-column table — person, share, balance — and on a phone it
 * did not fit: 370px of minimum widths in a 343px card that clips, so the
 * balance column lost its last digits and its heading read "BALANC". Nothing
 * in a table can give way except the names, and they had nothing left to give.
 *
 * So each person is a row of two lines instead. The first is the name and
 * the share, the one figure the list has in common, right-aligned so the
 * shares line up down the card. The second says in words what the entry did
 * to that person — the column of bare "+ €60.00" said it only in a sign and
 * a colour, with the words hidden for screen readers. That line has the full
 * width of the row to itself and wraps rather than clipping.
 *
 * The heading above the shares is drawn for the eye only; each figure carries
 * its own name for a screen reader, which reads the list a row at a time.
 *
 * Below `lg` only. A desk column has twice the room the table needed, and
 * there the screen draws `SplitTableShell` instead — see there.
 */
export function SplitList({
  figureLabel,
  children,
}: {
  /** What the right-hand figure is: a share, or what was credited. */
  figureLabel: string;
  children: React.ReactNode;
}) {
  return (
    <>
      <div
        aria-hidden="true"
        className={cn(
          "flex h-8 items-center justify-end border-b border-border bg-wash-1 px-3.5 lg:px-4",
          LABEL,
        )}
      >
        {figureLabel}
      </div>
      <ul className="divide-y divide-border">{children}</ul>
    </>
  );
}

/**
 * One person's line in that list.
 *
 * Two lines in the same 56px every other row on these screens stands at: the
 * padding is what the second line takes from the height, not something added
 * to it, so a row with no outcome to state is the same height as one with.
 */
export function SplitRow({
  name,
  label = name,
  tone,
  minorUnits,
  currency,
  figureLabel,
  note,
  outcome,
}: {
  name: string;
  /** What the row calls them, when that is not their name: "You". */
  label?: string;
  tone: PersonTone;
  /** Why the figure is what it is, where that needs saying. */
  note?: string | null;
  minorUnits: string;
  currency: string;
  /** Read before the figure, which on its own does not say what it is. */
  figureLabel: string;
  /** What this entry did to them, already worded; null when it moved nobody. */
  outcome: { text: string; tone: BalanceTone } | null;
}) {
  return (
    <li className="flex min-h-[56px] items-center gap-2.5 px-3.5 py-2 lg:px-4">
      <PersonAvatar name={name} tone={tone} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-baseline gap-2.5 text-sm font-semibold">
          <span className="min-w-0 flex-1 truncate">{label}</span>
          <span className="shrink-0 whitespace-nowrap">
            <span className="sr-only">{figureLabel} </span>
            <Amount minorUnits={minorUnits} currency={currency} />
          </span>
        </span>
        {note && <span className="text-xs text-muted-foreground">{note}</span>}
        {outcome && (
          <span className={cn("text-xs font-medium", TONE[outcome.tone].ink)}>
            {outcome.text}
          </span>
        )}
      </span>
    </li>
  );
}

/**
 * Who an entry was split between, as a table — from `lg` up.
 *
 * `SplitList` is a list because a phone has 328–358px for this and the table
 * needed 370. A desk column has twice that, and there the dimension the list
 * had to fold away comes back: what each person paid, beside their share, so
 * a row shows *why* it comes out where it does. One row per person the entry
 * touched — the split, and anybody who paid without a share of it, who on a
 * phone is listed under "Paid by" instead.
 *
 * The last column keeps the list's words and their ink, and gains no sign.
 * The desktop board drew a signed "+ €107.00" there; #423 and `money.html`
 * settled that a figure beside the word for its direction goes unsigned, and
 * a table is no reason to say the direction twice. Where the entry moved
 * nobody the column is left out, as the list leaves out its second line.
 *
 * Figures are right-aligned and never cut: only the name truncates, and a
 * table too wide for its card scrolls inside it rather than the page.
 */
export function SplitTableShell({
  label,
  personLabel,
  figureLabel,
  paidLabel,
  outcomeLabel,
  children,
}: {
  /** The table's name for a screen reader: the section's own label. */
  label: string;
  personLabel: string;
  /** The share, or what was credited. */
  figureLabel: string;
  /** What each person paid, or on income received. */
  paidLabel: string;
  /** Null when the entry moved nobody, which drops the column. */
  outcomeLabel: string | null;
  children: React.ReactNode;
}) {
  return (
    <DetailCard>
      <div className="overflow-x-auto">
        <table aria-label={label} className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-border bg-wash-1">
              <th scope="col" className={cn(HEAD, "text-left")}>
                {personLabel}
              </th>
              <th scope="col" className={cn(HEAD, "text-right")}>
                {figureLabel}
              </th>
              <th scope="col" className={cn(HEAD, "text-right")}>
                {paidLabel}
              </th>
              {outcomeLabel !== null && (
                <th scope="col" className={cn(HEAD, "text-right")}>
                  {outcomeLabel}
                </th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">{children}</tbody>
        </table>
      </div>
    </DetailCard>
  );
}

/** The column headings, set as every other table's are, at the recipe's 36px. */
const HEAD =
  "h-9 px-3 text-xs font-medium tracking-[0.04em] whitespace-nowrap text-muted-foreground uppercase first:pl-4 last:pr-4";

/** A cell: 52px rows, figures that line up and never wrap. */
const CELL =
  "h-[52px] px-3 align-middle whitespace-nowrap tabular-nums first:pl-4 last:pr-4";

/** One person's row in that table. */
export function SplitTableRow({
  name,
  label = name,
  tone,
  share,
  paid,
  currency,
  note,
  outcome,
}: {
  name: string;
  /** What the row calls them, when that is not their name: "You". */
  label?: string;
  tone: PersonTone;
  /** Why the share is what it is, where that needs saying. */
  note?: string | null;
  /** Minor units, or null for somebody who paid and had no share. */
  share: string | null;
  /** Minor units, or null for somebody who paid nothing. */
  paid: string | null;
  currency: string;
  /** What the entry did to them, already worded; null drops the cell. */
  outcome: { text: string; tone: BalanceTone } | null;
}) {
  return (
    <tr>
      {/* The name heads its row, so a screen reader moving along it hears
          whose share and whose payment each figure is. `max-w-0` with the
          full width is what lets this one cell give way and truncate. */}
      <th
        scope="row"
        className={cn(CELL, "w-full max-w-0 text-left font-semibold")}
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <PersonAvatar name={name} tone={tone} />
          <span className="flex min-w-0 flex-col">
            <span className="truncate">{label}</span>
            {note && (
              <span className="truncate text-xs font-normal text-muted-foreground">
                {note}
              </span>
            )}
          </span>
        </span>
      </th>
      <td className={cn(CELL, "text-right")}>
        <Figure minorUnits={share} currency={currency} />
      </td>
      <td className={cn(CELL, "text-right")}>
        <Figure minorUnits={paid} currency={currency} />
      </td>
      {outcome && (
        <td
          className={cn(CELL, "text-right font-medium", TONE[outcome.tone].ink)}
        >
          {outcome.text}
        </td>
      )}
    </tr>
  );
}

/** A figure in the table, or a dash where that person has none. */
function Figure({
  minorUnits,
  currency,
}: {
  minorUnits: string | null;
  currency: string;
}) {
  return minorUnits === null ? (
    <span aria-hidden="true" className="text-muted-foreground">
      —
    </span>
  ) : (
    <Amount minorUnits={minorUnits} currency={currency} />
  );
}

/**
 * One person's line in a repayment's "what this changed".
 *
 * A repayment has no shares to tabulate — it has two people and one figure —
 * so it states the consequence in words instead of in columns: where that
 * person stood without this payment, and where they stand now.
 *
 * "Now" is their balance in the group, and "before" is that balance with this
 * repayment taken back out of it. The engine adds transactions in no
 * particular order, so this is honestly "without this one" rather than a
 * snapshot of a moment in the past.
 */
export function ChangeRow({
  name,
  tone,
  before,
  minorUnits,
  currency,
  settledLabel,
  standingLabel,
}: {
  name: string;
  tone: PersonTone;
  /** Where they stood without this repayment, already worded. */
  before: string;
  /** Where they stand now. */
  minorUnits: string;
  currency: string;
  /** Replaces the figure when there is nothing left to settle. */
  settledLabel: string;
  /** "still owes" / "still gets back", under the figure. */
  standingLabel: string;
}) {
  const balance = BigInt(minorUnits);
  const magnitude = balance < 0n ? -balance : balance;

  return (
    <div className={ROW}>
      <PersonAvatar name={name} tone={tone} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm font-semibold">{name}</span>
        {/* Wraps rather than truncating: it carries a figure, and on a narrow
            phone "Got back CHF 1,234.56 before this" lost its digits to an
            ellipsis. A name can be cut short; an amount cannot. */}
        <span className="text-2xs text-muted-foreground">{before}</span>
      </span>
      {balance === 0n ? (
        <span
          className={cn(
            "flex shrink-0 items-center gap-1.5 text-sm font-semibold",
            TONE.neutral.ink,
          )}
        >
          <Minus aria-hidden="true" className="size-[15px]" />
          {settledLabel}
        </span>
      ) : (
        <span className="flex shrink-0 flex-col items-end">
          <span
            className={cn(
              "flex items-center gap-1 text-sm font-semibold",
              TONE[toneFor(balance)].ink,
            )}
          >
            <BalanceArrow tone={toneFor(balance)} className="size-3.5" />
            <Amount minorUnits={magnitude.toString()} currency={currency} />
          </span>
          <span className="text-2xs text-muted-foreground">
            {standingLabel}
          </span>
        </span>
      )}
    </div>
  );
}

/**
 * An attachment that is not a picture: a PDF, or anything else.
 *
 * The trailing glyph is a download rather than the handoff's chevron, because
 * that is what a tap does: attachments are served with
 * `Content-Disposition: attachment` and a sandboxing CSP so a receipt can
 * never execute in the app's origin. A photo is the exception — the browser
 * draws the same response as an `<img>`, which runs nothing whatever the file
 * holds — so photos open in the in-app viewer instead, from
 * `components/attachments/attachment-list.tsx`, which still uses this row for
 * everything else. A PDF has no such safe surface here and keeps downloading.
 */
export function FileRow({
  href,
  name,
  meta,
}: {
  href: string;
  name: string;
  meta: string;
}) {
  return (
    <a
      href={href}
      download
      className={cn(
        ROW,
        "gap-3 transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:bg-accent",
      )}
    >
      <span className="grid size-8 shrink-0 place-items-center rounded-md bg-secondary text-muted-foreground">
        <FileGlyph />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm font-semibold">{name}</span>
        <span className="text-2xs text-muted-foreground">{meta}</span>
      </span>
      <Download
        aria-hidden="true"
        className="size-[18px] shrink-0 text-muted-foreground"
      />
    </a>
  );
}

/**
 * The generic file mark, drawn once so both detail screens agree on it — and
 * what a photo's thumbnail falls back to when the browser cannot draw it.
 */
export function FileGlyph() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4"
    >
      <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
      <path d="M14 2v5h6" />
    </svg>
  );
}

/**
 * Edit and Delete at the far end of the header, at every width.
 *
 * One set of controls, so there is one confirmation dialog and one tab stop
 * each. Below `lg` they are two 44px squares, their words kept for a screen
 * reader: a bar docked above the group's navigation took a quarter of a phone
 * and put Edit under the Add button. From `lg` they are labelled buttons.
 */
export function HeaderActions({ children }: { children: React.ReactNode }) {
  return <div className="flex shrink-0 items-center gap-2">{children}</div>;
}

/*
 * The square below `lg`. The `md:max-lg` pair is there because the button's
 * own `md:` sizes would otherwise win on a tablet.
 */
export const HEADER_ACTION =
  "max-lg:size-11 max-lg:rounded-xl max-lg:px-0 md:max-lg:size-11 md:max-lg:px-0";
export const HEADER_ACTION_ICON = "size-4.5 lg:size-4";
export const HEADER_ACTION_LABEL = "sr-only lg:not-sr-only";

/**
 * The facts a desk header carries under the title, one after another.
 *
 * Each is already worded — a date, "Amélie paid", a category — and the dots
 * between them are drawn for the eye only: a screen reader reads the facts
 * as the list they are rather than "dot" between each pair.
 */
export function MetaLine({ items }: { items: readonly React.ReactNode[] }) {
  return (
    <>
      {items.map((item, index) => (
        <span key={index} className="flex min-w-0 items-center gap-2">
          {index > 0 && <span aria-hidden="true">·</span>}
          {item}
        </span>
      ))}
    </>
  );
}
