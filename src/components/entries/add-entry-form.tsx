"use client";

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import Link from "next/link";
import { useRouter, unstable_rethrow } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { useDateFormatter, useNumberLocale } from "@/i18n/format-context";
import {
  AlignLeft,
  CalendarDays,
  Repeat,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { BusyLabel } from "@/components/ui/busy-label";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import {
  Sheet,
  SheetContent,
  SheetTitle,
  SheetTitleAsHeading,
  openOnContent,
} from "@/components/ui/sheet";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Kbd, useModifierKey } from "@/components/ui/kbd";
import { useDeskWidth } from "@/components/ui/use-desk-width";
import { Switch } from "@/components/ui/switch";
import { toastUndoable } from "@/components/ui/sonner";
import { ScanReceiptEntry } from "@/components/receipts/scan-receipt-entry";
import type { ScannedExpense } from "@/components/receipts/scan-receipt-dialog";
import { useCategorySuggestion } from "@/components/expenses/use-category-suggestion";
import {
  formatMinorUnits,
  parseAmountToMinor,
  previewSplit,
  splitEntriesFor,
  suggestExactValues,
  suggestPercentages,
  type SplitMessage,
} from "@/components/expenses/expense-form-logic";
import { cn } from "@/lib/utils";
import { haptic } from "@/lib/haptics";
import { todayInZone } from "@/lib/timezones";
import { convertMoney, formatMoney, money } from "@/modules/currencies/money";
import {
  isValidSubcategoryFor,
  type LearnedMerchantMapping,
} from "@/modules/categorization";
import type { SplitMethod } from "@/modules/expenses/split";
import {
  convertExpenseToSettlementAction,
  convertSettlementToExpenseAction,
  createExpenseAction,
  createSettlementAction,
  deleteExpenseAction,
  deleteSettlementAction,
  restoreExpenseAction,
  restoreSettlementAction,
  updateExpenseAction,
  updateSettlementAction,
} from "@/modules/expenses/actions";
import {
  createRecurringAction,
  updateRecurringAction,
} from "@/modules/recurring/actions";
import {
  savedSeriesMessage,
  updatedSeriesMessage,
  type SavedSeries,
  type UpdatedSeries,
} from "@/components/recurring/saved-series";
import {
  scheduleSentence,
  weekdayName,
} from "@/components/recurring/schedule-sentence";
import { laterOf } from "@/modules/recurring/occurrences";
import { isKnownPayoutMethod } from "@/modules/payouts/fields";
import {
  PAYMENT_METHOD_IDS,
  countryForTimezone,
  methodsForCountry,
  type PaymentMethodId,
} from "@/modules/settlements/payment-methods";
import { repaymentSide } from "@/modules/settlements/side";
import { leaveRow } from "@/components/motion/row-motion";
import { AmountCard } from "./amount-card";
import { AttachFile, type EntryAttachment } from "./attach-file";
import { CategorySheet } from "./category-sheet";
import { useVocabulary } from "./vocabulary";
import {
  CurrencyPicker,
  openOnCurrencySearch,
} from "@/components/money/currency-picker";
import {
  amountIn,
  confirmationKey,
  directionOf,
  equalShare,
  hasAmount,
  noteAfterTypeSwitch,
  primaryActionKey,
  resetsForType,
  readPastedAmount,
  sanitiseAmount,
  summariseSplit,
  type EntryType,
} from "./entry-logic";
import {
  ALL_ENTRY_TYPES,
  EntryTypeTabs,
  entryTypeTabId,
} from "./entry-type-tabs";
import { markSaved } from "./just-saved";
import {
  enqueueEdit,
  enqueueEntry,
  enqueueRepayment,
  requestFlush,
} from "@/lib/offline/outbox";
import { randomKey } from "@/lib/offline/idb";
import { ownerFor } from "@/lib/offline/owner";
import { useDeviceActor } from "@/components/offline/device-actor";
import { ScanBanner, ScanRow, ReceiptItems } from "./receipt-blocks";
import {
  RecurrenceSheet,
  upcomingOccurrences,
  type RecurrenceState,
} from "./recurrence-sheet";
import { RowCard, Row, RowButton } from "./row-card";
import { describeSplit } from "./split-notes";
import { giveRemaining } from "./split-shortcuts";
import { SplitSheet } from "./split-sheet";
import { SplitSummaryRow } from "./split-summary-row";
import {
  OutstandingList,
  PairPicker,
  PairSheet,
  PaymentMethodRow,
  PaymentMethodSheet,
  type DebtPair,
} from "./settle-blocks";
import { settleOutcome, type SettleOutcome } from "./settle-outcome";
import {
  giveRestTo,
  multiPayerContributions,
  splitPaymentEqually,
  summariseMultiPayer,
} from "./multi-payer";
import { heardEntry } from "./heard-entry";
import { heardPeople } from "./heard-people";
import { HeardPeopleChips } from "./heard-people-chips";
import { VoiceButton } from "./voice-button";
import { SETTLED_SENTENCE, savedSummary } from "./saved-summary";
import { worthDrafting, type EntryDraftFields } from "./draft-fields";
import { SHEET_PARAM, withFragment } from "./drawer-fragment";
import { discardDraft, saveDraft } from "@/lib/offline/drafts";
import {
  worthSaving,
  type GroupSplitDefault,
} from "@/modules/groups/split-default";
import {
  addKnownPersonAction,
  addParticipantAction,
  setGroupSplitDefaultAction,
} from "@/modules/groups/actions";
import {
  EditingNote,
  MatchNote,
  useLiveMatch,
} from "@/components/live/form-notes";
import { useShareEntry } from "@/components/live/use-share-entry";
import { findDuplicate, type RecentEntry } from "./duplicate-note";
import { useDebounced } from "./use-debounced";
import type { EntryMember } from "./pills";
import type { KnownPerson } from "@/components/members/known-people";

/**
 * One adaptive form for expense, income and settlement.
 *
 * The shape of the screen is the argument: the 90% path is amount,
 * description, add — three taps — and everything else is collapsed until it is
 * needed. Paid-by and split are one summary row that opens a sheet. Category
 * is a chip. Recurrence is a pill. None of them cost vertical space until
 * somebody disagrees with the default. The primary button does not depend on
 * that, though: it is pinned under the body, so it is on screen whatever the
 * body holds and wherever it is scrolled to.
 *
 * Type is a segmented control rather than three routes because the three share
 * almost every field, and someone who picked wrong should not lose what they
 * typed. Only the amount colour, one middle block and the primary button
 * change with it.
 *
 * State lives here and is passed down; the pieces below are presentational.
 * Only one sheet can be open at a time — a single value, not a set of
 * booleans, so two sheets cannot both believe they are showing.
 *
 * The form owns the drawer's chrome as well as its body, because the title and
 * the primary button both change with the type and neither is worth lifting
 * into a shell that would then need told about it. What the shell owns is the
 * sheet itself: see `add-entry-drawer`.
 *
 * Editing reopens this same screen with `editing` filled in rather than a
 * screen of its own. There used to be a second form for it, and the two drifted
 * exactly as far apart as you would expect: one had a receipt scanner, item
 * splitting, a category picker that guessed and a currency list, the other had
 * four dropdowns and could not change an entry's type at all. One form means an
 * edit can do everything adding can, and it means a fix to either is a fix to
 * both.
 */

type OpenSheet =
  null | "split" | "category" | "currency" | "method" | "recur" | "pair";

/**
 * Opens the platform's calendar for a click anywhere on the date row.
 *
 * A phone opens it for a tap on the field itself, which is the whole reason
 * the invisible input over the row works there. A desktop browser does not: it
 * opens the calendar only for the small indicator at the field's right edge,
 * and here that indicator is invisible along with the rest of the control. So
 * clicking the word the row shows put the caret in a field nobody could see,
 * and the date could not be changed at all without a keyboard.
 *
 * `showPicker` reports failure by throwing — `NotAllowedError` without a user
 * gesture, `InvalidStateError` for a field that is not rendered — and both mean
 * the calendar stayed shut, which is where the reader already was. The field
 * still takes a typed date either way, so there is nothing to tell them.
 */
function openDatePicker(event: MouseEvent<HTMLInputElement>): void {
  const field = event.currentTarget;
  // Safari only learned this in 16; an older one keeps the behaviour it had.
  if (typeof field.showPicker !== "function") return;
  try {
    field.showPicker();
  } catch {
    /* empty */
  }
}

/**
 * An entry that already exists, as the fields that put it back on screen.
 *
 * Flat and already-formatted rather than the stored row: the two tables an
 * entry can live in have little in common past an amount and a date, and the
 * screen's business is fields. Whichever table it came from is `kind`, and it
 * is the only thing here the form cannot infer — saving has to know whether the
 * type it ends on still matches the table it started in.
 */
export interface EditingEntry {
  readonly kind: "expense" | "settlement";
  readonly id: string;
  readonly type: EntryType;
  /** Major units, as the reader would type them. */
  readonly amountText: string;
  readonly currency: string;
  readonly exchangeRate: string;
  readonly date: string;
  readonly description: string;
  readonly category: string;
  /** Only meaningful against `category`; "" when nobody was more specific. */
  readonly subcategory: string;
  /**
   * A repayment's description, and an expense's notes.
   *
   * One field because it is one column on each of the two tables. The settle
   * tab shows it and lets it be typed; the expense tabs have nowhere to put it
   * and hand back whatever they were given, which is how an imported entry
   * keeps notes that only its detail screen ever shows.
   */
  readonly notes: string;
  readonly payerId: string | null;
  /**
   * Everyone who put money in, with what each of them put.
   *
   * The ledger has always held several — the schema takes an array, the
   * service writes a row each, and the balance engine sums them — but this
   * screen only ever read `payers[0]`, so reopening a two-payer expense and
   * saving rewrote it as a one-payer one holding the whole amount. Nothing
   * said so.
   *
   * Absent on a repayment, which has a pair rather than payers.
   */
  readonly payers?: readonly {
    readonly participantId: string;
    /** Major units, as the reader would type them. */
    readonly amountText: string;
  }[];
  /**
   * The other side of a repayment. `payerId` is the one paying.
   *
   * Null on an expense, which has no second side until somebody says it was
   * really a repayment — and then it is the one thing they have to answer.
   */
  readonly settleTo: string | null;
  readonly includedIds: readonly string[];
  readonly splitMethod: SplitMethod;
  readonly splitValues: Readonly<Record<string, string>>;
  /** The stored label, which may predate the picker's list. */
  readonly paymentMethod: string;
  /**
   * What an expense holds that a repayment has nowhere to put. It stays with
   * the expense if this becomes one, and the form says so first.
   */
  readonly keeps?: { readonly files: number; readonly comments: number };
  /**
   * The version of the entry these fields were read from, as `getExpense` and
   * `getSettlement` hand it out.
   *
   * Sent back with the edit, which is refused if somebody else has saved the
   * entry since — see `EditConflictError`. The route always fills it in;
   * absent, the edit applies unconditionally, as every edit once did.
   */
  readonly version?: string;
}

/**
 * A recurring expense being changed, as what the form opens on.
 *
 * Its fields are the ones a half-written entry is restored from — the same
 * shape, seeded the same way, Repeats on — so reopening a rule costs the form
 * no second set of initial states. What a draft cannot say is beside them.
 *
 * Saving changes the rule for the entries still to come and no others: the
 * button says so, and so does the confirmation. `fields.date` is where the
 * edited rule starts, and `earliest` is as early as it may — see
 * `editWindow`.
 */
export interface EditingRule {
  readonly id: string;
  readonly fields: EntryDraftFields;
  readonly exchangeRate: string;
  /** Everyone who puts money in, when that is more than one person. */
  readonly payers?: readonly {
    readonly participantId: string;
    readonly amountText: string;
  }[];
  readonly earliest: string;
  readonly paused: boolean;
}

/**
 * What a save produced: the action's answer, and — when the entry changed
 * tables — the screen it now lives on.
 *
 * The id in the URL belongs to the row the conversion has just removed, so
 * where the entry went is only ever knowable from what the action hands back.
 * Typed by the shape the form reads rather than imported from the server's
 * `ActionResult`, which would drag a server module into this bundle.
 */
interface Outcome {
  readonly result: {
    readonly ok: boolean;
    readonly error?: string;
    /** Why it was refused, when the refusal named a reason — see `onReload`. */
    readonly code?: string;
    /**
     * What the action created, when it created something.
     *
     * Only the two `create` actions carry an id, and only that id gives the
     * confirmation somewhere to link back to. An update already knows where
     * it lives; a queued entry has no id until it syncs.
     */
    readonly data?: unknown;
  };
  readonly movedTo?: string;
  /**
   * Where a recurring entry stood once saved — what it added there and then,
   * and when it adds the next. Only the recurring path has one.
   */
  readonly series?: SavedSeries;
  /** The same, for a recurring entry that was changed rather than set up. */
  readonly updated?: UpdatedSeries;
  /**
   * The repayment this press has just recorded, when it recorded a new one.
   *
   * It is what the confirmation's Undo takes back out, so only a brand-new
   * repayment carries it. An edit has a row from before to go back to, and a
   * change of kind removed an entry on its way in — undoing either is not a
   * deletion, and offering one would destroy more than was just done.
   */
  readonly recordedSettlementId?: string;
}

/** As much of a description as the others are shown while it is typed. */
const SHARED_DESCRIPTION = 200;

/**
 * The expense an action just created, if it created one.
 *
 * `ActionResult` is generic over its payload and the four submit paths return
 * four different ones, so the shape is checked here rather than widened at
 * every return. Anything else — an update, a settlement, a queued entry —
 * simply has no id to offer, and the confirmation states its facts without
 * linking them.
 */
function createdExpenseId(result: {
  readonly data?: unknown;
}): string | undefined {
  const data = result.data;
  if (typeof data !== "object" || data === null) return undefined;
  const id = (data as { expenseId?: unknown }).expenseId;
  return typeof id === "string" ? id : undefined;
}

/** The same, for the person the split sheet just created. */
function createdParticipantId(result: {
  readonly data?: unknown;
}): string | undefined {
  const data = result.data;
  if (typeof data !== "object" || data === null) return undefined;
  const id = (data as { participantId?: unknown }).participantId;
  return typeof id === "string" ? id : undefined;
}

/**
 * Which of the rule's fields this frequency actually means.
 *
 * A daily rule has no weekday and no day of the month; a monthly one has one
 * or the other and never both. The server refuses the combinations that would
 * need a guess, so the form sends only what it means rather than everything it
 * happens to be holding.
 */
function sendsWeekday(state: RecurrenceState): boolean {
  return (
    state.frequency === "weekly" ||
    (state.frequency === "monthly" && state.weekOfMonth !== null)
  );
}

function sendsWeekOfMonth(state: RecurrenceState): boolean {
  return state.frequency === "monthly" && state.weekOfMonth !== null;
}

function sendsDayOfMonth(state: RecurrenceState): boolean {
  if (state.frequency === "daily" || state.frequency === "weekly") return false;
  return !(state.frequency === "monthly" && state.weekOfMonth !== null);
}

/**
 * Whether two rosters hold the same people, in whatever order.
 *
 * A split is a set: "Anna and Jonas" and "Jonas and Anna" are one answer, and
 * a chip that offered the second while the row showed the first would be
 * offering nothing.
 */
function sameMembers(
  one: readonly string[],
  other: readonly string[],
): boolean {
  if (one.length !== other.length) return false;
  const held = new Set(other);
  return one.every((id) => held.has(id));
}

const NO_MAPPINGS: readonly LearnedMerchantMapping[] = [];
/** A group with nothing in it yet: the duplicate note has nothing to match. */
const NO_RECENT: readonly RecentEntry[] = [];

/**
 * How long the fields have to hold still before the duplicate note appears.
 *
 * Long enough that typing an amount digit by digit does not flash it on and
 * off; short enough that it is there by the time somebody looks up.
 */
const DUPLICATE_DEBOUNCE_MS = 500;

/**
 * How long the form holds still before the draft is written.
 *
 * Longer than the duplicate note's: nobody sees this happen, so the only
 * thing the delay buys is fewer writes, and a second of typing is not work
 * worth losing.
 */
const DRAFT_DEBOUNCE_MS = 1000;
/** A group with no history yet — the picker simply has nothing to lead with. */
const NO_FREQUENT: readonly string[] = [];

