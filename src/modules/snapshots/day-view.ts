import { z } from "zod";
import { parseSnapshot, type SnapshotRefusal } from "./schema";

/**
 * What frame S2 shows of one kept version: its balances and its entries,
 * newest first, read out of the stored export.
 *
 * The version is checked by the restorer's own reader first, so a version
 * this server could not make a copy of does not get a screen that pretends
 * it could. The balances are the export's own: worked out by the balance
 * engine on the night the version was kept, which is the figure the group
 * showed that day. The restorer's reader leaves them out (a copy works them
 * out again), so they are read here on their own.
 */

/** Rows drawn at most. A copy shows the rest; this is a look, not a ledger. */
export const DAY_VIEW_ROWS = 200;

export interface DayEntry {
  readonly kind: "expense" | "income" | "repayment";
  readonly id: string;
  readonly date: string;
  readonly description: string;
  readonly amount: string;
  readonly currency: string;
  /** Who paid or received it; for a repayment, who paid whom. */
  readonly from: readonly string[];
  readonly to: string | null;
}

export interface DayView {
  readonly groupName: string;
  readonly peopleCount: number;
  readonly balances: readonly {
    readonly currency: string;
    readonly entries: readonly {
      readonly participantId: string;
      readonly displayName: string;
      readonly amount: string;
    }[];
  }[];
  readonly entries: readonly DayEntry[];
  /** Entries beyond `DAY_VIEW_ROWS`, not drawn. */
  readonly hidden: number;
}

const minor = z.string().regex(/^-?\d{1,30}$/);

const balancesShape = z
  .array(
    z.object({
      currency: z.string().regex(/^[A-Z]{3}$/),
      entries: z.array(
        z.object({
          participantId: z.string(),
          displayName: z.string(),
          amount: minor,
        }),
      ),
    }),
  )
  .catch([]);

export function readDayView(
  content: unknown,
):
  | ({ readonly ok: true } & DayView)
  | ({ readonly ok: false } & SnapshotRefusal) {
  const parsed = parseSnapshot(content);
  if (!parsed.ok) return parsed;
  const { snapshot } = parsed;

  const raw =
    typeof content === "object" && content !== null
      ? (content as { balances?: unknown }).balances
      : undefined;
  const balances = balancesShape.parse(raw ?? []).map((group) => ({
    currency: group.currency,
    // Somebody square with everybody has nothing to show on a day view.
    entries: group.entries.filter((entry) => BigInt(entry.amount) !== 0n),
  }));

  // Names from the list of places, which the restorer's reader keeps, rather
  // than from the copies an entry carries of them.
  const names = new Map(
    snapshot.participants.map((place) => [place.id, place.displayName]),
  );
  const nameOf = (id: string) => names.get(id) ?? "?";

  const entries: DayEntry[] = [
    ...snapshot.expenses.map((expense): DayEntry => ({
      kind: expense.direction === "in" ? "income" : "expense",
      id: expense.id,
      date: expense.expenseDate,
      description: expense.description,
      amount: String(expense.amount),
      currency: expense.currency,
      from: expense.payers.map((payer) => nameOf(payer.participantId)),
      to: null,
    })),
    ...snapshot.settlements.map((settlement): DayEntry => ({
      kind: "repayment",
      id: settlement.id,
      date: settlement.settledOn,
      description: "",
      amount: String(settlement.amount),
      currency: settlement.currency,
      from: [nameOf(settlement.fromParticipantId)],
      to: nameOf(settlement.toParticipantId),
    })),
  ].sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? 1 : -1));

  return {
    ok: true,
    groupName: snapshot.group.name,
    peopleCount: snapshot.participants.length,
    balances: balances.filter((group) => group.entries.length > 0),
    entries: entries.slice(0, DAY_VIEW_ROWS),
    hidden: Math.max(entries.length - DAY_VIEW_ROWS, 0),
  };
}
