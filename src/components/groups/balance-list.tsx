import Link from "next/link";
import { useTranslations } from "next-intl";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  TONE,
  toneFor,
  type BalanceTone,
} from "@/components/money/balance-tone";
import { Amount } from "@/components/money/amount";
import { BalanceArrow } from "@/components/money/balance-arrow";
import { PUSH } from "@/components/motion/transitions";
import { cn } from "@/lib/utils";

/**
 * Everyone's net position, most negative first. Each row is two lines: the
 * name and the balance, then the centred comparison bar across the whole card.
 * As a column between the two it cost the name its room, and a phone showed
 * "Maximili…". The bar stays secondary to the figure and its word: it makes
 * the group's shape glanceable without turning a precise debt into a chart
 * guess.
 */

export interface BalanceRowView {
  readonly participantId: string;
  readonly name: string;
  readonly currency: string;
  /** Signed minor units: positive means this person is owed. */
  readonly minorUnits: string;
  readonly isSelf: boolean;
  /** ISO instant of the last nudge sent to them, if any. */
  readonly remindedAt: string | null;
}

export function BalanceList({
  rows,
  groupId,
  limit,
  participantCount,
}: {
  rows: readonly BalanceRowView[];
  groupId: string;
  limit: number;
  participantCount?: number;
}) {
  const t = useTranslations("group");
  const tMoney = useTranslations("money");
  const tTable = useTranslations("membersPage.table");
  const grouped = new Map<
    string,
    {
      participantId: string;
      name: string;
      isSelf: boolean;
      balances: BalanceRowView[];
    }
  >();
  for (const row of rows) {
    const person = grouped.get(row.participantId) ?? {
      participantId: row.participantId,
      name: row.name,
      isSelf: row.isSelf,
      balances: [],
    };
    person.balances.push(row);
    grouped.set(row.participantId, person);
  }
  const shown = [...grouped.values()].slice(0, limit);
  const people = participantCount ?? grouped.size;
  const largestByCurrency = new Map<string, bigint>();
  for (const row of rows) {
    const amount = BigInt(row.minorUnits);
    const magnitude = amount < 0n ? -amount : amount;
    const largest = largestByCurrency.get(row.currency) ?? 0n;
    if (magnitude > largest) largestByCurrency.set(row.currency, magnitude);
  }

  return (
    <section
      aria-labelledby="everyone-balances"
      className="flex flex-col gap-2.5"
    >
      <h2 id="everyone-balances" className="text-sm font-medium">
        {t("everyoneBalances")}
      </h2>

      <ul className="overflow-hidden rounded-xl bg-card ring-1 ring-border">
        {shown.map((person) => {
          // A settled name is quieter; one owed in one currency and owing in
          // another is not settled.
          const settled = person.balances.every(
            (balance) => toneFor(balance.minorUnits) === "neutral",
          );
          return (
            <li
              key={person.participantId}
              className="border-t first:border-t-0"
            >
              <Link
                // The row's own person, not the list they came from: somebody
                // tapping a balance is asking about that balance, and the
                // People screen answers a different question entirely.
                href={`/groups/${groupId}/members/${person.participantId}`}
                transitionTypes={PUSH}
                className="flex min-h-[52px] flex-col justify-center gap-2 px-3 py-2.5 transition-colors hover:bg-wash-1 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:translate-y-px motion-reduce:transition-none motion-reduce:active:translate-y-0 lg:px-4"
              >
                <span className="flex items-center gap-2">
                  <Avatar className="size-7 shrink-0">
                    <AvatarFallback
                      hueKey={person.isSelf ? undefined : person.participantId}
                      className={cn(
                        "text-2xs font-semibold",
                        person.isSelf
                          ? "bg-primary/15 text-primary-ink"
                          : "bg-accent text-accent-foreground",
                      )}
                    >
                      {person.name.trim().charAt(0).toUpperCase()}
                    </AvatarFallback>
                  </Avatar>
                  {/* The balance drops to a line of its own, at the right,
                      before the name is squeezed under 7rem. */}
                  <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="flex min-w-0 flex-[1_1_7rem] items-center gap-1.5">
                      <span
                        className={cn(
                          "line-clamp-2 min-w-0 text-sm font-medium wrap-anywhere",
                          settled && "text-muted-foreground",
                        )}
                      >
                        {person.name}
                      </span>
                      {person.isSelf && (
                        <span className="shrink-0 rounded-full bg-primary/15 px-1.5 text-2xs font-semibold text-primary-ink">
                          {tTable("you")}
                        </span>
                      )}
                    </span>
                    <span className="ml-auto flex shrink-0 flex-col items-end gap-1">
                      {person.balances.map((balance) => {
                        const tone = toneFor(balance.minorUnits);
                        return tone === "neutral" ? (
                          <span
                            key={balance.currency}
                            className={cn(
                              "text-xs font-medium",
                              TONE.neutral.ink,
                            )}
                          >
                            {t("settledUpRow")}
                          </span>
                        ) : (
                          <WordedBalance
                            key={balance.currency}
                            stacked
                            tone={tone}
                            minorUnits={balance.minorUnits}
                            currency={balance.currency}
                            word={
                              person.isSelf
                                ? t(
                                    tone === "positive"
                                      ? "youGetBack"
                                      : "youOwe",
                                  )
                                : tMoney(TONE[tone].labelKey)
                            }
                          />
                        );
                      })}
                    </span>
                  </span>
                </span>

                {person.balances.map((balance) => (
                  <ComparisonBar
                    key={balance.currency}
                    minorUnits={balance.minorUnits}
                    largest={largestByCurrency.get(balance.currency) ?? 0n}
                  />
                ))}
              </Link>
            </li>
          );
        })}

        {people > limit && (
          <li className="border-t">
            {/* People, not a balances screen of its own: the rows above
                already lead to one person each, and the only thing this row
                adds is the rest of them. */}
            <Link
              href={`/groups/${groupId}/members`}
              transitionTypes={PUSH}
              className="flex min-h-11 items-center justify-center px-3 text-xs font-medium text-primary-ink transition-colors hover:bg-wash-1 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              {t("viewAllPeople", { count: people })}
            </Link>
          </li>
        )}
      </ul>
    </section>
  );
}

