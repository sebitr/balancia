import { Amount } from "@/components/money/amount";
import { MetaLine, Section } from "@/components/entries/detail-blocks";

/**
 * The expense, beside its receipt in the viewer.
 *
 * What somebody holds a receipt up against: what it was, when, who paid, what
 * it came to, and how it was split. Nothing here is worked out afresh. The
 * screen behind the viewer hands in the pieces it already drew — its own
 * header line, `YourStake` and `SplitCard` from `entries/stake-blocks.tsx` —
 * so the two can never disagree about a figure.
 *
 * The total is a fact about the entry, the same for everybody in it, so it
 * carries no sign and no colour, as on the screen's own hero (`BigAmount`).
 * The direction lives in `stake` and in the split's own words, each in its
 * money tone, never in the accent.
 *
 * It draws its own card surface: the viewer behind it is dark in both themes,
 * and the screen's text colours assume a light or a dark page, not a plum one.
 *
 * Presentational and free of hooks, so a Server Component renders it with the
 * server-only blocks inside it and passes it across as a finished node.
 */
export function ExpenseGlance({
  title,
  facts,
  minorUnits,
  currency,
  stake,
  splitLabel,
  split,
}: {
  /** The entry's description. */
  title: string;
  /** Already worded, in the header's order: the date, who paid. */
  facts: readonly React.ReactNode[];
  /** The total, in the entry's own currency. */
  minorUnits: string;
  currency: string;
  /** The reader's own part in it, as the screen words it. */
  stake?: React.ReactNode;
  /** "Split between" or "Credited to". */
  splitLabel: string;
  /** The people and their shares, as the screen lists them. */
  split: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 rounded-2xl bg-card p-4 text-card-foreground lg:gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-base font-semibold break-words">{title}</h2>
        {facts.length > 0 && (
          <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <MetaLine items={facts} />
          </p>
        )}
      </div>

      <div className="flex flex-col gap-1.5">
        <Amount
          minorUnits={minorUnits}
          currency={currency}
          className="text-2xl font-semibold tracking-[-0.02em]"
        />
        {stake}
      </div>

      {/* The people and their shares are for the side panel. On a phone the
          summary sits over the receipt, and a list of everybody would cover
          the figures the reader opened the photo to check. */}
      <div className="hidden lg:block">
        <Section label={splitLabel}>{split}</Section>
      </div>
    </div>
  );
}
