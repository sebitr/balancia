import type { notifications } from "@/lib/db/schema";

/**
 * What a notification carries, and what it deliberately does not.
 *
 * A payload holds the *facts* needed to write the line — an amount, a
 * description, a group name — never the finished sentence. The reader can
 * change language between the moment something happened and the moment they
 * read about it, and a push message has to be written in the recipient's
 * language rather than in the language of whoever caused it.
 *
 * Money travels as minor units in a string, like everywhere else in Balancia:
 * a payload is JSON, and JSON numbers lose precision.
 */

export type NotificationType = (typeof notifications.$inferInsert)["type"];
export type NotificationCategory =
  (typeof notifications.$inferInsert)["category"];

/** Which switch in the profile governs which events. */
export const CATEGORY_BY_TYPE: Record<NotificationType, NotificationCategory> =
  {
    "expense.created": "expenses",
    "expense.updated": "expenses",
    "expense.deleted": "expenses",
    "settlement.created": "settlements",
    "settlement.updated": "settlements",
    "settlement.deleted": "settlements",
    "recurring.generated": "recurring",
    "recurring.stopped": "recurring",
    "import.completed": "imports",
    "reminder.received": "reminders",
    "invitation.received": "invitations",
    "invitation.declined": "invitations",
    "merge.requested": "invitations",
    "merge.confirm_requested": "invitations",
    "comment.created": "comments",
    "comment.mentioned": "comments",
    "comment.replied": "comments",
  };

/**
 * The categories a person has a switch for. `invitations` has none: a request
 * is answered from the inbox, so switching it off would take away the only
 * way to reply, and the answer to one is the inviter's only news of it.
 */
export type SwitchableCategory = Exclude<NotificationCategory, "invitations">;

export function isSwitchable(
  category: NotificationCategory,
): category is SwitchableCategory {
  return category !== "invitations";
}

/**
 * The kinds that are also emailed while they wait unread
 * (`waiting-emails.ts`): the ones that ask something of the reader. An
 * expense or a repayment is news, and news keeps until the app is opened.
 */
export const EMAILED_TYPES = [
  "reminder.received",
  "invitation.received",
  "merge.requested",
  "merge.confirm_requested",
  "comment.mentioned",
  "comment.replied",
] as const satisfies readonly NotificationType[];

interface BasePayload {
  /** Captured at write time, so the line still reads correctly after a rename. */
  readonly groupName: string;
}

export interface ExpensePayload extends BasePayload {
  readonly kind: "expense";
  /**
   * Set when an AI assistant made the change through `/mcp`. A fact and not a
   * name: the push says "via an AI assistant" and never the client's own
   * self-declared name. Absent on every notification written before it
   * existed, which reads as the person's own.
   */
  readonly viaAssistant?: true;
  readonly description: string;
  /** Minor units, as a string. */
  readonly amount: string;
  readonly currency: string;
}

/**
 * Settlements are written from the reader's point of view, so a payment
 * produces one draft per side rather than one draft with a neutral wording:
 * "Sam paid you €20" and "Sam recorded your payment of €20" are different
 * sentences about the same row.
 */
export interface SettlementPayload extends BasePayload {
  readonly kind: "settlement";
  /** See `ExpensePayload.viaAssistant`. */
  readonly viaAssistant?: true;
  readonly amount: string;
  readonly currency: string;
  /** "incoming" — the reader received it. "outgoing" — the reader paid. */
  readonly direction: "incoming" | "outgoing";
  /** The other person's display name. */
  readonly counterpartName: string;
}

export interface RecurringPayload extends BasePayload {
  readonly kind: "recurring";
  readonly description: string;
  readonly amount: string;
  readonly currency: string;
}

/** A recurring expense that adds nothing, because `names` have left. */
export interface RecurringStoppedPayload extends BasePayload {
  readonly kind: "recurringStopped";
  readonly description: string;
  readonly names: readonly string[];
}

export interface ImportPayload extends BasePayload {
  readonly kind: "import";
  readonly imported: number;
  readonly skipped: number;
  readonly failed: number;
}

/**
 * Someone asking for money they are owed.
 *
 * This is the one payload that carries finished text, and deliberately: the
 * sender chose that wording from the message library, or wrote it themselves.
 * Translating it would put words in their mouth, so `message` is treated like
 * an expense description — authored content, reproduced as written — while the
 * line under it is still rendered in the reader's own language from the facts.
 */
export interface ReminderPayload extends BasePayload {
  readonly kind: "reminder";
  /**
   * What the reader owes, one entry per currency.
   *
   * A list rather than a single amount because a separate-currency group can
   * leave the same two people owing in two currencies, and one reminder asks
   * about all of them.
   */
  readonly debts: readonly {
    /** Minor units, as a string. */
    readonly amount: string;
    readonly currency: string;
  }[];
  /** The person owed. The message addresses the debt, never the reader. */
  readonly creditorName: string;
  /**
   * The row in `reminders` this told them about, which knows whose place is
   * owed even after that place was merged into another. Absent from rows
   * written before reminders were emailed.
   */
  readonly reminderId?: string;
  readonly message: string;
}

