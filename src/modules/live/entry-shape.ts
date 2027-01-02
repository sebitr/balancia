import { SPLIT_METHODS } from "@/modules/expenses/split";
import { z } from "zod";

/**
 * What a form says about the entry in it while somebody fills it in, and what
 * the rest of the group is told. Read by both sides, so no server code here.
 *
 * Adding says what the entry looks like so far. Editing says only which entry:
 * what is being changed about it is nobody's business until it is saved, and
 * a figure that is half changed would be taken for the real one.
 */

/** How long an entry is believed after the form last spoke. */
export const LIVE_ENTRY_TTL_SECONDS = 60;

const people = z.array(z.uuid()).max(200);

const detailsSchema = z.object({
  type: z.enum(["expense", "income", "settle"]),
  description: z.string().trim().max(200),
  /** Minor units, as everywhere on the wire; null until there is one. */
  amount: z
    .string()
    .regex(/^\d{1,15}$/)
    .nullable(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  category: z.string().max(100),
  /** Who paid; for a repayment, who pays. */
  payerIds: people,
  /** Who a repayment goes to. */
  toId: z.uuid().nullable(),
  splitMethod: z.enum(SPLIT_METHODS),
  includedIds: people,
});

const spoken = {
  /** Made by the form when it opens, and the same until it closes. */
  id: z.uuid(),
  /**
   * Higher each time the form speaks. Requests overtake each other, and the
   * one that says the form was closed must not be undone by a slower one that
   * was sent before it.
   */
  seq: z.int().min(0).max(1_000_000_000),
};
const entry = {
  entity: z.enum(["expense", "settlement"]),
  entityId: z.uuid(),
};

export const liveEntryInputSchema = z.discriminatedUnion("state", [
  z.object({
    ...spoken,
    state: z.literal("adding"),
    /** Absent until something has been typed: the name comes first. */
    details: detailsSchema.nullable(),
  }),
  z.object({ ...spoken, ...entry, state: z.literal("editing") }),
  z.object({ ...spoken, ...entry, state: z.literal("saved") }),
  z.object({ ...spoken, state: z.literal("ended") }),
]);

export type LiveEntryInput = z.infer<typeof liveEntryInputSchema>;
export type LiveEntryDraft = z.infer<typeof detailsSchema>;

export interface LivePerson {
  readonly id: string;
  readonly name: string;
}

export interface LiveEntryDetails {
  readonly type: LiveEntryDraft["type"];
  readonly description: string;
  readonly amount: string | null;
  readonly currency: string;
  readonly category: string;
  readonly payers: readonly LivePerson[];
  readonly to: LivePerson | null;
  readonly splitMethod: LiveEntryDraft["splitMethod"];
  readonly included: readonly LivePerson[];
  /** Whether that is the whole group, which the reader's page may not know. */
  readonly everyone: boolean;
}

/** One form somebody else in the group has open. */
export interface LiveEntry {
  readonly id: string;
  readonly state: "adding" | "editing" | "saved";
  readonly who: LivePerson;
  readonly entity: "expense" | "settlement" | null;
  readonly entityId: string | null;
  readonly details: LiveEntryDetails | null;
  /** Seconds left before it is no longer believed, unless it is said again. */
  readonly ttl: number;
}