export interface AddEntryFormProps {
  groupId: string;
  /**
   * The group's name, carried only so a queued entry can say which group it
   * belongs to while there is no server to ask. Optional because every screen
   * that renders this form already shows the name in its own chrome.
   */
  groupName?: string;
  members: readonly EntryMember[];
  /** The reader, who is the default payer. */
  selfId: string;
  currencyMode: "separate" | "converted";
  baseCurrency: string | null;
  defaultCurrency: string;
  /**
   * Group timezone — what "today" means for a new entry's date, and what the
   * recurrence schedule and the country both read.
   */
  timezone: string;
  /** Outstanding debts, most owed first, for the settle tab. */
  outstanding: readonly DebtPair[];
  /**
   * How this group has usually paid each other back, as the stored label.
   *
   * A hint over the method tiles, never a preselection. Absent in a group with
   * no repayments behind it. See `mostUsedPaymentMethod`.
   */
  usualPaymentMethod?: string | null;
  /**
   * Which entry types this screen can offer. All three by default; the offline
   * drawer passes the two that need no server. See `EntryTypeTabs`.
   */
  entryTypes?: readonly EntryType[];
  categoryMappings?: readonly LearnedMerchantMapping[];
  /** What this group files things under, most used first, for the picker. */
  frequentCategories?: readonly string[];
  semanticCategorization?: boolean;
  receiptScanning?: boolean;
  /** Whether the on-device reader is switched on (`RECEIPT_OCR_LOCAL`). */
  receiptOcrLocal?: boolean;
  /** The configured server-side reader, named. Never a key. */
  receiptOcrProvider?: string;
  /**
   * The entry being changed, when there is one. Absent means a new entry.
   */
  editing?: EditingEntry;
  /**
   * Set when `editing` came from the copy on this device rather than from the
   * server, which is the offline edit drawer. `replaces` names the queued edit
   * the fields were filled from, if there was one, so that saving includes it.
   *
   * No Delete there: removing an entry needs the server.
   */
  fromDevice?: { readonly replaces?: string };
  /**
   * Set where the group's balances are not known — the offline drawer. A
   * repayment then asks for its two people and says nothing about what is
   * owed, rather than reading an empty list as everyone being square.
   */
  balancesUnknown?: boolean;
  /**
   * A repayment the screen that opened this drawer already stated.
   *
   * The settle-up screen and the overview's settlement list both name a debt
   * before anybody taps it, so the form opens on the settle tab with that pair
   * already picked instead of asking the same question twice.
   *
   * `amountMinor` is what is outstanding *now*, read by the route rather than
   * copied off the URL — null when the debt has since been cleared, which
   * leaves the two people named and the amount for the reader to type. Never
   * set together with `editing`: one is an entry that exists, the other a
   * suggestion for one that does not.
   */
  prefill?: {
    readonly fromParticipantId: string;
    readonly toParticipantId: string;
    readonly amountMinor: string | null;
    readonly currency: string;
    /**
     * The payout method the settle screen was showing when it was tapped, as
     * a `PaymentMethodId`. Null from every other link into this drawer, and
     * from a settle screen whose reader never picked one.
     */
    readonly method: string | null;
  };
  /** Dismisses the drawer. Supplied by the shell, never by a route. */
  onClose?: () => void;
  /**
   * Told whether closing now would lose something the reader typed: a change
   * to an entry that already exists, to a recurring rule, or a repayment —
   * the three the form keeps no draft of (see `draftable`). The shell uses it
   * to keep a stray click beside the desk's dialog from closing it.
   */
  onUnkeptChange?: (unkept: boolean) => void;
  /**
   * Dismisses it too, but on a saved entry.
   *
   * Separate from `onClose` because the group behind is now out of date, and
   * only the shell knows when the drawer has finished leaving — which is the
   * earliest a refresh can be aimed at the group rather than at this route.
   */
  onSaved?: () => void;
  /**
   * Dismisses it on an entry that no longer exists — deleted, or moved to the
   * other table by a change of type. Separate from `onSaved` because the shell
   * cannot go back to a screen that has just been removed underneath it.
   *
   * `to` is where the entry went, when it went somewhere: a conversion writes
   * a new row in the other table, and its detail screen is the one thing the
   * reader actually wants to see afterwards. A deletion leaves nothing to look
   * at and passes nothing.
   */
  onRemoved?: (to?: string) => void;
  /**
   * Starts the form again from `editing` as it now stands.
   *
   * Offered only on an edit refused because somebody else saved the entry
   * first. Everything this reader typed is still on screen at that point, and
   * stays there until they press it: the fields are theirs, and whether their
   * change still stands against the other person's is a decision only they can
   * make. The shell does the work by remounting the form, which is the one
   * thing that reseeds every field, and the version sent with the next save,
   * from the entry the refusal's re-render brought back.
   */
  onReload?: () => void;
  /**
   * A sheet to open with the drawer, named by whoever linked here.
   *
   * Only the confirmation uses it today — see `describeSaved`. Absent for
   * every other way in, which is all of them.
   */
  openSheet?: OpenSheet;
  /**
   * The group's last few entries, for the duplicate note.
   *
   * Empty is the ordinary state of a new group and simply means the note
   * never appears.
   */
  recentEntries?: readonly RecentEntry[];
  /**
   * Whether this reader may add people to the group.
   *
   * The same permission the People screen asks for. Absent means no, which is
   * what a guest looking at somebody else's group gets.
   */
  canAddGuests?: boolean;
  /**
   * How this group usually splits things, already checked against the roster.
   *
   * A suggestion a new entry starts from — never applied to one being edited.
   * Null is the ordinary state.
   */
  defaultSplit?: GroupSplitDefault | null;
  /**
   * A half-written entry to reopen, already checked against the roster.
   *
   * Read by the drawer before this form mounts, so the fields are seeded
   * rather than applied a frame later — a drawer that appears empty and then
   * fills itself reads as two screens.
   */
  draft?: EntryDraftFields | null;
  /**
   * A recurring expense to change, rather than an entry. Never set together
   * with `editing`, `prefill` or `draft`. See `EditingRule`.
   */
  rule?: EditingRule;
  /**
   * Open with Repeats already on — the Recurring screen's way in. See
   * `REPEAT_PARAM`.
   */
  startRepeating?: boolean;
  /**
   * The tab a new entry opens on, when the link that opened it named one —
   * Settle up's "Record a repayment" opens on Repayment, with nobody picked.
   * See `TYPE_PARAM`. Outranked by anything that already says what the entry
   * is: one being edited, a draft, a stated debt.
   */
  startType?: EntryType;
}