/**
 * A reminder payload as it comes *back* out of the table.
 *
 * Reminders written before debts were grouped per person carry a single
 * `amount` and `currency` instead of `debts`. Those rows are still in people's
 * inboxes, so the renderer reads either shape — a notification already
 * delivered should not change what it says, or stop saying it.
 */
export interface StoredReminderPayload {
  readonly debts?: ReminderPayload["debts"];
  readonly amount?: string;
  readonly currency?: string;
}

/**
 * Somebody picked the reader from a group they share, as a seat in another.
 *
 * Deliberately no money: the request may have reached the wrong account, and
 * a group's balances are not a stranger's to read. What the reader is told is
 * the group's name, who asked, and the name the seat carries — the facts that
 * let them tell whether it is meant for them. The balance comes after Accept.
 */
export interface InvitationPayload extends BasePayload {
  readonly kind: "invitation";
  /** The seat's name in that group. */
  readonly seatName: string;
  /**
   * The seat was already in the group, a guest place an owner asked this
   * account to take (board D3): "Ada asks if you are Ben in Flat" rather
   * than "Ada added you to Flat". Still no money, for the same reason.
   */
  readonly existingSeat?: boolean;
  /**
   * The seat is in a copy the owner made from an earlier version of a group
   * the reader is in (`modules/snapshots/copy.ts`): "Ada made a copy of Ski
   * trip as on 3 March. Take your place as Ben?" The original's name as that
   * version had it, and the day the copy stands for, `YYYY-MM-DD`.
   */
  readonly copyOf?: { readonly name: string; readonly asOf: string };
}

/** The invited account said "Not me". Told to whoever sent the request. */
export interface InvitationDeclinedPayload extends BasePayload {
  readonly kind: "invitationDeclined";
  readonly seatName: string;
}

/**
 * Two places in one group are one person, and the reader is asked about
 * folding one into the other (§10 of `docs/design/people-across-groups.md`).
 *
 * `merge.requested` reaches the account holder when an owner started it from
 * the People page: "Ada asks if Benji is also you in Flat". `merge.confirm_requested`
 * reaches an owner when the account holder's merge has a conflict: "Ben asks
 * to merge Benji into their place". Names only, as a seat request's are: the
 * figures are drawn on the card from the group, which both readers are
 * already in, and never travel to a lock screen.
 */
export interface MergeRequestPayload extends BasePayload {
  readonly kind: "merge";
  /** The place that stays, by its name in the group. */
  readonly keptName: string;
  /** The place folded into it. */
  readonly mergedName: string;
}

/**
 * Something was said about an entry. Its type says what that is to the reader:
 * they are part of the entry, they are named, or they are answered.
 *
 * Never the words themselves: a comment can be edited or taken back, and a
 * copy on a lock screen cannot.
 */
export interface CommentPayload extends BasePayload {
  readonly kind: "comment";
  readonly expenseId: string;
  /** The entry's description. */
  readonly description: string;
}

export type NotificationPayload =
  | ExpensePayload
  | SettlementPayload
  | RecurringPayload
  | RecurringStoppedPayload
  | ImportPayload
  | ReminderPayload
  | InvitationPayload
  | InvitationDeclinedPayload
  | MergeRequestPayload
  | CommentPayload;

/** One notification as the inbox and the renderer see it. */
export interface NotificationEntry {
  readonly id: string;
  readonly groupId: string;
  readonly type: NotificationType;
  readonly category: NotificationCategory;
  readonly entityType: string;
  readonly entityId: string | null;
  readonly actorLabel: string | null;
  readonly payload: NotificationPayload;
  readonly createdAt: Date;
  readonly readAt: Date | null;
}

/**
 * The switches, as the profile page shows them: one for each category, which
 * decide what is raised at all, and `email`, which decides only whether what
 * waits unread is emailed as well.
 */
export interface NotificationPreferences {
  readonly expenses: boolean;
  readonly settlements: boolean;
  readonly recurring: boolean;
  readonly imports: boolean;
  readonly reminders: boolean;
  readonly comments: boolean;
  readonly email: boolean;
}

/**
 * What a client is offered and what it saves. `email` is absent from the first
 * where this server sends none. Both it and `comments` are absent from the
 * second when the client is older than the switch: left out, the stored value
 * stays.
 */
export type NotificationPreferencesInput = Omit<
  NotificationPreferences,
  "comments" | "email"
> & { readonly comments?: boolean; readonly email?: boolean };

export const DEFAULT_PREFERENCES: NotificationPreferences = {
  expenses: true,
  settlements: true,
  recurring: true,
  imports: true,
  reminders: true,
  comments: true,
  email: true,
};