/**
 * A balance in the app's one form: arrow, unsigned figure, word, all in the
 * tone's ink. The spaces are for the accessible name; flex does not draw them.
 */
export function WordedBalance({
  tone,
  minorUnits,
  currency,
  word,
  stacked = false,
}: {
  tone: BalanceTone;
  minorUnits: string;
  currency: string;
  word: string;
  /** On a phone, the word goes under the figure and its width to the name. */
  stacked?: boolean;
}) {
  return (
    <span
      className={cn(
        "flex items-center gap-x-1 text-sm font-semibold whitespace-nowrap",
        // At 320px the balance already has a line of its own.
        stacked && "min-[360px]:max-lg:flex-col min-[360px]:max-lg:items-end",
        TONE[tone].ink,
      )}
    >
      <span className="flex items-center gap-1">
        <BalanceArrow tone={tone} className="size-3.5" />
        <Amount
          minorUnits={minorUnits}
          currency={currency}
          signDisplay="never"
        />
      </span>{" "}
      <span className="text-xs font-medium">{word}</span>
    </span>
  );
}

function ComparisonBar({
  minorUnits,
  largest,
}: {
  minorUnits: string;
  largest: bigint;
}) {
  const value = BigInt(minorUnits);
  const magnitude = value < 0n ? -value : value;
  const width = largest === 0n ? 0 : Number((magnitude * 50n) / largest);

  return (
    <span
      aria-hidden="true"
      className="relative block h-[3px] w-full overflow-hidden rounded-full bg-wash-3"
    >
      <span className="absolute inset-y-0 left-1/2 w-px bg-foreground/20" />
      {value !== 0n && (
        <span
          className={cn(
            "absolute inset-y-0",
            value < 0n
              ? `right-1/2 ${TONE.negative.fill}`
              : `left-1/2 ${TONE.positive.fill}`,
          )}
          style={{ width: `${width}%` }}
        />
      )}
    </span>
  );
}