export function AddEntryForm({
  groupId,
  groupName = "",
  members,
  selfId,
  currencyMode,
  baseCurrency,
  defaultCurrency,
  timezone,
  outstanding,
  usualPaymentMethod = null,
  entryTypes = ALL_ENTRY_TYPES,
  categoryMappings = NO_MAPPINGS,
  frequentCategories = NO_FREQUENT,
  semanticCategorization = false,
  receiptScanning = false,
  receiptOcrLocal = true,
  receiptOcrProvider,
  editing,
  fromDevice,
  balancesUnknown = false,
  prefill,
  onClose,
  onUnkeptChange,
  onSaved,
  onRemoved,
  onReload,
  openSheet,
  recentEntries = NO_RECENT,
  defaultSplit = null,
  draft: restored = null,
  canAddGuests = false,
  rule,
  startRepeating = false,
  startType = "expense",
}: AddEntryFormProps) {
  // A rule being changed seeds the fields the way a restored draft does.
  const draft = rule ? rule.fields : restored;
  const router = useRouter();
  const locale = useNumberLocale();
  /** The language sentences are in, which is not how numbers are written. */
  const language = useLocale();
  const dates = useDateFormatter();
  /*
   * Who is typing, stamped on anything this form leaves on the device — a
   * queued entry, a draft — so that it is only ever sent as, or offered back
   * to, them. See `owner.ts`.
   */
  const deviceActor = useDeviceActor();
  const owner = useMemo(
    () => (deviceActor ? ownerFor(deviceActor) : null),
    [deviceActor],
  );
  const t = useTranslations("addEntry");
  const tSplit = useTranslations("expenses.split");
  const tMethods = useTranslations("paymentMethods");
  /** A schedule in words, worded once for every screen: `scheduleSentence`. */
  const tSchedule = useTranslations("recurring.schedule");
  const tCommon = useTranslations("common");
  const tSeries = useTranslations("recurring.saved");
  const tUpdated = useTranslations("recurring.updated");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const repeatsId = useId();

  const splitText = (message: SplitMessage) =>
    tSplit(message.key, message.params);

  /*
   * A drawer opened from a stated debt starts where that debt left off: the
   * settle tab, both names, the outstanding figure and the currency it is owed
   * in. Seeded as initial state rather than applied in an effect, so the first
   * paint is already the filled form — an empty expense tab that rearranges
   * itself a frame later reads as the screen changing its mind.
   */
  const [type, setType] = useState<EntryType>(
    editing?.type ?? draft?.type ?? (prefill ? "settle" : startType),
  );
  const [amountText, setAmountText] = useState(
    editing?.amountText ??
      draft?.amountText ??
      (prefill?.amountMinor
        ? formatMinorUnits(prefill.amountMinor, prefill.currency)
        : ""),
  );
  const [currency, setCurrency] = useState(
    editing?.currency ??
      prefill?.currency ??
      draft?.currency ??
      defaultCurrency,
  );
  const [rate, setRate] = useState(
    editing?.exchangeRate ?? rule?.exchangeRate ?? "",
  );
  /**
   * The only way the currency changes, because the rate goes with it: a rate
   * belongs to one pair of currencies, and the old one left under the new
   * label is a figure nobody typed.
   *
   * The currency is set even when it reads as unchanged. Switching to a
   * repayment has just put the group's back, and this render still holds the
   * one from before.
   */
  const changeCurrency = (code: string) => {
    setCurrency(code);
    if (code !== currency) setRate("");
  };
  const [description, setDescription] = useState(
    editing?.description ?? draft?.description ?? "",
  );
  /**
   * What a repayment was for — the column has always called it notes.
   *
   * Kept apart from `description` rather than folded into it, because an
   * expense carries notes of its own that this screen never shows. Sharing one
   * value would let a tab switch overwrite an imported note with a title, and
   * the reader would never see it happen. What a switch to settle does instead
   * is move the title in when there is no note to displace, and take it back
   * out again on the way to an expense: `noteAfterTypeSwitch`.
   */
  const [notes, setNotes] = useState(editing?.notes ?? draft?.notes ?? "");
  const [category, setCategory] = useState(
    editing?.category ?? draft?.category ?? "",
  );
  // A category already on the entry is a decision somebody made, whoever made
  // it. Leaving it open to the classifier would let reopening an entry
  // silently refile it the moment the description was touched.
  const [categoryChosen, setCategoryChosen] = useState(
    draft ? draft.categoryChosen : (editing?.category ?? "") !== "",
  );
  const [subcategory, setSubcategory] = useState(
    editing?.subcategory ?? draft?.subcategory ?? "",
  );
  // Today where the group is, read on this device as the drawer opens. See
  // `todayInZone` for the UTC day this used to be.
  const [date, setDate] = useState(
    () => editing?.date ?? draft?.date ?? todayInZone(timezone),
  );

  const [payerId, setPayerId] = useState(
    editing?.payerId ?? draft?.payerId ?? selfId,
  );
  // A settlement has no split of its own, so it seeds the full membership: a
  // reader who switches to something that does split starts where a new entry
  // would rather than with a single name selected.
  /*
   * A new entry starts from the group's saved split when it has one.
   *
   * An entry being edited never does: what it says today is the thing being
   * corrected, and reseeding it from a default would change the one fact
   * nobody asked to change.
   */
  const [includedIds, setIncludedIds] = useState<readonly string[]>(() => {
    if (editing && editing.includedIds.length > 0) {
      return [...editing.includedIds];
    }
    // A draft outranks the group's default: it is what this reader was
    // actually doing, and the default is only what they usually do.
    if (draft) return [...draft.includedIds];
    if (defaultSplit) return [...defaultSplit.includedIds];
    return members.map((member) => member.id);
  });
  const [method, setMethod] = useState<SplitMethod>(
    editing?.splitMethod ??
      draft?.splitMethod ??
      defaultSplit?.method ??
      "equal",
  );
  const [values, setValues] = useState<Record<string, string>>(() => {
    if (editing) return { ...editing.splitValues };
    if (draft) return { ...draft.splitValues };
    return { ...defaultSplit?.values };
  });
  /** Set once per-item assignment has written exact amounts. */
  const [byItem, setByItem] = useState(false);

  /**
   * More than one person put the money in.
   *
   * Seeded from the entry being edited, which is what stops reopening a
   * two-payer expense from quietly rewriting it as a one-payer one: the form
   * used to take `payers[0]` and save the whole amount against them.
   */
  const [several, setSeveral] = useState(
    ((editing ?? rule)?.payers?.length ?? 0) > 1,
  );
  const [payerAmounts, setPayerAmounts] = useState<Record<string, string>>(
    () => ({
      ...(editing ?? rule)?.payers?.reduce<Record<string, string>>(
        (all, payer) => {
          all[payer.participantId] = payer.amountText;
          return all;
        },
        {},
      ),
    }),
  );

  /**
   * Whether to remember this split as the group's.
   *
   * Starts on when the split *is* the saved default, so a reader who opens
   * the sheet to look at it does not have to re-affirm what the group already
   * decided — and turning it off is how they stop using it.
   */
  const [alwaysSplit, setAlwaysSplit] = useState(defaultSplit !== null);

  const [recurrence, setRecurrence] = useState<RecurrenceState>(
    () =>
      draft?.recurrence ?? {
        enabled: startRepeating,
        frequency: "monthly",
        interval: 1,
        weekday: 1,
        dayOfMonth: Number(todayInZone(timezone).slice(8, 10)),
        weekOfMonth: null,
        endDate: null,
        count: null,
      },
  );

  const [scan, setScan] = useState<ScannedExpense | null>(null);
  const [bannerVisible, setBannerVisible] = useState(false);
  /**
   * Who the last dictated sentence named, still waiting to be answered.
   *
   * Held rather than applied. The amount and the description go straight into
   * their fields because a wrong one is visible where it landed; a payer is
   * not — the split row would read as true whoever was put in it — so a name
   * only ever becomes a chip, and the chip only ever becomes a field when it
   * is pressed. Each half is emptied as it is taken, which is what stops a
   * proposal the reader has already answered coming back at them the next
   * time they open the split sheet.
   */
  const [namedPeople, setNamedPeople] = useState<{
    payerId: string;
    participantIds: readonly string[];
  } | null>(null);
  /** Uploaded as they are chosen; linked to the entry when it is saved. */
  const [attachments, setAttachments] = useState<readonly EntryAttachment[]>(
    [],
  );

  /**
   * Who is repaying whom, as two people rather than as a debt.
   *
   * Held apart from `outstanding` because the two are only the same thing while
   * the repayment is new. Reopening one is asking about a debt that this very
   * settlement has already cleared, so it cannot be a row in that list — and
   * correcting the wrong name means picking somebody who never owed anything.
   * The list still writes here; it is one way to answer, not the state itself.
   *
   * Empty until the settle tab is reached, and left empty for an expense being
   * turned into one: there is no honest guess at who was repaid, and filling it
   * from the group's largest debt would put two names on the screen that nobody
   * chose and that a reader has every reason to take for the entry's own.
   */
  const [settleFrom, setSettleFrom] = useState<string | null>(
    () => editing?.payerId ?? prefill?.fromParticipantId ?? null,
  );
  const [settleTo, setSettleTo] = useState<string | null>(
    () => editing?.settleTo ?? prefill?.toParticipantId ?? null,
  );
  /**
   * How the money moved, held as the words that will be stored.
   *
   * The column takes a label rather than a code — deliberately, so a
   * settlement still says "TWINT" years after the picker's list has moved on —
   * and holding the same thing here means the two cases that used to need
   * separate handling are one: a method tapped from the list and a name typed
   * by hand are both simply text, and reopening either reads it straight back.
   */
  const [methodLabel, setMethodLabel] = useState(() => {
    if (editing) return editing.paymentMethod.trim();
    // The chip the reader chose on the settle screen, in the words this locale
    // calls it. A code arrives on the URL and a label is what gets stored, so
    // the translation happens here, once, on the way in — leaving exactly the
    // state a tap on this form's own picker would have produced.
    const picked = prefill?.method ?? "";
    return isKnownPayoutMethod(picked) ? tMethods(picked) : "";
  });

  /*
   * The confirmation links back here with the sheet that fixes the fact
   * already open, so a reader who spots a wrong payer is one tap from the
   * roster rather than four. Seeded as initial state rather than opened in an
   * effect: a drawer that appears and then opens a sheet a frame later reads
   * as two screens.
   */
  const [sheet, setSheet] = useState<OpenSheet>(openSheet ?? null);
  const [pending, setPending] = useState(false);
  /*
   * What the alert says, and the refusal's code when it had one.
   *
   * Held together so the Reload offer cannot outlive the sentence it belongs
   * to: any other message replacing it — a description left empty, a delete
   * that failed — takes the offer away with the conflict it answered.
   */
  /*
   * A refusal over the split carries no sentence of its own. It says whatever
   * the split's note says now, so that what the alert reads cannot fall behind
   * the fields under it — and it goes away once there is nothing left to say,
   * rather than standing over a form that has since become right.
   */
  const [failure, setFailure] = useState<
    | {
        readonly message: string;
        readonly code?: string;
        readonly cause?: undefined;
      }
    | {
        readonly cause: "split";
        readonly message?: undefined;
        readonly code?: undefined;
      }
    | null
  >(null);
  const setError = (message: string | null, code?: string) =>
    setFailure(message === null ? null : { message, code });
  /*
   * The version these fields were seeded from, held rather than read off
   * `editing` at save time.
   *
   * A refused edit revalidates, and the re-render that comes back with the
   * refusal hands this form the entry as the other person left it — a newer
   * version in `editing`, under fields that still hold what this reader typed.
   * Sending that one would let a second press of Save overwrite exactly the
   * change the first press was refused for.
   */
  const [loadedVersion] = useState(editing?.version);
  /** The body below, which the type tabs name as the panel they switch. */
  const typePanelId = useId();

  /*
   * A refused save, brought to where the reader is.
   *
   * The alert is the first thing in the body and Save sits below the body, so
   * somebody scrolled down the form would see the button do nothing at all:
   * the sentence saying why appears a screen above them. So a refusal scrolls
   * the alert into view and, where the mistake is one field, puts the caret in
   * it. A fresh count on every refusal, so pressing Save twice on the same
   * mistake brings the sentence back twice — and remounts the alert, which is
   * what makes a screen reader say it again.
   */
  const errorId = useId();
  const [refusal, setRefusal] = useState<{
    field: string | null;
    count: number;
  } | null>(null);
  const refuse = (
    message: string | null,
    field: string | null = null,
    code?: string,
  ) => {
    setError(message, code);
    setRefusal((last) => ({ field, count: (last?.count ?? 0) + 1 }));
  };
  /** The same, for a split that does not add up: see `failure`. */
  const refuseSplit = () => {
    setFailure({ cause: "split" });
    // The caret goes to the row that says what is wrong and opens the sheet
    // that fixes it, not to the alert a screen above it.
    setRefusal((last) => ({
      field: "[data-split-row]",
      count: (last?.count ?? 0) + 1,
    }));
  };
  useEffect(() => {
    if (refusal === null) return;
    const alert = document.getElementById(errorId);
    if (!alert) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    alert.scrollIntoView({
      block: "nearest",
      behavior: still ? "auto" : "smooth",
    });
    if (refusal.field) {
      document
        .querySelector<HTMLElement>(refusal.field)
        ?.focus({ preventScroll: true });
    }
  }, [refusal, errorId]);

  /*
   * The key a repayment, a series, or an entry changing kind is written under.
   *
   * An expense mints a key per press because the queue carries it from there:
   * an answer that never came back is replayed by the outbox under the key the
   * attempt used. Nothing queues these, so the form has to remember instead —
   * one key, held from the first press until a save lands, so that pressing
   * again after a lost answer replays that attempt rather than paying twice.
   */
  const heldKey = useRef<string | null>(null);
  const heldClientKey = () => (heldKey.current ??= randomKey());

  const country = countryForTimezone(timezone);
  const countryMethods = useMemo(() => methodsForCountry(country), [country]);
  /** The chosen method, when the picker has a chip for it. */
  const methodId = matchPaymentMethod(methodLabel, tMethods);
  /**
   * A label the picker cannot name — typed here, or imported, or a provider
   * since dropped from the list. Either way it is the truth about how the
   * money moved, so it is shown as the choice and written back unchanged.
   */
  const customMethod = methodId === null ? methodLabel : "";
  /**
   * The group's habit, as one of the picker's own.
   *
   * Matched back by name for the same reason the choice above is: the column
   * holds a label, and a habit the list no longer has a chip for has no tile
   * to name and no mark to draw. A hint nothing can be done with is worse than
   * no hint, so that one is simply not shown.
   */
  const usualMethod = matchPaymentMethod(usualPaymentMethod ?? "", tMethods);

  /*
   * Which vocabulary the category row is speaking.
   *
   * A settlement has no category at all, so it borrows spending's — nothing
   * reads it, and leaving the picker with no list to draw would be a state
   * with no right answer rather than no state.
   */
  const categoryDirection = directionOf(type) ?? "out";
  const vocabulary = useVocabulary(categoryDirection);

  const suggestion = useCategorySuggestion({
    description,
    notes: "",
    mappings: categoryMappings,
    semanticEnabled: semanticCategorization,
    direction: categoryDirection,
  });
  const detectedCategory =
    !categoryChosen && suggestion?.decision === "auto_assigned"
      ? (suggestion.category ?? "")
      : "";
  const effectiveCategory = categoryChosen ? category : detectedCategory;
  /**
   * The subcategory that goes with whichever category is in force.
   *
   * A chosen category carries the chosen child; a detected one carries the
   * classifier's, which it only offers when a rule named it outright. Either
   * way the child is discarded the moment it does not belong to the parent —
   * the pair is checked here as well as on the server, so a stale value can
   * never be *shown* under a category it does not belong to either.
   */
  const effectiveSubcategory = categoryChosen
    ? subcategory
    : detectedCategory !== ""
      ? (suggestion?.subcategory ?? "")
      : "";
  const shownSubcategory = isValidSubcategoryFor(
    categoryDirection,
    effectiveCategory,
    effectiveSubcategory,
  )
    ? effectiveSubcategory
    : "";

  const isSettle = type === "settle";
  const isIncome = type === "income";
  /**
   * What the entry's row has to become, against the table it is in today.
   *
   * Expense and income are the same row with a sign, so moving between them is
   * an update. A repayment is a different table on purpose, so the same tab tap
   * on an existing entry has to write one and remove the other.
   */
  const converting =
    editing !== undefined &&
    editing.kind !== (isSettle ? "settlement" : "expense");
  /** An entry that already exists cannot become a template for future ones. */
  const canRepeat = !isSettle && editing === undefined;
  /**
   * The pair, once it is one: two different people, both named.
   *
   * Half an answer is a legitimate thing to be in the middle of — an expense
   * being turned into a repayment starts with only the payer — so this is null
   * until it is whole, and the primary button stays disabled meanwhile.
   */
  const selectedPair = useMemo(() => {
    if (settleFrom === null || settleTo === null) return null;
    if (settleFrom === settleTo) return null;
    // Somebody removed with money still outstanding is in no roster, but the
    // debt they left names them, and paying it is what they can still be in.
    const nameOf = (id: string) =>
      members.find((member) => member.id === id)?.displayName ??
      outstanding.find((pair) => pair.fromParticipantId === id)?.fromName ??
      outstanding.find((pair) => pair.toParticipantId === id)?.toName ??
      "";
    return {
      fromParticipantId: settleFrom,
      fromName: nameOf(settleFrom),
      toParticipantId: settleTo,
      toName: nameOf(settleTo),
    };
  }, [settleFrom, settleTo, members, outstanding]);

  /**
   * A pair the reader named, rather than one the balances produced.
   *
   * Per entry and never saved to the group: cleared on save, on cancel, on
   * "Add another" and on switching the type away from Settle. In storage it is
   * an ordinary settlement — see `DebtPair.isCustom`.
   */
  const [customPair, setCustomPair] = useState<DebtPair | null>(null);

  /**
   * What the pair sheet holds while it is open.
   *
   * Kept apart from the entry's own pair so that dismissing the sheet changes
   * nothing: half an answer is a legitimate thing to be in the middle of, and
   * writing it straight through would leave the form pointing at a person
   * with nobody to pay.
   */
  const [draftPair, setDraftPair] = useState<{
    fromId: string | null;
    toId: string | null;
  }>({ fromId: null, toId: null });

  /**
   * Somebody with a name and no account, created from the split sheet.
   *
   * A split should not require everyone to have the app: the flatmate who
   * never signed up is still owed their share, and making somebody invite
   * them first puts a whole flow between a person and the entry they were
   * trying to write.
   *
   * The new person joins the split immediately — adding somebody to a group
   * from *this* screen means adding them to *this* entry, and leaving them out
   * would make the gesture do half of what it looks like.
   *
   * `router.refresh()` is what puts them in `members` for the next render.
   */
  const addGuest = async (name: string): Promise<void> => {
    const payload = new FormData();
    payload.set("displayName", name);
    const result = await addParticipantAction(groupId, payload);
    if (!result.ok) {
      setError(result.error ?? t("errors.saveFailed"));
      return;
    }
    const id = createdParticipantId(result);
    if (id) setIncludedIds((current) => [...current, id]);
    router.refresh();
  };

  /**
   * Somebody picked from the reader's other groups rather than typed: a seat
   * at once, with a request that only they can accept if they have an account,
   * and — for the same reason as `addGuest` — in this entry's split straight away.
   */
  const addKnown = async (person: KnownPerson): Promise<void> => {
    const result = await addKnownPersonAction(groupId, person.handle);
    if (!result.ok || !result.data) {
      setError(result.error ?? t("errors.saveFailed"));
      return;
    }
    const id = result.data.participantId;
    setIncludedIds((current) => [...current, id]);
    router.refresh();
  };

  /** The sheet's two names as a pair, or null while it is half-answered. */
  const pairFrom = (draft: {
    fromId: string | null;
    toId: string | null;
  }): DebtPair | null => {
    const { fromId, toId } = draft;
    if (fromId === null || toId === null || fromId === toId) return null;
    const nameOf = (id: string) =>
      members.find((member) => member.id === id)?.displayName ?? "";
    return {
      fromParticipantId: fromId,
      fromName: nameOf(fromId),
      toParticipantId: toId,
      toName: nameOf(toId),
      amountMinor: "0",
      currency: baseCurrency ?? defaultCurrency,
      amountFormatted: "",
      isCustom: true,
    };
  };

  /**
   * The rows the outstanding card shows: the real debts, then the named pair.
   *
   * It joins the list rather than sitting beside it because it answers the
   * same question, and it stays selectable alongside the real ones.
   */
  const settlePairs = useMemo(
    () => (customPair ? [...outstanding, customPair] : outstanding),
    [outstanding, customPair],
  );

  /** Which row, if any, the current pair happens to be. */
  const outstandingIndex = settlePairs.findIndex(
    (pair) =>
      pair.fromParticipantId === settleFrom &&
      pair.toParticipantId === settleTo,
  );

  /**
   * Whether the pair is named from the whole group rather than from its debts.
   *
   * The outstanding list is the right way *in* to a new repayment, and it can
   * only ever show a debt that still exists. Two cases hold a pair it has no
   * row for: an entry being edited, whose own settlement already cleared the
   * debt it was for, and a drawer opened on a debt that somebody else settled
   * between the link being rendered and being followed. Showing the list to
   * either would leave two names selected with nothing on screen saying so.
   */
  const namesFromGroup =
    balancesUnknown ||
    editing !== undefined ||
    (settleFrom !== null && outstandingIndex < 0);

  const needsRate =
    currencyMode === "converted" &&
    baseCurrency !== null &&
    currency !== baseCurrency;

  const totalMinor = parseAmountToMinor(amountText || "0", currency);

  /*
   * Who the entry covers.
   *
   * There used to be a second answer here: an income mode called "mine only",
   * whose own hint said "nobody else's balance moves" — which is to say it did
   * nothing to the ledger. The need it looked like it served, income that is
   * not everyone's, is already expressible and more precisely: set Credited to
   * to the people who actually share it. So there is one answer, and it is the
   * roster.
   */
  const effectiveIncluded = includedIds;

  const preview = useMemo(
    () =>
      previewSplit({
        totalMinor: totalMinor.ok ? totalMinor.value : null,
        currency,
        method,
        participantIds: effectiveIncluded,
        values,
        locale,
      }),
    [totalMinor, currency, method, effectiveIncluded, values, locale],
  );

  const amountFormatted =
    totalMinor.ok && amountText !== ""
      ? formatMoney(money(totalMinor.value, currency), { locale })
      : formatMoney(money(0n, currency), { locale });

  const payerName =
    members.find((member) => member.id === payerId)?.displayName ?? "";

  /*
   * The faces on the right of the split row, in roster order rather than in
   * the order they happened to be ticked: the stack shows the first four, and
   * which four that is should not depend on the order somebody tapped them.
   */
  const includedMembers = useMemo(
    () => members.filter((member) => effectiveIncluded.includes(member.id)),
    [members, effectiveIncluded],
  );

  // What most people carry, and whether all of them do: see `equalShare`.
  const each = preview.ok ? equalShare(preview.allocations) : null;

  /**
   * The half of a dictated proposal that still says something new.
   *
   * A chip offering what the row already shows is a chip that does nothing,
   * so each half is measured against the form rather than against the
   * sentence: "Anna paid" disappears the moment Anna is the payer, however
   * she got there.
   */
  const heardPayerId =
    namedPeople && namedPeople.payerId !== "" && namedPeople.payerId !== payerId
      ? namedPeople.payerId
      : "";
  const heardIncluded =
    namedPeople &&
    namedPeople.participantIds.length > 0 &&
    !sameMembers(namedPeople.participantIds, effectiveIncluded)
      ? namedPeople.participantIds
      : [];

  /**
   * What the split comes to, said out loud.
   *
   * Separate from `preview`, which only decides whether the split is valid.
   * This is the sentence under the per-person rows, the one that tells
   * somebody *which way* they are out — and, once the sheet is shut, the
   * warning on the row and the alert a refused save raises.
   */
  const splitNote = useMemo(
    () =>
      describeSplit({
        totalMinor: totalMinor.ok ? totalMinor.value : null,
        currency,
        method,
        participantIds: effectiveIncluded,
        values,
        nameOf: (id) =>
          members.find((member) => member.id === id)?.displayName ?? "",
        selfId,
        locale,
        language,
      }),
    [
      totalMinor,
      currency,
      method,
      effectiveIncluded,
      values,
      members,
      selfId,
      locale,
      language,
    ],
  );

  const summary = summariseSplit({
    method,
    participantCount: effectiveIncluded.length,
    eachFormatted: each?.formatted ?? null,
    eachExact: each?.exact ?? true,
    byItem,
    problem: splitNote,
  });

  /*
   * The alert's sentence. A refusal over the split reads the split as it is
   * now, and stops standing once the split can be saved: the alert used to
   * keep saying "the exact amounts must add up" over amounts that did.
   */
  if (failure?.cause === "split" && preview.ok) setFailure(null);
  const error =
    failure?.cause === "split"
      ? splitNote?.tone === "error"
        ? t(`split.notes.${splitNote.key}`, splitNote.params)
        : preview.error
          ? splitText(preview.error)
          : null
      : (failure?.message ?? null);

  /**
   * An empty split stays empty.
   *
   * Deselecting everybody is a legitimate thing to be in the middle of, so it
   * is never quietly repopulated — it just cannot be saved, and both the
   * summary row and the sheet say why.
   */
  /**
   * What the payer amounts do not add up to, or null when they do.
   *
   * The balance engine refuses an expense whose contributions miss its total,
   * so this is not advice — it is the difference between a warning the reader
   * can act on and a save that fails.
   */
  const payerNote = useMemo(() => {
    if (!several) return null;
    const total = totalMinor.ok ? totalMinor.value : 0n;
    const summary = summariseMultiPayer({
      amounts: payerAmounts,
      memberIds: members.map((member) => member.id),
      currency,
      totalMinor: total,
    });
    if (summary.payerIds.length === 0) return t("split.payerNobody");
    if (summary.differenceMinor > 0n) {
      return t("split.payerShort", {
        amount: formatMinorUnits(summary.differenceMinor.toString(), currency),
      });
    }
    if (summary.differenceMinor < 0n) {
      return t("split.payerOver", {
        amount: formatMinorUnits(
          (-summary.differenceMinor).toString(),
          currency,
        ),
      });
    }
    return null;
  }, [several, payerAmounts, members, currency, totalMinor, t]);

  const canSave =
    hasAmount(amountText) &&
    (isSettle ? selectedPair !== null : effectiveIncluded.length > 0) &&
    // Payer amounts that miss the total are refused by the balance engine, so
    // the button is closed while the sheet is still naming the shortfall.
    payerNote === null;

  /*
   * Where the schedule starts. A rule being changed never starts before the
   * day after its last entry, nor before today — the server holds it to the
   * same, so the dates shown are the dates it will keep. See `editWindow`.
   */
  const startDate = rule ? laterOf(date, rule.earliest) : date;

  const upcoming = useMemo(
    () => upcomingOccurrences(recurrence, startDate, timezone),
    [recurrence, startDate, timezone],
  );

  /**
   * The dates the repeats row promises, as the reader writes dates.
   *
   * Day and month only, matching the recurrence sheet's own preview — three
   * full dates on one subline would wrap, and the year is the same for all of
   * them anyway.
   */
  const upcomingLabel = upcoming
    .map((day) => dates.plain(day, "dayMonth"))
    .join(", ");

  /**
   * A repeating rule that ends before its first date, which has nothing to
   * add and is refused before the save. See `RecurrenceSheet`.
   */
  const endsTooSoon =
    recurrence.enabled && recurrence.endDate !== null && upcoming.length === 0;

  /**
   * "Every month on the 1st" — the rule in one line, in the words the repeat
   * sheet and the Recurring list use for it. See `scheduleSentence`.
   */
  const schedule = scheduleSentence(
    {
      frequency: recurrence.frequency,
      interval: recurrence.interval,
      weekday: recurrence.weekday,
      weekOfMonth: sendsWeekOfMonth(recurrence) ? recurrence.weekOfMonth : null,
      dayOfMonth: recurrence.dayOfMonth,
      monthOfYear: null,
      startDate,
    },
    {
      weekday: (day) => weekdayName(language, day),
      week: (week) => tSchedule(`week.${week}`),
      dayMonth: (day) => dates.plain(day, "dayMonth"),
    },
  );
  const repeatLabel = tSchedule(schedule.key, schedule.values);

  const amountLabel = scan
    ? t("labels.amountFromReceipt")
    : isSettle
      ? t("labels.payingBack")
      : isIncome
        ? t("labels.amountReceived")
        : t("labels.amount");

  /** Switching type throws away only what cannot survive the new one. */
  const changeType = (next: EntryType) => {
    const resets = resetsForType(next, type);
    setType(next);
    setNotes(noteAfterTypeSwitch({ from: type, to: next, description, notes }));
    setError(null);
    if (resets.clearCategory) {
      setCategory("");
      setSubcategory("");
      setCategoryChosen(false);
    }
    if (resets.clearScan) {
      setScan(null);
      setBannerVisible(false);
      setByItem(false);
    }
    if (resets.clearRecurrence) {
      setRecurrence((current) => ({ ...current, enabled: false }));
    }
    if (resets.clearAttachments) {
      setAttachments([]);
    }
    if (resets.resetCurrency) {
      setCurrency(baseCurrency ?? defaultCurrency);
      setRate("");
    }
    // A new repayment opens on the largest debt, which is the answer most of
    // the time and costs one tap to change. An entry that already exists opens
    // on its own people: what it says today is the thing being corrected, and
    // an edit that silently re-pointed the payment at the group's biggest debt
    // would be changing the one fact nobody asked it to.
    if (next === "settle" && !editing && selectedPair === null) {
      const pair = outstanding[0];
      if (pair) takePair(pair);
    }
    // A named pair belongs to the settlement being written, not to the
    // drawer. Leaving Settle ends it.
    if (next !== "settle") {
      setCustomPair(null);
      setDraftPair({ fromId: null, toId: null });
    }
  };

  /**
   * A repayment is denominated by the debt, not by the group.
   *
   * `resetsForType` sends a settlement back to the base currency, which is the
   * right default — but a group in `separate` mode has no base, and even one
   * that converts can hold a debt in something else. The pair carries its own
   * currency, and paying back 40 euros of a 40-euro debt should not have to be
   * retyped as francs.
   */
  const takePair = (pair: DebtPair) => {
    setSettleFrom(pair.fromParticipantId);
    setSettleTo(pair.toParticipantId);
    changeCurrency(pair.currency);
    /*
     * Every other path into Settle prefills the exact figure; a named pair is
     * the exception, and deliberately. There is no balance to propose, so the
     * field has to ask rather than suggest — and "0.00" would be a suggestion.
     */
    setAmountText(
      pair.isCustom ? "" : formatMinorUnits(pair.amountMinor, pair.currency),
    );
  };

  const selectPair = (index: number) => {
    const pair = settlePairs[index];
    if (pair) takePair(pair);
  };

  /**
   * What this payment does to the ledger, as one sentence.
   *
   * Computed from the same values as the entry rather than described in
   * advance: a partial payment used to announce that the two of you were
   * settled, and a payment to somebody owed nothing announced the settling of
   * a debt that never existed.
   */
  /**
   * Who the entry says put the money in.
   *
   * One person unless somebody said otherwise, which is the shape 95% of
   * entries have. When several did and the amounts do not add up,
   * `multiPayerContributions` returns null and this falls back to the single
   * payer — but the primary is disabled in that state, so the fallback is
   * only ever what a half-filled panel would have sent had it been reachable.
   */
  const payerContributions = (): {
    participantId: string;
    amount: string;
  }[] => {
    const total = totalMinor.ok ? totalMinor.value.toString() : "0";
    if (!several) return [{ participantId: payerId, amount: total }];
    return (
      multiPayerContributions({
        amounts: payerAmounts,
        memberIds: members.map((member) => member.id),
        currency,
        totalMinor: totalMinor.ok ? totalMinor.value : 0n,
      })?.map((payer) => ({ ...payer })) ?? [
        { participantId: payerId, amount: total },
      ]
    );
  };

  /**
   * What the selected pair owes, or null when there is no figure to offer.
   *
   * Null covers both "nothing is selected" and "the pair is one the reader
   * named", which have no balance by definition.
   */
  /**
   * The recent entry this one might repeat, once the fields have settled.
   *
   * Debounced on the amount and the description together, so the line does
   * not flash while a figure is half-typed. Never while editing: an entry
   * being corrected necessarily matches itself.
   */
  /**
   * Keeping the half-written entry, so closing the drawer does not destroy it.
   *
   * Written as the fields settle rather than hooked to the dismissal, which
   * is the same outcome and survives more: a crash, a reload, a phone that
   * killed the tab. There is no "you have unsaved changes" dialog either —
   * the draft *is* the answer to that question, and asking as well is asking
   * twice, at exactly the moment somebody is trying to leave.
   *
   * Never while editing. An entry that already exists is not a draft of
   * itself, and offering it back later would offer to re-apply changes
   * somebody chose to abandon.
   */
  // Nor while changing a rule, which already exists for the same reason.
  const draftable = !editing && !rule && type !== "settle";
  const attachmentIds = useMemo(
    () => attachments.map((file) => file.id),
    [attachments],
  );
  const draftSnapshot = useMemo(
    (): EntryDraftFields => ({
      type,
      amountText,
      currency,
      description,
      notes,
      category,
      subcategory,
      categoryChosen,
      date,
      payerId,
      includedIds,
      splitMethod: method,
      splitValues: values,
      recurrence,
      attachmentIds,
    }),
    [
      type,
      amountText,
      currency,
      description,
      notes,
      category,
      subcategory,
      categoryChosen,
      date,
      payerId,
      includedIds,
      method,
      values,
      recurrence,
      attachmentIds,
    ],
  );
  const settledDraft = useDebounced(draftSnapshot, DRAFT_DEBOUNCE_MS);
  /**
   * Whether this form's entry has been saved, here or in the group.
   *
   * The form outlives the save by the length of the drawer's way out, and the
   * second above can end inside it. What it would write then is a finished
   * entry, offered back as an unfinished one.
   */
  const saved = useRef(false);

  useEffect(() => {
    if (!draftable || saved.current) return;
    if (
      !worthDrafting({
        amountText: settledDraft.amountText,
        description: settledDraft.description,
        attachmentIds: settledDraft.attachmentIds,
      })
    ) {
      // Emptying the form is a way of abandoning the draft, so it goes too.
      void discardDraft(groupId);
      return;
    }
    void saveDraft({
      groupId,
      owner,
      savedAt: Date.now(),
      fields: settledDraft,
      summary: {
        amount: settledDraft.amountText,
        description: settledDraft.description,
      },
    });
  }, [draftable, groupId, owner, settledDraft]);

  /*
   * What the draft cannot keep: everything typed into a form that is not
   * draftable, measured against what it opened on. A form opened on an entry
   * and left as it was has nothing to lose, and closes however it is closed.
   */
  const work = JSON.stringify([draftSnapshot, rate, settleTo, methodLabel]);
  const [openedOn] = useState(work);
  const unkept = !draftable && work !== openedOn;
  useEffect(() => {
    onUnkeptChange?.(unkept);
  }, [unkept, onUnkeptChange]);

  const settledAmount = useDebounced(amountText, DUPLICATE_DEBOUNCE_MS);
  const settledDescription = useDebounced(description, DUPLICATE_DEBOUNCE_MS);
  const duplicate = useMemo(() => {
    if (type !== "expense" || editing || rule) return null;
    const parsed = parseAmountToMinor(settledAmount || "0", currency);
    if (!parsed.ok) return null;
    return findDuplicate({
      amountMinor: parsed.value,
      currency,
      description: settledDescription,
      category: effectiveCategory,
      recent: recentEntries,
    });
  }, [
    type,
    editing,
    rule,
    settledAmount,
    settledDescription,
    currency,
    effectiveCategory,
    recentEntries,
  ]);

  /*
   * The same question about what is not saved yet: somebody else in the group
   * may be typing this very entry, or have saved it since this form opened.
   */
  const settledMinor = parseAmountToMinor(settledAmount || "0", currency);
  const liveMatch = useLiveMatch(
    editing || rule
      ? null
      : {
          type,
          amountMinor: settledMinor.ok ? settledMinor.value : null,
          currency,
          description: settledDescription,
          category: effectiveCategory,
          fromId: settleFrom,
          toId: settleTo,
        },
  );

  /*
   * And the other way round: what the others are told of this form.
   *
   * An entry being edited is only named. What is being changed about it stays
   * here until it is saved. A rule is no entry, and a repayment opens with a
   * debt filled in for whoever came to look, so it is one once it is touched.
   */
  const typed = totalMinor.ok && totalMinor.value > 0n;
  const endShare = useShareEntry(
    rule || (isSettle && work === openedOn)
      ? null
      : editing
        ? {
            state: "editing",
            entity: editing.kind === "settlement" ? "settlement" : "expense",
            entityId: editing.id,
          }
        : {
            state: "adding",
            details:
              typed || description.trim() !== "" || isSettle
                ? {
                    type,
                    description: isSettle
                      ? ""
                      : description.trim().slice(0, SHARED_DESCRIPTION),
                    amount: typed ? totalMinor.value.toString() : null,
                    currency,
                    category: isSettle ? "" : effectiveCategory,
                    payerIds: isSettle
                      ? settleFrom
                        ? [settleFrom]
                        : []
                      : payerContributions().map(
                          (payer) => payer.participantId,
                        ),
                    toId: isSettle ? settleTo : null,
                    splitMethod: method,
                    includedIds: isSettle ? [] : [...effectiveIncluded],
                  }
                : null,
          },
    `${work} ${JSON.stringify(payerAmounts)}`,
  );

  /**
   * The debt behind the Full chip, with the money it is held in.
   *
   * The currency travels with the figure because the two can come apart: the
   * pill above is free, so a debt quoted in francs can be sitting over a field
   * set to euros, and offering "Full 128.40" there would restore a franc
   * figure as euros. Pressing it therefore puts both back.
   */
  const settleBalance = useMemo(() => {
    const row =
      outstandingIndex >= 0 ? settlePairs[outstandingIndex] : undefined;
    if (!row || row.isCustom) return null;
    const minor = BigInt(row.amountMinor);
    if (minor <= 0n) return null;
    return { minor, currency: row.currency };
  }, [settlePairs, outstandingIndex]);

  const outcome = useMemo(() => {
    const row =
      outstandingIndex >= 0 ? settlePairs[outstandingIndex] : undefined;
    const paid = totalMinor.ok ? totalMinor.value : 0n;
    /*
     * The payment in the debt's own money, which is the only unit the two can
     * be compared in.
     *
     * The rate the form already collects is the entry's own — into the base
     * currency — so it converts exactly when the debt is held in base, which
     * in a converting group is every debt there is. A group that keeps its
     * currencies apart has no base and no rate, and its debts genuinely do
     * not reach each other; that is a null, and the sentence says so.
     */
    const againstDebt =
      row === undefined
        ? null
        : currency === row.currency
          ? paid
          : needsRate && row.currency === baseCurrency
            ? convertOrNull(paid, currency, row.currency, rate)
            : null;
    return settleOutcome({
      pair:
        selectedPair && row
          ? {
              fromName: selectedPair.fromName,
              toName: selectedPair.toName,
              owedMinor: row.isCustom ? 0n : BigInt(row.amountMinor),
              isCustom: row.isCustom === true,
              currency: row.currency,
            }
          : null,
      amountMinor: paid,
      currency,
      amountAgainstDebtMinor: againstDebt,
      awaitingRate:
        row !== undefined &&
        currency !== row.currency &&
        needsRate &&
        row.currency === baseCurrency,
    });
  }, [
    selectedPair,
    settlePairs,
    outstandingIndex,
    totalMinor,
    currency,
    baseCurrency,
    needsRate,
    rate,
  ]);

  /**
   * Switching split method seeds sensible values instead of empty fields.
   *
   * Choosing the method already chosen is not a switch: what was typed stays,
   * since pressing the active tab again reset 2 / 1 / 1 shares to 1 / 1 / 1.
   */
  const changeMethod = (next: SplitMethod) => {
    if (next === method) return;
    setMethod(next);
    setByItem(false);
    if (next === "exact" && totalMinor.ok) {
      setValues(
        suggestExactValues(totalMinor.value, currency, effectiveIncluded),
      );
    } else if (next === "percentage") {
      setValues(suggestPercentages(effectiveIncluded));
    } else if (next === "shares") {
      setValues(Object.fromEntries(effectiveIncluded.map((id) => [id, "1"])));
    }
  };

  /**
   * Fills the form from a scan.
   *
   * The scanner already produces an exact split, so from here a scanned entry
   * is indistinguishable from a typed one and the server recomputes the same
   * allocations either way. Paid-by is untouched: a receipt says what was
   * bought, never who put the card in the machine.
   */
  const applyScan = (result: ScannedExpense) => {
    if (result.description !== "") setDescription(result.description);
    setAmountText(result.amount);
    changeCurrency(result.currency);
    setDate(result.date);
    setMethod("exact");
    setIncludedIds([...result.participantIds]);
    setValues(result.splitValues);
    setByItem(true);
    setScan(result);
    setBannerVisible(true);
  };

  const onSubmit = async () => {
    setError(null);
    if (!totalMinor.ok) {
      refuse(splitText(totalMinor.error), "input[data-entry-amount]");
      return;
    }
    if (!isSettle && description.trim() === "") {
      refuse(t("errors.descriptionRequired"), "#entry-description");
      return;
    }
    if (isSettle && !selectedPair) {
      refuse(t("errors.choosePair"));
      return;
    }
    if (!isSettle && !preview.ok) {
      refuseSplit();
      return;
    }
    // The repeat sheet's Done will not close on such a rule, but its scrim
    // will, and so does moving the date past the end afterwards.
    if (!isSettle && endsTooSoon) {
      refuse(t("repeat.endsBeforeFirst"));
      return;
    }

    setPending(true);
    try {
      /*
       * One key per press of the button, minted before anything is sent and
       * used by whichever path the entry ends up taking. See
       * `createExpenseAction` for why the online path carries it too. A
       * repayment keeps its key from press to press; see `heldKey`.
       */
      const clientKey =
        queueAs === null
          ? undefined
          : queueAs === "repayment"
            ? heldClientKey()
            : randomKey();

      // The browser says there is no network, so do not spend a request
      // finding out. Nothing is lost by being wrong here: the queue drains on
      // the next reconnect, which for a false alarm is seconds away. So does a
      // form filled from an edit still queued: only the queue knows what that
      // one was, and so how this one follows it.
      if (clientKey && (!navigator.onLine || fromDevice?.replaces)) {
        await queueChange(clientKey);
        return;
      }

      let outcome: Outcome;
      try {
        outcome = isSettle
          ? await submitSettlement()
          : rule
            ? await submitRuleChange(rule.id)
            : recurrence.enabled
              ? await submitRecurring()
              : await submitEntry(clientKey);
      } catch (cause) {
        /*
         * The request did not come back. That covers a connection that dropped
         * mid-flight as well as one that never opened, and — the case worth
         * naming — a write the server committed whose answer was lost. All
         * three go in the queue under the key the attempt already used, so the
         * third writes nothing when it replays.
         *
         * A recurring rule, a change to a repayment and a change of kind have
         * no offline path, so the form stays open and says that no answer
         * came. Pressing Save again is safe: a new row carries its key, an
         * edit its version, and a rule changed twice to the same thing is
         * changed once.
         */
        if (clientKey) {
          await queueChange(clientKey);
          return;
        }
        // A redirect is Next's to carry out, not a failure to report.
        unstable_rethrow(cause);
        refuse(t("errors.noAnswer"));
        return;
      }
      const { result, movedTo, series, updated, recordedSettlementId } =
        outcome;

      if (!result.ok) {
        refuse(result.error ?? t("errors.saveFailed"), null, result.code);
        return;
      }

      // Spent. Whatever is saved from this form next is a new entry.
      heldKey.current = null;

      // The entry exists now, so the draft of it does not. A rule that was
      // changed was never the draft, and whatever the group has half-written
      // stays where it is.
      saved.current = true;
      if (!rule) void discardDraft(groupId);

      // Something that moves the money has landed. The toast below says so and
      // the list behind it shows it; this is only for the hand that is already
      // leaving the screen, and on iOS it does nothing at all — see haptics.ts.
      haptic("confirm");

      /*
       * Remember the split, or forget the one the group had.
       *
       * After the entry is saved rather than before, and not awaited into the
       * error path: a default that failed to save is a convenience that did
       * not happen, and telling somebody their expense might not have been
       * recorded because of it would be false.
       */
      if (!isSettle) {
        const remember =
          alwaysSplit &&
          worthSaving({
            method,
            includedIds: effectiveIncluded,
            memberCount: members.length,
          });
        if (remember) {
          void setGroupSplitDefaultAction(groupId, {
            method,
            includedIds: [...effectiveIncluded],
            values,
          });
        } else if (defaultSplit && !alwaysSplit) {
          void setGroupSplitDefaultAction(groupId, null);
        }
      }

      // The confirmation follows the reader back to the group rather than
      // holding the drawer open in front of it: what they wanted to see is the
      // entry landing in the list, and the toast says the same thing without
      // standing between them and it. A recurring entry's title says whether
      // there is one to see yet, and if not, the day there will be.
      // A rule that was changed says it left the entries already added alone.
      const confirmation = rule
        ? seriesUpdated(updated)
        : recurrence.enabled
          ? seriesSaved(series)
          : t(`saved.${confirmationKey(type, editing !== undefined)}`);
      const facts = describeSaved(createdExpenseId(result) ?? editing?.id);
      // The list this closes onto marks the row, once it has it.
      const savedId =
        createdExpenseId(result) ?? recordedSettlementId ?? editing?.id;
      if (savedId) markSaved(savedId);
      // Those who were watching it being typed see it land. A conversion is a
      // different entry by now, and a rule may have added none.
      if (savedId && !converting && !rule) {
        endShare({
          entity: isSettle ? "settlement" : "expense",
          entityId: savedId,
        });
      }
      /*
       * A new repayment can be taken back from its confirmation.
       *
       * It is the entry most likely to be recorded in a hurry and the costliest
       * to get wrong: the outstanding rows read alike, one arrives already
       * chosen, and marking the wrong person as paid clears a real debt without
       * a word. Finding the row again in Transactions to delete it is the long
       * way round for a slip that is noticed the moment the toast names who
       * paid whom back.
       */
      if (recordedSettlementId) {
        toastUndoable(
          confirmation,
          {
            label: tCommon("undo"),
            onUndo: () => onUndoRecorded(recordedSettlementId),
          },
          { description: facts },
        );
      } else {
        toast.success(confirmation, { description: facts });
      }
      // A conversion removed the row this drawer was opened on, so it leaves
      // the way a deletion does rather than back onto a detail screen that no
      // longer has anything to show — and it says where the entry went, which
      // is a screen that does.
      const leave = converting
        ? onRemoved && (() => onRemoved(movedTo))
        : onSaved;
      if (leave) leave();
      else router.refresh();
    } finally {
      setPending(false);
    }
  };

  /**
   * What this save would be in the device's queue, or null when it cannot
   * wait there.
   *
   * A new expense or income, a repayment, and a change to an expense or income
   * whose version is known — the version being what lets the server refuse the
   * change if somebody else got there first. A change to a repayment, a change
   * of kind and a recurring rule need the server: the last is not an entry at
   * all, it is an instruction to a server-side job.
   */
  const queueAs: "expense" | "edit" | "repayment" | null =
    rule || recurrence.enabled
      ? null
      : editing === undefined
        ? isSettle
          ? "repayment"
          : "expense"
        : editing.kind === "expense" && !isSettle && loadedVersion !== undefined
          ? "edit"
          : null;

  /**
   * Keeps the change on this device and says so.
   *
   * The confirmation is deliberately not the ordinary one. "Expense added" is
   * a claim about the group, and this is not that yet — it is a claim about
   * this phone. Somebody who reads the usual toast and closes the app is owed
   * an accurate one.
   */
  const queueChange = async (clientKey: string) => {
    // The server does not look a rate up: without one the change would only
    // be refused later, when nobody remembers what the till said.
    if (needsRate && rate.trim() === "") {
      refuse(t("errors.rateNeededOffline"));
      return;
    }

    const kept = { clientKey, groupId, groupName, owner };
    // So the pending list can say who, with no server to ask.
    const people = Object.fromEntries([
      ...members.map((member) => [member.id, member.displayName]),
      ...(selectedPair
        ? [
            [selectedPair.fromParticipantId, selectedPair.fromName],
            [selectedPair.toParticipantId, selectedPair.toName],
          ]
        : []),
    ]);
    try {
      if (queueAs === "repayment") {
        await enqueueRepayment({
          ...kept,
          people,
          payload: settlementPayload(),
        });
      } else if (queueAs === "edit") {
        await enqueueEdit({
          ...kept,
          people,
          payload: expensePayload(),
          expenseId: editing!.id,
          baseVersion: loadedVersion!,
          replaces: fromDevice?.replaces,
        });
      } else {
        await enqueueEntry({ ...kept, payload: expensePayload() });
      }
    } catch {
      // A private window or a full disk. The form is then the only copy.
      refuse(t("errors.notKept"));
      return;
    }

    heldKey.current = null;
    // Queued counts as saved for the draft's purposes: the entry is on the
    // device either way, and keeping both would offer it back as unfinished.
    // A change to an old entry leaves a half-written new one alone.
    saved.current = true;
    if (queueAs !== "edit") void discardDraft(groupId);
    toast.success(t("saved.queued"), { description: t("saved.queuedNote") });
    // The network may have come back while the form was open.
    if (fromDevice?.replaces && navigator.onLine) requestFlush();
    if (onSaved) onSaved();
    else router.refresh();
  };

  // Read the way the preview read them, so what the sheet called fine is
  // exactly what is sent.
  const splitEntries = () =>
    splitEntriesFor({
      method,
      participantIds: effectiveIncluded,
      values,
      currency,
    });

  const submitEntry = async (clientKey?: string): Promise<Outcome> => {
    const input = expensePayload();
    if (!editing) {
      return { result: await createExpenseAction(groupId, input, clientKey) };
    }
    if (!converting) {
      return {
        result: await updateExpenseAction(
          groupId,
          editing.id,
          input,
          loadedVersion,
          clientKey,
        ),
      };
    }
    const result = await convertSettlementToExpenseAction(
      groupId,
      editing.id,
      input,
      heldClientKey(),
      loadedVersion,
    );
    return {
      result,
      movedTo: result.data
        ? `/groups/${groupId}/expenses/${result.data.expenseId}`
        : undefined,
    };
  };

  const expensePayload = () => ({
    direction: directionOf(type) ?? "out",
    description: description.trim(),
    notes,
    category: effectiveCategory,
    subcategory: shownSubcategory,
    amount: totalMinor.ok ? totalMinor.value.toString() : "0",
    currency,
    exchangeRate: needsRate ? rate.trim() : "",
    expenseDate: date,
    payers: payerContributions(),
    splitMethod: method,
    splitEntries: splitEntries(),
    // The scan's own photograph, if it was kept, plus anything attached by
    // hand. Both arrived through the same endpoint and are linked the same
    // way; only the scanner knows the difference.
    attachmentIds: [
      ...(scan?.attachmentId ? [scan.attachmentId] : []),
      ...attachments.map((file) => file.id),
    ],
  });

  const submitRecurring = async (): Promise<Outcome> => {
    const result = await createRecurringAction(
      groupId,
      recurringPayload(),
      heldClientKey(),
    );
    return { result, series: result.data };
  };

  /** Changes a rule for the entries still to come. See `EditingRule`. */
  const submitRuleChange = async (id: string): Promise<Outcome> => {
    const result = await updateRecurringAction(groupId, id, recurringPayload());
    return { result, updated: result.data };
  };

  const recurringPayload = () => ({
    direction: directionOf(type) ?? "out",
    description: description.trim(),
    // A rule's own notes ride through an edit untouched: this screen has
    // nowhere to show them, and a new one starts with none.
    notes: rule ? notes : "",
    category: effectiveCategory,
    subcategory: shownSubcategory,
    amount: totalMinor.ok ? totalMinor.value.toString() : "0",
    currency,
    exchangeRate: needsRate ? rate.trim() : "",
    payers: payerContributions(),
    splitMethod: method,
    splitEntries: splitEntries(),
    frequency: recurrence.frequency,
    interval: recurrence.interval,
    /*
     * Which fields a rule carries depends on what kind of rule it is, and
     * the server refuses the combinations that would need a guess — "the
     * 3rd" beside "the second Tuesday", a weekday on a daily rule. Sending
     * only what this frequency means is what keeps them apart.
     */
    weekday: sendsWeekday(recurrence) ? recurrence.weekday : undefined,
    weekOfMonth: sendsWeekOfMonth(recurrence)
      ? String(recurrence.weekOfMonth)
      : undefined,
    dayOfMonth: sendsDayOfMonth(recurrence) ? recurrence.dayOfMonth : undefined,
    startDate,
    endDate: recurrence.endDate ?? "",
    count: recurrence.count ?? undefined,
  });

  /** The confirmation's title for a recurring entry. See `savedSeriesMessage`. */
  const seriesSaved = (series: SavedSeries | undefined): string => {
    const message = savedSeriesMessage(series, description.trim(), (day) =>
      dates.plain(day),
    );
    return tSeries(message.key, message.values);
  };

  /** The same for a changed one, which says it left the past alone. */
  const seriesUpdated = (updated: UpdatedSeries | undefined): string => {
    const message = updatedSeriesMessage(updated, description.trim(), (day) =>
      dates.plain(day),
    );
    return tUpdated(message.key, message.values);
  };

  const settlementPayload = () => ({
    fromParticipantId: selectedPair!.fromParticipantId,
    toParticipantId: selectedPair!.toParticipantId,
    amount: totalMinor.ok ? totalMinor.value.toString() : "0",
    currency,
    exchangeRate: needsRate ? rate.trim() : "",
    settledOn: date,
    paymentMethod: methodLabel,
    notes,
  });

  const submitSettlement = async (): Promise<Outcome> => {
    const input = settlementPayload();
    if (!editing) {
      const result = await createSettlementAction(
        groupId,
        input,
        heldClientKey(),
      );
      return { result, recordedSettlementId: result.data?.settlementId };
    }
    if (!converting) {
      return {
        result: await updateSettlementAction(
          groupId,
          editing.id,
          input,
          loadedVersion,
        ),
      };
    }
    const result = await convertExpenseToSettlementAction(
      groupId,
      editing.id,
      input,
      heldClientKey(),
      loadedVersion,
    );
    return {
      result,
      movedTo: result.data
        ? `/groups/${groupId}/settlements/${result.data.settlementId}`
        : undefined,
    };
  };

  /**
   * Puts a deleted entry back. It takes what was being edited as an argument
   * rather than reading `editing`, because by the time the Undo is pressed
   * this form has been closed and reopened on something else as often as not.
   */
  const onRestore = async (removed: EditingEntry) => {
    const result =
      removed.kind === "settlement"
        ? await restoreSettlementAction(groupId, removed.id)
        : await restoreExpenseAction(groupId, removed.id);
    if (!result.ok) {
      toast.error(result.error ?? t("errors.restoreFailed"));
      return;
    }
    markSaved(removed.id);
    router.refresh();
    toast.success(t("saved.restored"));
  };

  /**
   * Takes back a repayment this form has just recorded: the Undo on its
   * confirmation.
   *
   * It is the repayment's ordinary deletion, through the same action Delete
   * uses on its detail screen, so the group is revalidated exactly as a delete
   * revalidates it, and the group's Activity says what happened — recorded,
   * then deleted — with a Restore on the second line like any other. By the
   * time this runs the drawer has gone, so it takes the id rather than reading
   * anything off the form.
   *
   * The Undo is only ever offered for a repayment the server has already
   * written and answered for. One still waiting in the outbox is dropped from
   * the pending list instead.
   *
   * A failure is said out loud, a lost connection included. The toast that
   * offered the Undo has gone, and somebody who pressed it believes the
   * repayment went with it — left to fail in silence, the slip would stand
   * with the reader sure it had been put right.
   */
  const onUndoRecorded = async (settlementId: string) => {
    let result: { ok: boolean; error?: string };
    // The drawer has closed onto the list, which is likely showing the row.
    const stay = leaveRow(settlementId);
    try {
      result = await deleteSettlementAction(groupId, settlementId);
    } catch {
      result = { ok: false };
    }
    if (!result.ok) {
      stay();
      toast.error(result.error ?? t("errors.undoRecordFailed"));
      return;
    }
    router.refresh();
    toast.success(t("saved.paymentUndone"), {
      description: t("saved.paymentUndoneNote"),
    });
  };

  /**
   * Removing the entry outright.
   *
   * The detail screens carry a delete of their own, but this drawer can also
   * be reached without passing through one — from a notification, or from a
   * link — and offering "change it" without "remove it" would leave an entry
   * behind with no way out.
   *
   * The drawer closes on its way out, so the Undo cannot live in it. It goes
   * in the toast, which outlives the screen that raised it.
   */
  const onDelete = async () => {
    if (!editing) return;
    setPending(true);
    try {
      const result =
        editing.kind === "settlement"
          ? await deleteSettlementAction(groupId, editing.id)
          : await deleteExpenseAction(groupId, editing.id);
      if (!result.ok) {
        setError(result.error ?? t("errors.saveFailed"));
        return;
      }
      const removed = editing;
      // Close before the toast is raised. Everything outside an open modal is
      // out of reach, and the toaster is outside it — an Undo offered
      // underneath one cannot be pressed.
      setConfirmDelete(false);
      toastUndoable(t("saved.deleted"), {
        label: tCommon("undo"),
        onUndo: () => onRestore(removed),
      });
      if (onRemoved) onRemoved();
      else router.refresh();
    } finally {
      setPending(false);
    }
  };

  /**
   * The entry in one plain line, for the sentence that asks about deleting it.
   *
   * Deliberately not the confirmation's line: this one has to name the entry
   * being destroyed, and "84.60 · Seb paid · split 3 ways" identifies a
   * payment rather than the thing the reader called it.
   */
  const describeEntry = (): string => {
    const parts = [description.trim() || t("labels.description")];
    if (isSettle && selectedPair) {
      // Who paid whom back, from the reader's side, as the toast and the list
      // say it — not an arrow that named the reader in the third person.
      parts[0] = t(
        `saved.${SETTLED_SENTENCE[repaymentSide(selectedPair, selfId)]}` as const,
        { from: selectedPair.fromName, to: selectedPair.toName },
      );
    }
    parts.push(amountFormatted);
    if (recurrence.enabled) parts.push(repeatLabel);
    return parts.join(" · ");
  };

  /**
   * The confirmation line: the two facts most likely to be wrong.
   *
   * It used to repeat the description, which the reader had just typed. Who
   * paid and how it was split are the two people actually reopen entries to
   * check, and both are cheapest to fix now — so both are named, and each is
   * a link back into the entry with the sheet that fixes it already open.
   */
  const describeSaved = (entryId: string | undefined): ReactNode => {
    const summary = savedSummary({
      type,
      amount: amountFormatted,
      payerName,
      participantCount: effectiveIncluded.length,
      selfId,
      settlement:
        isSettle && selectedPair
          ? { ...selectedPair, method: methodLabel }
          : null,
    });

    if (summary.kind === "settled" && summary.settlement) {
      const parts = [
        summary.amount,
        t(`saved.${SETTLED_SENTENCE[summary.settlement.side]}` as const, {
          from: summary.settlement.fromName,
          to: summary.settlement.toName,
        }),
      ];
      if (summary.settlement.method !== "") {
        parts.push(summary.settlement.method);
      }
      return parts.join(" · ");
    }

    /*
     * A link only when there is somewhere to go. A queued entry has no id
     * yet. A recurring one may well have added an entry as it was saved, but
     * fixing the payer or the split there would fix that one date and leave
     * the series saying otherwise — the facts are still worth stating, they
     * just cannot be tapped.
     */
    const href =
      entryId && !recurrence.enabled
        ? `/groups/${groupId}/expenses/${entryId}/edit`
        : null;

    /*
     * Both facts open the same sheet, because that is where both are fixed:
     * "Paid by" and "Split between" are two sections of one roster. Two links
     * to one destination is not a redundancy — each takes the reader to their
     * own fact — but pretending they were different sheets would be.
     */
    const fact = (label: string, key: string) =>
      href ? (
        <Link
          key={key}
          href={withFragment(href, { [SHEET_PARAM]: "split" })}
          className="text-primary-ink underline-offset-2 hover:underline"
        >
          {label}
        </Link>
      ) : (
        <span key={key}>{label}</span>
      );

    return (
      <>
        {summary.amount}
        {" · "}
        {fact(
          summary.payer?.received
            ? t("saved.receivedBy", { name: summary.payer.name })
            : t("saved.paidBy", { name: summary.payer?.name ?? "" }),
          "payer",
        )}
        {" · "}
        {fact(
          summary.split?.credited
            ? t("saved.creditedWays", { count: summary.split.count })
            : t("saved.splitWays", { count: summary.split?.count ?? 0 }),
          "split",
        )}
      </>
    );
  };

  const categoryGlyph = vocabulary.glyph(effectiveCategory);

  /** Today, unless a schedule has moved the first one somewhere else. */
  const dateLabel = upcoming[0]
    ? dates.plain(upcoming[0])
    : isToday(date, timezone)
      ? t("date.today")
      : dates.plain(date);

  /*
   * A desk lays the same parts out side by side. The form is a dialog there
   * (see `ENTRY_SHEET_CLASS`) with the width to put the type tabs in the title
   * row, the amount beside the description and the date, the split in place
   * under them, and the category and currency pickers in popovers on the
   * rows that open them. Below `lg`, and until the width is known, it is the
   * drawer exactly as it was.
   *
   * Read in script rather than left to CSS, because two of those moves change
   * the reading order — the date comes above the split, and the split leaves
   * its sheet for the form — and CSS can only do that by drawing a control
   * twice and hiding one. `useDeskWidth` says the rest.
   */
  const desk = useDeskWidth() === true;
  // The split is on the form itself there, so a link that asked for its
  // sheet — the saved toast's "Paid by" — has asked for nothing to open.
  if (desk && sheet === "split") setSheet(null);

  /*
   * ⌘↵ — Ctrl ↵ off a Mac — saves from any field, on a desk, where the hands
   * are on a keyboard and the button is a trip to the mouse.
   *
   * The form's own key, held by the form, rather than one of the window's
   * shortcuts: it means something only while the form is open, and it goes
   * when the form does. A field that answered the key itself has done what it
   * was pressed for; a picker open over the form is what the keys are for
   * while it is open. And it is the button, pressed: nothing the button would
   * refuse to do.
   *
   * Only for a key pressed in the form itself. React carries an event up
   * through a portal to the component that rendered it, so "Delete this
   * entry?" — drawn over the form, from inside it — sent its ⌘↵ here, and the
   * question about deleting the entry was answered by saving the edit
   * instead. A dialog or a popover over the form is not in its DOM, and is
   * what the keys are for while it is open.
   */
  const saveFromKeyboard = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    if (event.defaultPrevented || sheet !== null || confirmDelete) return;
    if (
      !(event.target instanceof Node) ||
      !event.currentTarget.contains(event.target)
    ) {
      return;
    }
    event.preventDefault();
    if (canSave && !pending) void onSubmit();
  };

  /** The split laid out in place, brought into view: the desk's split row. */
  const showInlineSplit = () =>
    document.querySelector<HTMLElement>("[data-split-row]")?.focus();

  const title = rule
    ? t(`editRecurringTitles.${type === "income" ? "income" : "expense"}`)
    : editing
      ? t(`editTitles.${type}`)
      : t(`titles.${type}`);

  const typeTabs = (
    <EntryTypeTabs
      value={type}
      onChange={changeType}
      types={entryTypes}
      panelId={typePanelId}
      compact={desk}
    />
  );

  const splitSheetProps = {
    members,
    selfId,
    title: isIncome ? t("split.titleIncome") : t("split.title"),
    totalFormatted: amountFormatted,
    currency,
    payerId,
    onPayerChange: setPayerId,
    includedIds: effectiveIncluded,
    onIncludedChange: (ids: readonly string[]) => {
      setIncludedIds(ids);
      setByItem(false);
    },
    method,
    onMethodChange: changeMethod,
    values,
    onValueChange: (id: string, value: string) =>
      setValues((current) => ({ ...current, [id]: value })),
    onGiveRemaining: totalMinor.ok
      ? (id: string) =>
          setValues((current) =>
            giveRemaining({
              values: current,
              participantId: id,
              participantIds: effectiveIncluded,
              currency,
              totalMinor: totalMinor.value,
            }),
          )
      : undefined,
    preview,
    note: splitNote,
    received: isIncome,
    alwaysSplit: worthSaving({
      method,
      includedIds: effectiveIncluded,
      memberCount: members.length,
    })
      ? alwaysSplit
      : null,
    onAlwaysSplitChange: setAlwaysSplit,
    onAddGuest: canAddGuests ? addGuest : undefined,
    addKnown: canAddGuests ? { groupId, onAdd: addKnown } : undefined,
    // An income has a receiver and a repayment has a pair; neither
    // has anything to divide the paying between.
    several,
    onSeveralChange: isIncome
      ? undefined
      : (next: boolean) => {
          setSeveral(next);
          // Turning it on seeds the one payer the form already
          // has, so the panel opens on a state that balances
          // rather than on a shortfall nobody caused.
          if (next && Object.keys(payerAmounts).length === 0) {
            setPayerAmounts({ [payerId]: amountText });
          }
        },
    payerAmounts,
    onPayerAmountChange: (id: string, value: string) =>
      setPayerAmounts((current) => ({
        ...current,
        [id]: sanitiseAmount(value, currency, current[id]),
      })),
    payerNote,
    onJustOnePaid: () => {
      setSeveral(false);
      setPayerAmounts({});
    },
    onSplitPaymentEqually: () =>
      setPayerAmounts(
        splitPaymentEqually({
          payerIds: effectiveIncluded,
          currency,
          totalMinor: totalMinor.ok ? totalMinor.value : 0n,
          format: (minor, code) => formatMinorUnits(minor.toString(), code),
        }),
      ),
    onGiveRest: (id: string) =>
      setPayerAmounts((current) =>
        giveRestTo({
          amounts: current,
          participantId: id,
          memberIds: members.map((member) => member.id),
          currency,
          totalMinor: totalMinor.ok ? totalMinor.value : 0n,
          format: (minor, code) => formatMinorUnits(minor.toString(), code),
        }),
      ),
    onDone: () => setSheet(null),
  };

  const categoryPicker = (
    <CategorySheet
      value={effectiveCategory}
      subcategory={shownSubcategory}
      detectedValue={detectedCategory}
      description={description}
      suggestion={suggestion}
      frequent={frequentCategories}
      direction={categoryDirection}
      // Every tap in the sheet writes a valid entry, including the one
      // that only opens a pane — which is what lets the second level
      // be optional rather than a step to escape from. The sheet says
      // when it is finished; this only records what it chose.
      onSelect={(next, leaf) => {
        setCategoryChosen(true);
        setCategory(next);
        setSubcategory(leaf ?? "");
      }}
      onDone={() => setSheet(null)}
      // Reverting has to clear the override rather than re-pick the
      // detected value: a category that merely *equals* the guess is
      // still a manual choice, and would stop following the
      // description the moment it was edited again.
      onRevert={() => {
        setCategoryChosen(false);
        setCategory("");
        setSubcategory("");
        setSheet(null);
      }}
    />
  );

  /*
   * The currencies this group already deals in, for the top of the picker: its
   * own money first, then the ones its debts are held in (most rows first),
   * then whatever this entry is in now. The form has no usage counts, so
   * "most used" is the nearest thing it knows.
   */
  const groupCurrencies = useMemo(() => {
    const held = new Map<string, number>();
    for (const row of outstanding) {
      held.set(row.currency, (held.get(row.currency) ?? 0) + 1);
    }
    const byRows = [...held.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([code]) => code);
    return [
      ...new Set([
        baseCurrency ?? defaultCurrency,
        ...byRows,
        defaultCurrency,
        currency,
      ]),
    ];
  }, [outstanding, baseCurrency, defaultCurrency, currency]);

  const currencyPicker = (
    <CurrencyPicker
      value={currency}
      suggested={groupCurrencies}
      title={t("currency.title")}
      // What is already typed has to survive the new currency's rules:
      // 84.60 picked up again as yen is ¥84, not an amount the server
      // will refuse.
      onSelect={(code) => {
        changeCurrency(code);
        setAmountText((current) => amountIn(current, code));
        setSheet(null);
      }}
      onBack={() => setSheet(null)}
    />
  );

  const errorAlert = error && (
    <Alert key={refusal?.count} id={errorId} variant="destructive">
      <AlertDescription>{error}</AlertDescription>
      {/* Refused because somebody else saved first: the way on sits
          beside the reason, over fields still holding what was typed.
          See `onReload`. */}
      {failure?.code === "editConflict" && onReload && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-1.5 justify-self-start"
          onClick={onReload}
        >
          {t("reload")}
        </Button>
      )}
    </Alert>
  );

  const settlePicker =
    isSettle &&
    (namesFromGroup ? (
      <PairPicker
        members={members}
        fromId={settleFrom}
        toId={settleTo}
        onChange={(next) => {
          setSettleFrom(next.fromId);
          setSettleTo(next.toId);
        }}
      />
    ) : (
      <OutstandingList
        pairs={settlePairs}
        selectedIndex={outstandingIndex >= 0 ? outstandingIndex : null}
        onSelect={selectPair}
        onPickSomeoneElse={() => setSheet("pair")}
        hasCustomPair={customPair !== null}
        selfId={selfId}
      />
    ));

  const scanBanner = scan && bannerVisible && (
    <ScanBanner
      merchant={scan.description}
      itemCount={Object.keys(scan.splitValues).length}
      onDismiss={() => setBannerVisible(false)}
    />
  );

  const amountCard = (
    <AmountCard
      label={amountLabel}
      amountText={amountText}
      currency={currency}
      baseCurrency={baseCurrency}
      needsRate={needsRate}
      rate={rate}
      onRateChange={setRate}
      date={date}
      positive={isIncome}
      onAmountChange={(next, pasted) =>
        setAmountText((current) =>
          (pasted ? readPastedAmount : sanitiseAmount)(next, currency, current),
        )
      }
      onOpenCurrency={() => setSheet("currency")}
      // On a desk the list opens from the chip itself, in a popover, rather
      // than in a sheet over the dialog. Searched as soon as it opens: a
      // keyboard is already under the reader's hands.
      currencyChip={
        desk
          ? (chip) => (
              <Popover
                open={sheet === "currency"}
                onOpenChange={(open) => setSheet(open ? "currency" : null)}
                modal
              >
                <PopoverTrigger render={chip} />
                <PopoverContent
                  align="end"
                  openOn={(list) => list.querySelector("input")}
                  className="flex h-[min(32rem,var(--available-height))] w-[22rem] flex-col gap-0 p-0"
                >
                  <SheetTitleAsHeading>{currencyPicker}</SheetTitleAsHeading>
                </PopoverContent>
              </Popover>
            )
          : undefined
      }
      locale={locale}
    />
  );

  /*
   * "Did I already log this?" — answered where it is asked, instead of
   * by scrolling the list later.
   *
   * Quiet on purpose: muted text, no coloured background, no icon
   * bigger than the words. Duplicates are legal — two coffee runs
   * happen — so this never blocks and never pre-empts saving. It is a
   * reassurance with one tap out of it.
   */
  const duplicateNote = liveMatch ? (
    <MatchNote groupId={groupId} match={liveMatch} />
  ) : duplicate ? (
    <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 px-1 text-xs text-muted-foreground">
      <RotateCcw aria-hidden="true" className="size-3.5 shrink-0" />
      <span>
        {t("duplicate.note", {
          // Rounds to nothing for an entry made minutes ago, which the
          // message reads as "just now" rather than rounding it up to an
          // hour that has not passed.
          hours: Math.round(duplicate.hoursAgo),
          description: duplicate.description,
          amount: duplicate.amountFormatted,
          name: duplicate.payerName,
        })}
      </span>
      <Link
        href={`/groups/${groupId}/expenses/${duplicate.id}`}
        className="text-primary-ink underline-offset-2 hover:underline"
      >
        {t("duplicate.view")}
      </Link>
    </p>
  ) : null;

  /*
   * The two things somebody does with a debt: clear it, or pay some of
   * it. `Full` names the figure rather than saying "full", so you can
   * see what you are restoring after typing over it, and it restores the
   * currency with it — the figure means nothing without the money it is
   * in. Hidden for a named pair and for a debt of nothing, both of which
   * have no full amount to offer.
   */
  const fullOrPart = isSettle && settleBalance !== null && (
    <div className="flex gap-2">
      <button
        type="button"
        onClick={() => {
          changeCurrency(settleBalance.currency);
          setAmountText(
            formatMinorUnits(
              settleBalance.minor.toString(),
              settleBalance.currency,
            ),
          );
        }}
        className="tap-target h-10 rounded-full border border-border bg-wash-1 px-3 text-sm text-muted-foreground"
      >
        {t("settle.full", {
          amount: formatMinorUnits(
            settleBalance.minor.toString(),
            settleBalance.currency,
          ),
        })}
      </button>
      <button
        type="button"
        onClick={() => {
          setAmountText("");
          document
            .querySelector<HTMLInputElement>("input[data-entry-amount]")
            ?.focus();
        }}
        className="tap-target h-10 rounded-full border border-border bg-wash-1 px-3 text-sm text-muted-foreground"
      >
        {t("settle.partOfIt")}
      </button>
    </div>
  );

  /* The row reads as a breadcrumb — `Home › Household supplies` —
     and shows the category alone when there is no subcategory. It
     never shows a placeholder for the missing half: "no
     subcategory" would make an ordinary entry look unfinished.

     What the classifier filled in is marked by a bare sparkle
     rather than a pill with the word in it. A breadcrumb and a pill
     is too much for one 52px row, and the sparkle already means
     "detected" everywhere else in this screen. It is the only
     carrier of that fact now, so it is labelled. */
  const categoryRow = (
    <RowButton
      icon={categoryGlyph}
      iconFilled={effectiveCategory !== ""}
      label={t("category.title")}
      value={
        vocabulary.owns(effectiveCategory) ? (
          <>
            {vocabulary.label(effectiveCategory)}
            {shownSubcategory !== "" && (
              <>
                <span aria-hidden="true">{"  ›  "}</span>
                {vocabulary.leafLabel(effectiveCategory, shownSubcategory)}
              </>
            )}
          </>
        ) : (
          t("category.add")
        )
      }
      muted={effectiveCategory === ""}
      tag={
        !categoryChosen && detectedCategory !== "" ? (
          <Sparkles
            aria-label={t("category.detected")}
            className="size-3.5 shrink-0 text-payer-ink"
          />
        ) : null
      }
      onClick={() => setSheet("category")}
    />
  );

  const descriptionCard = !isSettle && (
    <RowCard>
      <Row>
        <AlignLeft
          aria-hidden="true"
          className="size-[18px] shrink-0 text-muted-foreground"
        />
        {/* Borderless on purpose: the card is already the field's
            edge, and an input that draws its own box inside one is
            two boxes saying the same thing. */}
        <input
          id="entry-description"
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          placeholder={t("labels.description")}
          aria-label={t("labels.description")}
          maxLength={200}
          autoComplete="off"
          className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
        />
      </Row>

      {/* On a desk the categories open beside the row, in a popover
          the size of the phone's sheet, instead of over the dialog. */}
      {desk ? (
        <Popover
          open={sheet === "category"}
          onOpenChange={(open) => setSheet(open ? "category" : null)}
          modal
        >
          <PopoverTrigger render={categoryRow} />
          <PopoverContent
            align="start"
            className="flex max-h-[min(32rem,var(--available-height))] w-[24rem] flex-col p-4"
          >
            <SheetTitleAsHeading>{categoryPicker}</SheetTitleAsHeading>
          </PopoverContent>
        </Popover>
      ) : (
        categoryRow
      )}
    </RowCard>
  );

  /* A repayment already says who paid whom and how much; what it was
     for is the one thing those three facts leave out. Optional because
     most repayments are for everything at once, and a field nobody has
     to fill in is the difference between recording that and being
     stopped to invent a title for it.

     Its own card rather than a row on the one above: there is no
     category on a repayment, so that card is a single row here and
     would read as an orphan attached to the amount. */
  const settleNoteCard = isSettle && (
    <RowCard>
      <Row>
        <AlignLeft
          aria-hidden="true"
          className="size-[18px] shrink-0 text-muted-foreground"
        />
        <input
          id="entry-note"
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
          placeholder={t("labels.descriptionOptional")}
          aria-label={t("labels.descriptionOptional")}
          // The same line the description above is, so the same limit.
          // The column holds far more for the sake of imported notes,
          // and one longer than this still opens here intact — the
          // attribute governs typing, not the value it is given.
          maxLength={200}
          autoComplete="off"
          className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
        />
      </Row>
    </RowCard>
  );

  /* The split row is always visible on an income now: it is where
     "credited to" is answered, and it used to be hidden by the mode
     that claimed to answer it instead.

     It sits above the date because the body runs from what has to be
     filled in to what rarely is, and these two are at opposite ends of
     that: the date defaults to today and is right nearly every time,
     while who paid and who is in are the most-corrected facts in the
     entry. Under the date they were also the two rows the keyboard
     covered. */
  const splitRow = !isSettle && (
    <SplitSummaryRow
      payerName={payerName}
      payerIsYou={payerId === selfId}
      included={includedMembers}
      memberCount={members.length}
      summary={summary}
      received={isIncome}
      onOpen={() => setSheet("split")}
    />
  );

  /*
   * The split sheet's own contents, on the form, on a desk: who paid, who
   * is in, how it divides and what each person's part comes to, with no
   * row to open first. The date has gone up beside the amount, so this is
   * where the body continues from what has to be filled in to what rarely
   * is.
   *
   * It is where a save refused over the split puts focus, as the row is on
   * a phone — the sentence saying what is wrong is inside it.
   */
  const inlineSplit = !isSettle && (
    <div data-split-row="" tabIndex={-1} className="outline-none">
      <SplitSheet {...splitSheetProps} inline />
    </div>
  );

  /*
   * What the sentence said about people, under the row it would change.
   * Beside the field rather than inside it: the parser proposes and
   * these are the two taps that dispose, which is the whole reason a
   * name is allowed to be read at all.
   */
  const heardChips = !isSettle && namedPeople && (
    <HeardPeopleChips
      members={members}
      selfId={selfId}
      payerId={heardPayerId}
      participantIds={heardIncluded}
      onPayer={() => {
        setPayerId(heardPayerId);
        setNamedPeople((current) =>
          current === null ? null : { ...current, payerId: "" },
        );
      }}
      onSplit={() => {
        setIncludedIds([...heardIncluded]);
        // Per-item amounts were written against a different roster, so
        // they are no longer an answer to this split.
        setByItem(false);
        setNamedPeople((current) =>
          current === null ? null : { ...current, participantIds: [] },
        );
      }}
      onDismiss={() => setNamedPeople(null)}
    />
  );

  const dateCard = (
    <RowCard>
      <Row className="relative">
        <CalendarDays
          aria-hidden="true"
          className="size-[18px] shrink-0 text-muted-foreground"
        />
        <span className="min-w-0 flex-1 truncate text-sm font-semibold">
          {dateLabel}
        </span>
        {/* The native picker, made invisible over its own label: one
            control, the platform's own calendar, and no second date
            implementation. */}
        <input
          type="date"
          // The field's name, not its value: "Aujourd'hui" is what the
          // date happens to be today, and is useless as a label
          // tomorrow.
          aria-label={t("date.label")}
          value={date}
          // A rule being changed starts again no earlier than this; the
          // row shows the first date from wherever it is set.
          min={rule?.earliest}
          onChange={(event) => setDate(event.target.value)}
          // Without this the row is inert on a desktop: the picker the
          // reader is aiming at only opens for an indicator they cannot
          // see. See `openDatePicker`.
          onClick={openDatePicker}
          // `text-base` on an invisible field costs nothing to look at and
          // is the difference between the date picker opening and the date
          // picker opening on a sheet Safari has zoomed into: the sheet
          // sets `text-sm`, and a control that states no size inherits it.
          className="absolute inset-0 size-full text-base opacity-0"
        />
      </Row>

      {/* A settlement happened once, on a day. Nothing about it can
          recur, so the card is the date row and nothing else — and neither
          can an entry that has already happened become the template for
          future ones. */}
      {canRepeat && (
        <label
          htmlFor={repeatsId}
          className="flex min-h-[52px] w-full items-center gap-3 px-4 py-2"
        >
          <Repeat
            aria-hidden="true"
            className="size-[18px] shrink-0 text-muted-foreground"
          />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold">
              {t("repeat.label")}
            </span>
            <span
              className={cn(
                "block truncate text-xs",
                // The date card is in the narrow column there: two lines
                // say it, one line cuts it off.
                desk && "xl:whitespace-normal",
                endsTooSoon ? "text-destructive-ink" : "text-muted-foreground",
              )}
            >
              {endsTooSoon
                ? t("repeat.endsBeforeFirst")
                : recurrence.enabled && upcomingLabel !== ""
                  ? t("repeat.next", { dates: upcomingLabel })
                  : t("repeat.schedule")}
            </span>
          </span>
          <Switch
            id={repeatsId}
            // The row is the tap target, but its subline would
            // otherwise be read out as part of the switch's name.
            aria-label={t("repeat.label")}
            checked={recurrence.enabled}
            // A rule stays a rule: turning it into a one-off is not what
            // changing it means, and Delete is in its own menu.
            disabled={rule !== undefined}
            onCheckedChange={(next) =>
              setRecurrence((current) => ({
                ...current,
                enabled: next,
              }))
            }
          />
        </label>
      )}

      {canRepeat && recurrence.enabled && (
        <RowButton
          label={t("repeat.title")}
          value={repeatLabel}
          // Aligned with the text of the rows above rather than with
          // their icons: a second repeat glyph would only say the same
          // thing twice.
          className="pl-[46px]"
          onClick={() => setSheet("recur")}
        />
      )}
    </RowCard>
  );

  const receiptItems = scan && !isSettle && (
    <ReceiptItems
      items={receiptRows(scan, members, currency, locale)}
      // On a desk the split is already on the form, under the items.
      onSplitByItem={desk ? showInlineSplit : () => setSheet("split")}
    />
  );

  const methodRow = isSettle && (
    <PaymentMethodRow
      methods={countryMethods}
      value={methodId}
      usualMethod={usualMethod}
      customLabel={customMethod}
      country={country}
      onSelect={(id) => setMethodLabel(tMethods(id))}
      onOpenAll={() => setSheet("method")}
    />
  );

  const { files: keptFiles, comments: keptComments } = editing?.keeps ?? {
    files: 0,
    comments: 0,
  };
  const staysBehindNote = converting &&
    isSettle &&
    keptFiles + keptComments > 0 && (
      <p className="rounded-xl bg-muted px-4 py-3 text-sm text-pretty">
        {t(
          keptComments === 0
            ? "stays.files"
            : keptFiles === 0
              ? "stays.comments"
              : "stays.both",
          { files: keptFiles, comments: keptComments },
        )}
      </p>
    );

  /*
   * What the payment does to the ledger. On a desk it gets the board's own
   * box, with the currency the two end up square in named — the dialog has
   * room for it, and a group balancing in two currencies is where "will be
   * settled" most needs saying which — and a line under it on what recording
   * is and is not.
   */
  const outcomeLine =
    isSettle &&
    (balancesUnknown ? (
      // No sentence about what is owed: the device does not know.
      <div className="flex flex-col gap-1 text-xs text-pretty text-muted-foreground">
        <p>{t("settle.balancesUnknown")}</p>
        {outcome.kind === "noPair" && <p>{t("settle.outcomeNoPair")}</p>}
      </div>
    ) : desk ? (
      <div className="flex flex-col gap-0.5 rounded-xl bg-muted px-4 py-3">
        <p className="text-sm">
          <SettleOutcomeLine
            outcome={outcome}
            currency={currency}
            locale={locale}
            settledIn={
              outstandingIndex >= 0
                ? settlePairs[outstandingIndex]?.currency
                : undefined
            }
          />
        </p>
        <p className="text-xs text-muted-foreground">
          {t("settle.onlyRecords")}
        </p>
      </div>
    ) : (
      <p className="text-xs text-muted-foreground">
        <SettleOutcomeLine
          outcome={outcome}
          currency={currency}
          locale={locale}
        />
      </p>
    ));

  const attach = !isSettle && (
    <AttachFile
      groupId={groupId}
      files={attachments}
      onAttached={(file) => setAttachments((current) => [...current, file])}
      onRemove={(id) =>
        setAttachments((current) => current.filter((file) => file.id !== id))
      }
      // A recurring template has no attachment of its own to carry,
      // so say so where the files are rather than after the entry has
      // been saved without them.
      unavailable={recurrence.enabled ? t("attach.notRepeating") : null}
    />
  );

  const deleteControl = editing && !fromDevice && (
    <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
      <AlertDialogTrigger
        disabled={pending}
        render={
          <button
            type="button"
            className="flex min-h-[52px] w-full items-center justify-center gap-2 rounded-xl bg-card text-sm font-semibold text-destructive-ink shadow-hairline transition-colors active:bg-destructive/10 disabled:opacity-50"
          />
        }
      >
        <Trash2 aria-hidden="true" className="size-[18px] shrink-0" />
        {t("delete.trigger")}
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("delete.title")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("delete.body", { entry: describeEntry() })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>
            {t("delete.keep")}
          </AlertDialogCancel>
          <AlertDialogAction
            onClick={(event) => {
              event.preventDefault();
              void onDelete();
            }}
            disabled={pending}
          >
            {t("delete.confirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  /** The sheets that stay sheets on a desk, where the rest are on the form. */
  const sheetShown =
    sheet !== null &&
    !(
      desk &&
      (sheet === "split" || sheet === "category" || sheet === "currency")
    );

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={desk ? saveFromKeyboard : undefined}
      // A sheet over the form owns the keyboard: nothing typed while it is
      // open can reach a field behind it.
      inert={sheetShown || undefined}
    >
      {/*
       * The header holds *how* the entry is being filled in; the body holds the
       * entry. So the title, the kind of entry and the two ways in that skip
       * the form stay here, above the scroll, and the amount is the first thing
       * that moves.
       *
       * The three of them used to be the first cards of the body, which is the
       * one place they could not do their job: opening the drawer puts the
       * caret in the amount, the keyboard takes half the screen, and everything
       * above the amount scrolls out of sight in the same instant. The shortcut
       * that would have saved the typing vanished exactly as the typing began,
       * and the tabs went with it — so switching to Income meant scrolling up
       * through the form you were trying to stop filling in.
       *
       * On a desk the tabs join the title's row, which has the width for them.
       * From `xl` so do scan and voice: a row of their own was the difference
       * between a three-way split fitting the dialog and scrolling in it. At
       * `lg` the dialog is 720px, where all of them on one line cut the title
       * down to its first letters, so there they keep the row.
       * The title's row turns into `contents` there, so the same elements
       * are laid out in one line without being moved or remounted.
       */}
      <header
        className={cn(
          "flex shrink-0 flex-col gap-3 border-b border-border px-4 pt-1.5 pb-3",
          desk && "flex-row flex-wrap items-center px-5 pt-3.5 xl:flex-nowrap",
        )}
      >
        <div className={cn("flex items-center gap-3", desk && "contents")}>
          <SheetTitle
            className={cn(
              "flex-1 truncate text-xl font-semibold tracking-[-0.02em]",
              desk && "min-w-0 flex-initial text-lg",
            )}
          >
            {title}
          </SheetTitle>
          {desk && <div className="mr-auto">{typeTabs}</div>}
          {/* The group's name is not repeated here: the group is on screen
              behind this, which is the whole reason it is a drawer. */}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className={cn(
                "tap-target flex size-8 shrink-0 items-center justify-center rounded-full bg-wash-2 text-muted-foreground transition-colors duration-150 hover:bg-wash-4 hover:text-foreground",
                // Last on the line, after scan and voice.
                desk && "xl:order-last",
              )}
            >
              <X aria-hidden="true" className="size-4" />
              <span className="sr-only">{t("close")}</span>
            </button>
          )}
        </div>

        {!desk && typeTabs}

        {/*
         * Scan and voice, side by side because they are the same kind of thing
         * — a way in that skips the form — and both only propose.
         *
         * `empty:hidden` because either can decline to render: no reader
         * configured, no recogniser in this browser, no network behind
         * Chrome's. The row is then genuinely childless, and a gap under the
         * tabs for two buttons that are not there is a header that looks
         * broken.
         */}
        {type === "expense" && !editing && !rule && (
          <div
            className={cn(
              "flex gap-2 empty:hidden",
              desk && "w-full xl:w-auto xl:shrink-0",
            )}
          >
            {/* Nothing to scan into a form a scan has already filled: the
                entry point would be pressed again on top of the values it
                produced. Saying it another way still proposes, so voice
                stays. */}
            {!scan && receiptScanning && (
              <ScanReceiptEntry
                enabled={receiptScanning}
                localEnabled={receiptOcrLocal}
                provider={receiptOcrProvider}
                groupId={groupId}
                participants={members.map((member) => ({
                  id: member.id,
                  displayName: member.displayName,
                }))}
                defaultCurrency={currency}
                timezone={timezone}
                onApply={applyScan}
                trigger={ScanRow}
              />
            )}
            <VoiceButton
              onHeard={(transcript) => {
                /*
                 * The people first, because what they were said in is words
                 * the description must not keep: "Anna paid the 120 taxi,
                 * split with me and Jonas" is a taxi, and the rest of it is a
                 * chip. A clause whose names did not resolve claims nothing,
                 * so those words fall through to the description as they
                 * always did.
                 */
                const people = heardPeople(transcript, members, selfId);
                const heard = heardEntry(transcript, currency, people.spans);
                /*
                 * Anything not heard stays at its default, and nothing is
                 * overwritten with nothing: a sentence with no amount in it
                 * leaves the amount alone rather than clearing what is there.
                 */
                if (heard.amountText !== "") {
                  setAmountText(amountIn(heard.amountText, heard.currency));
                }
                if (heard.currency !== "") changeCurrency(heard.currency);
                /*
                 * When nothing parsed, the raw words go in the description and
                 * the amount is left empty — the reader is one field from done
                 * rather than back where they started. That is the same branch:
                 * `heardEntry` puts everything it could not read here.
                 */
                if (heard.description !== "") setDescription(heard.description);
                /*
                 * And the people are offered rather than written. A sentence
                 * that named nobody clears the last one's offer with them:
                 * the chips answer for the sentence on screen, never for the
                 * one before it.
                 */
                setNamedPeople(
                  people.payerId === "" && people.participantIds.length === 0
                    ? null
                    : {
                        payerId: people.payerId,
                        participantIds: people.participantIds,
                      },
                );
              }}
            />
          </div>
        )}
      </header>

      {/* Rows overflow rather than compress: a scroll container whose
          children may shrink turns a long member list into a row of
          squashed avatars instead of a scroll.

          It is also the panel the type tabs above switch between: the form
          is one body whichever of the three it is, so it is one panel, named
          by whichever tab is chosen.

          No safe-area padding at its foot: the footer below is the bottom
          edge now, and it carries that room itself. */}
      <div
        id={typePanelId}
        data-slot="sheet-body"
        {...(entryTypes.length > 1 && {
          role: "tabpanel",
          "aria-labelledby": entryTypeTabId(typePanelId, type),
        })}
        className={cn(
          "flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4 [&>*]:shrink-0",
          desk && "gap-5 p-5",
        )}
      >
        {errorAlert}
        {editing && (
          <EditingNote
            entity={editing.kind === "settlement" ? "settlement" : "expense"}
            entityId={editing.id}
          />
        )}
        {staysBehindNote}
        {settlePicker}
        {scanBanner}

        {/*
         * From `xl` two columns, as the desktop board draws them: the amount,
         * the date, the files and Delete on the left, what it was and how it splits
         * on the right. At `lg` the dialog is 720px and everything stacks.
         *
         * Placed by grid rather than nested in a column each, so the markup
         * keeps the order the form is filled in — amount, description, date,
         * split — for Tab and a screen reader. The split spans down into a
         * last row that takes up the slack, so its height never pushes the
         * date away from the amount.
         *
         * The wrapper is there at every width, and is `contents` on a phone,
         * so that crossing `lg` never remounts the attachments, half-way
         * through an upload or not.
         *
         * A repayment has one line to say what it was, far shorter than the
         * amount and its two chips beside it, and nothing to put under them.
         * So there the amount spans the rows and everything else stacks in
         * the right-hand column.
         */}
        <div
          className={
            desk
              ? "flex flex-col gap-4 xl:grid xl:grid-cols-[18.75rem_minmax(0,1fr)] xl:grid-rows-[auto_auto_auto_1fr] xl:items-start xl:gap-x-5"
              : // Its children are still the body's rows to a phone's layout,
                // and must not shrink: the body's own rule stops at this box.
                "contents [&>*]:shrink-0"
          }
        >
          {desk ? (
            <>
              <div
                className={cn(
                  "flex min-w-0 flex-col gap-3 xl:col-start-1 xl:row-start-1",
                  isSettle && "xl:row-end-5",
                )}
              >
                {amountCard}
                {fullOrPart}
              </div>
              <div className="flex min-w-0 flex-col gap-3 xl:col-start-2 xl:row-start-1">
                {descriptionCard}
                {settleNoteCard}
              </div>
              <div
                className={cn(
                  "min-w-0 xl:row-start-2",
                  isSettle ? "xl:col-start-2" : "xl:col-start-1",
                )}
              >
                {dateCard}
              </div>
              <div
                className={cn(
                  "flex min-w-0 flex-col gap-4 empty:hidden xl:col-start-2",
                  isSettle ? "xl:row-start-3" : "xl:row-span-3 xl:row-start-2",
                )}
              >
                {methodRow}
                {duplicateNote}
                {heardChips}
                {inlineSplit}
                {receiptItems}
                {outcomeLine}
              </div>
            </>
          ) : (
            <>
              {amountCard}
              {duplicateNote}
              {fullOrPart}
              {descriptionCard}
              {settleNoteCard}
              {splitRow}
              {heardChips}
              {dateCard}
              {receiptItems}
              {methodRow}
              {outcomeLine}
            </>
          )}

          <div
            className={
              desk
                ? "min-w-0 empty:hidden xl:col-start-1 xl:row-start-3"
                : "contents [&>*]:shrink-0"
            }
          >
            {attach}
          </div>
          <div
            className={
              desk
                ? cn(
                    "min-w-0 empty:hidden xl:row-start-4",
                    isSettle ? "xl:col-start-2" : "xl:col-start-1",
                  )
                : "contents [&>*]:shrink-0"
            }
          >
            {deleteControl}
          </div>
        </div>
      </div>

      {/*
       * Pinned under the body rather than left at the end of it.
       *
       * At the end of the form it was the one thing a phone could not show.
       * On a 375×812 screen with nothing typed it already sat half below the
       * bottom edge, and the drawer opens with the caret in the amount, so the
       * keyboard covered the rest of it before the first digit. The rows below
       * the fold are the optional ones by construction — the body runs from
       * what has to be filled in to what rarely is — so the three-tap path
       * this screen is built around ended in a scroll to find the button.
       *
       * It sits beside the body, not over it, which is what answers the
       * reason it was not pinned before: a bar laid over the form covers the
       * row it is sitting on, and on a short phone with the keyboard up that
       * row is the one being typed into. This one covers nothing: it shortens
       * the body instead, so a row can be scrolled out of sight but never sits
       * underneath the button. With the keyboard up the sheet rides on it
       * (`SheetContent`), carrying the footer along, and the room kept for the
       * home indicator is handed back, the keyboard being over the indicator.
       *
       * Delete stays where it was, last in the body (at the foot of the left
       * column on a wide desk): it is not the way
       * forward, and pinning it next to the button that is would put the
       * destructive press a slip away from the one pressed every time.
       *
       * Cancel is still the scrim, the X and a downward swipe, none of which
       * cost any room. On a desk, where nothing is swiped and the room is
       * there, it is a button too, beside the key that saves.
       */}
      <div
        data-slot="sheet-actions"
        className={cn(
          "shrink-0 border-t border-border bg-background px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] in-data-[keyboard]:pb-3",
          desk && "flex items-center justify-end gap-2 px-5 pb-3",
        )}
      >
        {desk && <SaveKeyHint />}
        {desk && onClose && (
          <Button type="button" variant="ghost" size="lg" onClick={onClose}>
            {tCommon("cancel")}
          </Button>
        )}
        <Button
          type="button"
          size="lg"
          className={desk ? "h-10 min-w-36 px-5" : "h-13 w-full"}
          disabled={!canSave || pending}
          onClick={onSubmit}
          aria-keyshortcuts={desk ? "Meta+Enter Control+Enter" : undefined}
        >
          <BusyLabel busy={pending} busyLabel={tCommon("saving")}>
            {t(
              `actions.${primaryActionKey(type, recurrence.enabled, editing !== undefined, rule !== undefined)}`,
            )}
          </BusyLabel>
        </Button>
      </div>

      <Sheet open={sheetShown} onOpenChange={(open) => !open && setSheet(null)}>
        <SheetContent
          side="bottom"
          showCloseButton={false}
          // On a desk the few that stay sheets — who pays whom, every
          // method, the schedule — are small dialogs over the entry dialog.
          desk="md"
          // Every one of these sheets opens on what it has to show — the
          // category chips, the currency list, who is in the split — and none
          // of them wants a keyboard over it before anybody has asked to type.
          openOn={
            // The currency list is searched: focus goes to its field, or to
            // the sheet on a touch screen. Never left on the field behind.
            sheet === "currency" ? openOnCurrencySearch : openOnContent
          }
          className={cn(
            "gap-0 rounded-t-3xl",
            // The currency list is the one sheet here that is a whole screen
            // rather than a card: it fills the height it is given, scrolls its
            // own list inside a fixed header and search field, and lays out its
            // own padding. The others are as tall as they need to be, up to a
            // limit. Past it, the ones with a button to press — split, pair,
            // repeat — scroll a body and keep the button pinned under it, and
            // the tap-to-pick ones scroll their list.
            //
            // The foot clears the home indicator, except on the keyboard,
            // which is over the indicator and leaves nothing to clear.
            sheet === "currency"
              ? "h-[min(800px,calc(100dvh-48px-env(safe-area-inset-top)))] max-h-[calc(100%-48px-env(safe-area-inset-top))] overflow-hidden p-0"
              : cn(
                  "max-h-[86vh] overflow-y-auto px-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] data-[keyboard]:pb-5",
                  // The split sheet has a height of its own. Sized by its
                  // content it grew upward by a row or two with every tap on
                  // a payer or a share ("Always split like this", "still to
                  // assign"), and the next tap landed on the chip that had
                  // moved into the finger's place. Fixed, the chips stay put
                  // and the body scrolls inside.
                  sheet === "split" &&
                    "h-[min(86dvh,44rem)] max-h-[86dvh] overflow-y-hidden",
                ),
          )}
        >
          {/* The room above the contents on a desk, where the grabber that
              carries it on a phone has gone. A first child rather than a
              padding on the sheet, which the grabber tests in `ui/sheet` keep
              to the primitive. */}
          <span
            aria-hidden="true"
            className="hidden shrink-0 lg:block lg:h-4"
          />

          {sheet === "split" && <SplitSheet {...splitSheetProps} />}

          {sheet === "category" && categoryPicker}

          {sheet === "currency" && currencyPicker}

          {sheet === "method" && (
            <PaymentMethodSheet
              value={methodId}
              customLabel={customMethod}
              country={country}
              suggested={countryMethods}
              onSelect={(id) => {
                setMethodLabel(tMethods(id));
                setSheet(null);
              }}
              onSelectCustom={(name) => {
                setMethodLabel(name.trim());
                setSheet(null);
              }}
            />
          )}

          {sheet === "pair" && (
            <PairSheet
              members={members}
              fromId={draftPair.fromId}
              toId={draftPair.toId}
              onChange={setDraftPair}
              onConfirm={() => {
                const pair = pairFrom(draftPair);
                if (!pair) return;
                setCustomPair(pair);
                takePair(pair);
                setSheet(null);
              }}
            />
          )}

          {sheet === "recur" && (
            <RecurrenceSheet
              state={recurrence}
              onChange={setRecurrence}
              startDate={startDate}
              timezone={timezone}
              onDone={() => setSheet(null)}
              // The sheet's only way out downwards: it turns repeats off and
              // closes, which is why there is no switch in its header. A rule
              // being changed has none, for the reason its switch is fixed.
              onStop={
                rule
                  ? undefined
                  : () => {
                      setRecurrence((current) => ({
                        ...current,
                        enabled: false,
                      }));
                      setSheet(null);
                    }
              }
            />
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}

/**
 * "⌘ ↵ to save", at the start of the dialog's footer on a desk.
 *
 * A hint, not a control: the button beside it is what saves, and says so to a
 * screen reader with `aria-keyshortcuts`. Hidden from one here so the footer
 * is not read out as a sentence about keys before the button it describes.
 */
function SaveKeyHint() {
  const t = useTranslations("addEntry");
  const modifier = useModifierKey();
  return (
    <span
      aria-hidden="true"
      className="mr-auto inline-flex items-center gap-1.5 text-xs text-muted-foreground"
    >
      {t.rich("saveKeys", {
        keys: () => (
          <span className="inline-flex gap-1">
            <Kbd>{modifier}</Kbd>
            <Kbd>↵</Kbd>
          </span>
        ),
      })}
    </span>
  );
}

/**
 * One amount in another currency, or nothing at all.
 *
 * Half-typed rates ("1.", "0") throw rather than return a wrong number, and a
 * rate that is not there yet is not an error — so the caller gets a null and
 * says what it does not know instead of a figure it made up.
 */
function convertOrNull(
  minor: bigint,
  from: string,
  to: string,
  rate: string,
): bigint | null {
  if (rate.trim() === "") return null;
  try {
    return convertMoney(money(minor, from), to, rate.trim()).amount;
  } catch {
    return null;
  }
}

/**
 * The settlement's resulting ledger, in words.
 *
 * The decision is `settleOutcome`'s; this only looks the sentence up and
 * formats the figure in it. Splitting them is what lets the nine branches be
 * tested without a renderer, and it keeps the one thing that has to stay true
 * — which sentence — out of JSX.
 *
 * The figure is formatted in the currency the outcome names rather than the
 * one in the amount field: what is left of a debt is in the debt's money, and
 * printing it under the field's code turned francs into euros on screen.
 *
 * And it carries that code, because this is a *stated* amount rather than
 * something to type over. The prefill formatter it used to borrow prints a
 * bare `4500`, which in a sentence that also names a second currency is a
 * figure with nothing saying which one it is.
 */
function SettleOutcomeLine({
  outcome,
  currency,
  locale,
  settledIn,
}: {
  outcome: SettleOutcome;
  /** The payment's own currency, for the sentence that names it. */
  currency: string;
  locale: string;
  /**
   * The debt's currency, for a desk's "will be settled in EUR". Absent on a
   * phone, whose line stays the shorter sentence it was.
   */
  settledIn?: string;
}) {
  const t = useTranslations("addEntry.settle");

  if (outcome.kind === "noPair") return t("outcomeNoPair");
  if (outcome.kind === "zeroAmount") return t("outcomeZero");
  if (outcome.kind === "awaitingRate") return t("outcomeAwaitingRate");
  if (outcome.kind === "exact") {
    const names = {
      from: outcome.pairNames?.fromName ?? "",
      to: outcome.pairNames?.toName ?? "",
    };
    // The only sentence with a remainder of nothing, so it names no figure.
    return settledIn
      ? t("outcomeExactIn", { ...names, currency: settledIn })
      : t("outcomeExact", names);
  }

  const remainder = outcome.remainder;
  if (!remainder) return null;

  const amount = formatMoney(money(remainder.amountMinor, remainder.currency), {
    locale,
  });

  // The one sentence that names the money it was paid in as well as the money
  // it failed to reach, because the gap between the two is the whole point.
  if (outcome.kind === "otherCurrency") {
    return t("outcomeOtherCurrency", {
      from: remainder.fromName,
      to: remainder.toName,
      amount,
      currency,
    });
  }

  const key =
    outcome.kind === "custom"
      ? "outcomeCustom"
      : outcome.kind === "under"
        ? "outcomeUnder"
        : "outcomeOver";

  return t(key, {
    from: remainder.fromName,
    to: remainder.toName,
    amount,
  });
}

/**
 * A stored payment method, read back as one of the picker's own.
 *
 * The column holds the label rather than the code — deliberately, so a
 * settlement still says "TWINT" years after the picker's list has moved on —
 * which means reopening one has to match it back by name. A label that matches
 * nothing is not an error: it is an import, or a provider since dropped, and
 * the form keeps it verbatim rather than picking something else.
 */
function matchPaymentMethod(
  label: string,
  translate: (id: PaymentMethodId) => string,
): PaymentMethodId | null {
  const wanted = label.trim().toLocaleLowerCase();
  if (wanted === "") return null;
  return (
    PAYMENT_METHOD_IDS.find(
      (id) => translate(id).toLocaleLowerCase() === wanted,
    ) ?? null
  );
}

/**
 * Whether the row can say "Today" rather than the date.
 *
 * Asked on every render rather than remembered from when the drawer opened, so
 * a form still open after midnight stops calling yesterday today.
 */
function isToday(date: string, timezone: string): boolean {
  return date === todayInZone(timezone);
}

/**
 * The receipt's own lines, as rows.
 *
 * The scanner hands back a finished split rather than the raw items, so this
 * reports what each person ended up owing — which is the fact worth checking
 * against the paper before saving.
 */
function receiptRows(
  scan: ScannedExpense,
  members: readonly EntryMember[],
  currency: string,
  locale: string,
) {
  return Object.entries(scan.splitValues).map(([participantId, value]) => {
    const member = members.find((candidate) => candidate.id === participantId);
    const parsed = parseAmountToMinor(value, currency);
    return {
      id: participantId,
      name: member?.displayName ?? participantId,
      amountFormatted: parsed.ok
        ? formatMoney(money(parsed.value, currency), { locale })
        : value,
      assignment: { kind: "person" as const, name: member?.displayName ?? "" },
    };
  });
}
