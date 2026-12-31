import type {
  ActivityEntry,
  ActivityMetadata,
} from "@/modules/activity/service";
import { formatMoney, money } from "@/modules/currencies/money";

/**
 * The wording of one activity event, in the parts a line is drawn from.
 *
 * A line used to be one string: "edited “Dinner”: the receipts · via an AI
 * assistant". Everything it was about hung off the verb, so a reader had to
 * read each line to its end to find out what it was. Now the sentence is the
 * act and nothing else ("updated the receipts"), and the entry, its amount and
 * what it was before stand beside it, each in a place of its own.
 *
 * Action ids are dotted ("expense.created"), which is also how next-intl
 * addresses nested keys, so an id maps straight onto `actions.expense.created`.
 * An id with no entry falls back to the raw value: an event written by a newer
 * version should still show something rather than break the page.
 *
 * Shared by the full feed and the overview's "since you last opened" list, so
 * the same event cannot be described two different ways on two screens.
 */

/** Just enough of next-intl's translator to look an action up. */
export interface ActivityTranslate {
  (key: string, values?: Record<string, string | number>): string;
  has(key: string): boolean;
}

/**
 * Who is reading, and the names the events point at.
 *
 * An event that is about people records them by participant id, never by
 * name — a name changes, an id does not — so the screen that lists events
 * looks the names up once for the page (`namesInActivity`) and hands them in
 * here, beside the reader's own id for the lines that say "you".
 */
export interface ActivityPeople {
  /** The reader's own participant row; null for nobody in particular. */
  readonly you: string | null;
  readonly names: ReadonlyMap<string, string>;
}

export interface ActivityReader extends ActivityPeople {
  /** The reader's number notation, for amounts. */
  readonly locale: string;
  /**
   * The language the screen is in, for joining a list the way it joins one.
   * The number notation is no help: somebody can read French with English
   * numbers, and "the amount, the date and who paid" is not French.
   */
  readonly language?: string;
  /**
   * A stored calendar day in the reader's own date notation. Optional for a
   * caller with no formatter to hand; the day is then written out long, in
   * the screen's language.
   */
  readonly day?: (plain: string) => string;
}

/** Whether the reader is the one who did it. */
export function didByReader(entry: ActivityEntry, you: string | null): boolean {
  return (
    you !== null &&
    entry.actorParticipantId !== null &&
    entry.actorParticipantId === you &&
    entry.actorType !== "system"
  );
}

/**
 * The translator for a line the reader's own hand wrote.
 *
 * The line is printed after "You", and a verb does not stay the same under a
 * different subject in every language — "a ajouté" is "as ajouté" for "tu".
 * So the lines have a second set of wording under `self.`, looked up first,
 * and the plain one answers for anything that has no entry there. The two
 * must be changed together: a line the first set says and the second does not
 * is told in the third person under a "You".
 */
export function byReader(
  entry: ActivityEntry,
  t: ActivityTranslate,
  you: string | null,
): ActivityTranslate {
  if (!didByReader(entry, you)) return t;
  const own = ((key, values) =>
    t.has(`self.${key}`)
      ? t(`self.${key}`, values)
      : t(key, values)) as ActivityTranslate;
  own.has = (key) => t.has(`self.${key}`) || t.has(key);
  return own;
}

/** Nobody named and nobody reading: every line in its short form. */
export const NOBODY: ActivityPeople = { you: null, names: new Map() };

/** One event, said: what each part of its line shows. */
export interface ActivityWords {
  /** The verb and what it was done to, following the actor's name. */
  readonly sentence: string;
  /** What it was about: the entry's title, who paid whom, a file, a date. */
  readonly detail: string | null;
  /** The detail as it is read out, where an arrow stands for a word. */
  readonly spokenDetail?: string;
  readonly amount: string | null;
  /** What it was before, or who agreed to it. */
  readonly note: string | null;
  /** The detail names something that was deleted. */
  readonly struck: boolean;
  /** An AI assistant did it, with the account holder's say-so. */
  readonly assistant: boolean;
}

type Parts = { readonly sentence: string } & Partial<ActivityWords>;

/**
 * `reader` may be left out by a caller with no names to hand — a test about
 * some other line, say. A repayment then keeps its short form, since there is
 * nobody it could name.
 */
export function wordActivity(
  entry: ActivityEntry,
  translate: ActivityTranslate,
  reader: ActivityReader = { ...NOBODY, locale: "en" },
): ActivityWords {
  return {
    detail: null,
    amount: null,
    note: null,
    struck: false,
    ...partsOf(entry, byReader(entry, translate, reader.you), reader),
    /*
     * The line is still the account holder's — their name in front, their
     * verb — and this is the road it came by, in words every reader has. It
     * names no client: a registered name is the application's own claim, and
     * printing it would be printing something anyone can type. A verified host
     * could be shown here later; until one is checked, "an AI assistant" is
     * all that is known.
     */
    assistant: entry.viaAssistant === true,
  };
}

/**
 * A line as one sentence, with its pauses in: what a screen reader is given,
 * in place of pieces it would run together.
 */
export function speak(
  words: ActivityWords,
  translate: ActivityTranslate,
): string {
  return [
    words.sentence,
    words.spokenDetail ?? words.detail,
    words.amount,
    words.note,
    words.assistant ? translate("viaAssistant") : null,
  ]
    .filter((part): part is string => Boolean(part))
    .join(", ");
}

/** `wordActivity` and `speak` in one, for a caller that only wants the words. */
export function describeActivity(
  entry: ActivityEntry,
  translate: ActivityTranslate,
  reader?: ActivityReader,
): string {
  return speak(wordActivity(entry, translate, reader), translate);
}

function partsOf(
  entry: ActivityEntry,
  t: ActivityTranslate,
  reader: ActivityReader,
): Parts {
  /*
   * Somebody who left. Leaving writes the removal event, because the action
   * is a database enum and a new kind would need a migration; what tells the
   * two apart is that a person who leaves is their own actor. The feed puts
   * the actor's name in front, so this reads "Ada left the group", not "Ada
   * removed Ada from the group".
   */
  if (leftByThemselves(entry)) return { sentence: t("left") };

  return (
    wordConversion(entry, t, reader) ??
    wordLink(entry, t, reader.you) ??
    wordJoin(entry, t) ??
    wordRepayment(entry, t, reader) ??
    wordExpenseEdit(entry, t, reader) ??
    wordGroup(entry, t, reader) ??
    wordPerson(entry, t, reader) ??
    wordImport(entry, t) ??
    wordPlainly(entry, t, reader)
  );
}

/** Whether a removal is somebody leaving: they are the one who did it. */
export function leftByThemselves(entry: ActivityEntry): boolean {
  return (
    entry.action === "participant.removed" &&
    entry.actorParticipantId !== null &&
    entry.actorParticipantId === entry.entityId
  );
}

/**
 * What the action id says, over the entry it was about, when it is about one:
 * what it was called and what it came to.
 */
function wordPlainly(
  entry: ActivityEntry,
  t: ActivityTranslate,
  reader: ActivityReader,
): Parts {
  const key = `actions.${phraseKey(entry)}`;
  const metadata = entry.metadata ?? {};
  return {
    sentence: t.has(key) ? t(key) : entry.action,
    detail: textOf(metadata.description),
    amount: amountOf(metadata, reader.locale),
    struck: entry.action.endsWith(".deleted"),
  };
}

/**
 * The key of an event's plain phrase, for what the event actually was.
 *
 * Several events share one action id and mean different things. Pausing and
 * resuming a recurring expense are both `recurring.updated`; taking a group
 * out of the archive is `group.archived` with `archived: false`, and was
 * printed as "archived the group"; an income is an expense row with another
 * direction, and was printed as "an expense". The id is a database enum, which
 * a new value would need a migration for, so what tells them apart is read
 * from the metadata and gets a phrase of its own here.
 */
export function phraseKey(entry: ActivityEntry): string {
  const metadata = entry.metadata ?? {};

  if (
    entry.action === "recurring.updated" &&
    typeof metadata.paused === "boolean"
  ) {
    return metadata.paused ? "recurring.paused" : "recurring.resumed";
  }
  if (entry.action === "group.archived" && metadata.archived === false) {
    return "group.unarchived";
  }
  if (isIncome(entry)) {
    const verb = /^expense\.(created|updated|deleted|restored)$/.exec(
      entry.action,
    )?.[1];
    if (verb) return `income.${verb}`;
    if (entry.action === "recurring.generated") return "income.generated";
  }
  return entry.action;
}

/** Whether the entry an event is about is money that came in. */
export function isIncome(entry: ActivityEntry): boolean {
  return entry.metadata?.direction === "in";
}

/**
 * A stored day written out in the reader's notation, or in the screen's
 * language for a caller that passed no formatter. Midnight UTC and read in
 * UTC, so the day cannot move under a zone.
 */
function dayOf(plain: string, reader: ActivityReader): string {
  if (reader.day) return reader.day(plain);
  const date = new Date(`${plain}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return plain;
  try {
    return new Intl.DateTimeFormat(reader.language ?? reader.locale, {
      dateStyle: "long",
      timeZone: "UTC",
    }).format(date);
  } catch {
    return plain;
  }
}

/** A non-empty string, or null. Metadata is free-form JSON. */
export function textOf(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** The record under `key`, or null. */
function recordOf(value: unknown): ActivityMetadata | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as ActivityMetadata)
    : null;
}

/** Joins words the way the screen's own language joins a list. */
function listOf(
  items: readonly string[],
  language: string | undefined,
): string {
  try {
    return new Intl.ListFormat(language ?? "en", {
      style: "long",
      type: "conjunction",
    }).format(items);
  } catch {
    return items.join(", ");
  }
}

/** A list that begins a line of its own: "Name and icon". */
function capitalized(text: string): string {
  return text.charAt(0).toLocaleUpperCase() + text.slice(1);
}

/** "was €10.00", when there is something it was and it is not that now. */
function wasNote(
  t: ActivityTranslate,
  was: string | null,
  now: string | null,
): string | null {
  return was !== null && was !== now ? t("was", { before: was }) : null;
}

/**
 * Who paid whom: "Sam → you".
 *
 * "you" where the reader is one of the two people, as every other repayment in
 * the app says it since #427. Null when either cannot be named: a person this
 * group no longer resolves, or an event that never recorded them.
 */
function transferOf(
  metadata: ActivityMetadata,
  t: ActivityTranslate,
  reader: ActivityReader,
): Pick<ActivityWords, "detail" | "spokenDetail"> | null {
  const nameOf = (id: unknown, you: string): string | undefined => {
    if (typeof id !== "string") return undefined;
    return id === reader.you ? you : reader.names.get(id);
  };
  const from = nameOf(metadata.from, t("payer"));
  const to = nameOf(metadata.to, t("payee"));
  if (from === undefined || to === undefined) return null;
  return {
    detail: `${from} → ${to}`,
    spokenDetail: t("paidTo", { from, to }),
  };
}

/**
 * A repayment's event: whose it was in the sentence, who paid whom under it.
 *
 * "recorded a repayment" sat next to "added an expense: Groceries" and said
 * nothing a reader could use. The service fills in the two people even for the
 * events that never recorded them (`listGroupActivity`), so every kind of
 * repayment event can name them.
 *
 * It is "your repayment" where the reader paid, whoever recorded it, and
 * "their repayment" where the person named in front of the line is the one who
 * paid; both are whole messages, since a language agrees them its own way.
 *
 * An edit that moved the figure says what it was, since the new amount alone
 * cannot tell the reader anything changed.
 */
function wordRepayment(
  entry: ActivityEntry,
  t: ActivityTranslate,
  reader: ActivityReader,
): Parts | null {
  const verb = /^settlement\.(created|updated|deleted|restored)$/.exec(
    entry.action,
  )?.[1];
  if (!verb || entry.entityType !== "settlement") return null;

  const metadata = entry.metadata ?? {};
  const amount = amountOf(metadata, reader.locale);
  const payer = textOf(metadata.from);
  const whose =
    payer === null
      ? "actions.settlement"
      : payer === reader.you
        ? "yourRepayment"
        : payer === entry.actorParticipantId
          ? "theirRepayment"
          : "actions.settlement";
  const before = recordOf(metadata.before);

  return {
    sentence: t(`${whose}.${verb}`),
    ...transferOf(metadata, t, reader),
    amount,
    note:
      verb === "updated" && before
        ? wasNote(t, amountOf(before, reader.locale), amount)
        : null,
    struck: verb === "deleted",
  };
}

/**
 * A change of type, told as the one thing it was.
 *
 * `listGroupActivity` folds the repayment that was created and the expense
 * that was deleted into one entry, with the deleted one as `replaces`. Said
 * from the new row's side, since that is the one still standing: what it is
 * now, and under it what it was.
 */
function wordConversion(
  entry: ActivityEntry,
  t: ActivityTranslate,
  reader: ActivityReader,
): Parts | null {
  const { replaces } = entry;
  if (!replaces) return null;
  const metadata = entry.metadata ?? {};
  const before = replaces.metadata ?? {};
  const amount = amountOf(metadata, reader.locale);

  // Created by the change, or restored by taking it back: the same act.
  if (entry.entityType === "settlement") {
    const title = textOf(before.description);
    const transfer = transferOf(metadata, t, reader);
    return {
      sentence: t(
        before.direction === "in"
          ? "converted.incomeToRepayment"
          : "converted.expenseToRepayment",
      ),
      amount,
      ...(transfer
        ? { ...transfer, note: wasNote(t, title, null) }
        : { detail: title }),
    };
  }

  if (entry.entityType === "expense") {
    return {
      sentence: t(
        isIncome(entry)
          ? "converted.repaymentToIncome"
          : "converted.repaymentToExpense",
      ),
      detail: textOf(metadata.description),
      amount,
      note: wasNote(t, amountOf(before, reader.locale), amount),
    };
  }

  return null;
}

/** The order an edit's fields are named in: what moves money, then the rest. */
const FIELD_ORDER = [
  "amount",
  "payers",
  "split",
  "date",
  "direction",
  "category",
  "description",
  "notes",
  "receipts",
] as const;

export type EditedField = (typeof FIELD_ORDER)[number];

/**
 * What an edit of an expense changed, of the fields there are words for. Empty
 * for an event written before any of this was recorded, and for one that only
 * a newer version understands.
 */
export function editedFields(entry: ActivityEntry): EditedField[] {
  const changed: unknown = entry.metadata?.changed;
  if (entry.action !== "expense.updated" || !Array.isArray(changed)) return [];
  return FIELD_ORDER.filter((field) => changed.includes(field));
}

/** Above this many, a line names the first two and counts the rest. */
const FIELDS_NAMED = 3;

/** Several fields as one list: "the amount, the date and 2 other details". */
export function listFields(
  fields: readonly EditedField[],
  income: boolean,
  t: ActivityTranslate,
  language: string | undefined,
): string {
  // On an income the payers are the people who received it.
  const words = fields.map((field) =>
    t(`expenseFields.${field === "payers" && income ? "receivers" : field}`),
  );
  return listOf(
    words.length <= FIELDS_NAMED
      ? words
      : [...words.slice(0, 2), t("moreFields", { count: words.length - 2 })],
    language,
  );
}

/**
 * An edit of an expense, said by what it changed.
 *
 * One field gets a verb of its own: "changed the category", "renamed an
 * expense". Several are listed by name, without values, which are the entry's
 * own business. The receipts of an entry are "updated" and no more: the event
 * does not record whether one was put on it or taken off.
 *
 * The amount is shown when the edit moved money; beside a new category it
 * would only suggest that it had.
 */
function wordExpenseEdit(
  entry: ActivityEntry,
  t: ActivityTranslate,
  reader: ActivityReader,
): Parts | null {
  const fields = editedFields(entry);
  const [only] = fields;
  if (!only) return null;

  const metadata = entry.metadata ?? {};
  const before = recordOf(metadata.before) ?? {};
  const income = isIncome(entry);
  const title = textOf(metadata.description);
  const amount = amountOf(metadata, reader.locale);

  const single: Record<EditedField, string> = {
    description: income ? "incomeDescription" : "description",
    amount: "amount",
    direction: income ? "toIncome" : "toExpense",
    date: "date",
    category: "category",
    payers: income ? "receivers" : "payers",
    split: "split",
    notes: "notes",
    receipts: "receipts",
  };

  return {
    sentence:
      fields.length === 1
        ? t(`expenseEdited.${single[only]}`)
        : t("expenseEdited.fields", {
            fields: listFields(fields, income, t, reader.language),
          }),
    detail: title,
    amount:
      fields.includes("amount") || fields.includes("direction") ? amount : null,
    note: fields.includes("amount")
      ? wasNote(t, amountOf(before, reader.locale), amount)
      : fields.includes("description")
        ? wasNote(t, textOf(before.description), title)
        : null,
  };
}

/**
 * The group itself: made, copied, or changed.
 *
 * A change of the group's settings is told by what moved — a rename says from
 * what to what — rather than "updated the group", which was all the log could
 * say of a save that had changed the name, nothing at all, or the time zone.
 */
function wordGroup(
  entry: ActivityEntry,
  t: ActivityTranslate,
  reader: ActivityReader,
): Parts | null {
  const metadata = entry.metadata ?? {};
  const name = textOf(metadata.name);

  if (entry.action === "group.created") {
    /*
     * A group made from an earlier version of another, or from a group in a
     * backup. It is still the group being created — the first line of its
     * activity, by the person who pressed the button — so it is the same
     * action id with what it was made from beside it, rather than a new kind
     * of event the database would need a migration to know.
     */
    const from = recordOf(metadata.restoredFrom);
    const source = textOf(from?.name);
    const asOf = textOf(from?.asOf);
    return source && asOf
      ? {
          sentence: t("groupRestored"),
          detail: source,
          note: t("asOf", { date: dayOf(asOf, reader) }),
        }
      : { sentence: t("actions.group.created"), detail: name };
  }
  /*
   * The other side of the same press, in the group the copy was made from
   * (frame S6): a new action, unlike the copy's own line above, because it
   * is not this group being created, and the migration that keeps earlier
   * versions was there to add it. Nothing else in this group changed.
   */
  if (entry.action === "group.copied") {
    const asOf = textOf(metadata.asOf);
    return {
      sentence: t("actions.group.copied"),
      detail: asOf ? t("asOf", { date: dayOf(asOf, reader) }) : null,
    };
  }
  if (entry.action !== "group.updated") return null;

  const changed = Array.isArray(metadata.changed)
    ? metadata.changed.filter(
        (field): field is string =>
          typeof field === "string" && t.has(`groupFields.${field}`),
      )
    : [];
  const [only] = changed;
  if (!only) return null;

  const was = wasNote(t, textOf(metadata.previousName), name);
  if (changed.length > 1) {
    return {
      sentence: t("actions.group.updated"),
      detail: capitalized(
        listOf(
          changed.map((field) => t(`groupFields.${field}`)),
          reader.language,
        ),
      ),
      note: was,
    };
  }
  return {
    sentence: t(`groupEdited.${only}`),
    detail:
      only === "name"
        ? name
        : only === "timezone"
          ? textOf(metadata.timezone)
          : null,
    note: only === "name" ? was : null,
  };
}

/**
 * A person's line: a rename, a reminder, and the lines that name them.
 *
 * Every `participant.*` event has recorded a `displayName` since it was
 * written, and nothing ever read it: the feed said "added someone to the
 * group" twice in a row, which is the one fact those lines carry and the one
 * they left out. `actionsNamed` is a parallel to `actions` rather than more
 * keys inside it, so an id still maps onto exactly one action phrase and the
 * named form is a rendering choice made here.
 */
function wordPerson(
  entry: ActivityEntry,
  t: ActivityTranslate,
  reader: ActivityReader,
): Parts | null {
  const metadata = entry.metadata ?? {};

  if (entry.action === "reminder.sent") {
    // Who was reminded: the person as the group knows them now, else the name
    // the event kept. Never what the reminder said.
    const recipient =
      (entry.entityId ? reader.names.get(entry.entityId) : undefined) ??
      textOf(metadata.recipient);
    if (reader.you !== null && entry.entityId === reader.you) {
      return { sentence: t("actionsYou.reminder.sent") };
    }
    return recipient
      ? { sentence: t("actionsNamed.reminder.sent", { name: recipient }) }
      : null;
  }

  if (!entry.action.startsWith("participant.")) return null;
  const name = textOf(metadata.displayName);
  if (!name) return null;

  if (entry.action === "participant.updated") {
    const was = textOf(metadata.previousName);
    const renamed = was !== null && was !== name;
    // Their own details, changed by themselves: "Ada updated Ada's details" is
    // the sentence this avoids.
    if (
      entry.actorParticipantId !== null &&
      entry.actorParticipantId === entry.entityId
    ) {
      return renamed
        ? {
            sentence: t("renamedSelf"),
            detail: name,
            note: wasNote(t, was, name),
          }
        : { sentence: t("updatedOwnDetails") };
    }
    if (renamed) {
      return { sentence: t("participantRenamed", { before: was, name }) };
    }
  }

  const key = `actionsNamed.${entry.action}`;
  if (!t.has(key)) return null;

  // F6: a merge an owner confirmed says who, and says "you" to that owner. A
  // clean merge, the account holder's alone, has nobody to name.
  const owner =
    entry.action === "participant.merged" ? textOf(metadata.ownerName) : null;
  const byYou =
    reader.you !== null && metadata.ownerParticipantId === reader.you;
  return {
    sentence: t(key, { name }),
    detail: !owner
      ? null
      : byYou
        ? t("confirmedByYou")
        : t("confirmedBy", { owner }),
  };
}

/**
 * An import, said by what it did: how many entries came in, and from what.
 *
 * Null for one that did not record its file, which keeps the plain "imported a
 * file".
 */
function wordImport(entry: ActivityEntry, t: ActivityTranslate): Parts | null {
  if (entry.action !== "import.completed") return null;
  const metadata = entry.metadata ?? {};
  const file = textOf(metadata.fileName);
  const { imported, failed } = metadata;
  if (!file || typeof imported !== "number") return null;
  return {
    sentence: t("imported", { count: imported }),
    detail: file,
    note:
      typeof failed === "number" && failed > 0
        ? t("importFailed", { count: failed })
        : null,
  };
}

/** The amount an event recorded, formatted, or null if it cannot be read. */
export function amountOf(
  metadata: ActivityMetadata,
  locale: string,
): string | null {
  const { amount, currency } = metadata;
  if (
    typeof amount !== "string" ||
    !/^-?\d+$/.test(amount) ||
    typeof currency !== "string"
  ) {
    return null;
  }
  try {
    return formatMoney(money(BigInt(amount), currency), { locale });
  } catch {
    // A currency this build no longer knows. The line keeps its words; only
    // the figure goes.
    return null;
  }
}

/**
 * A personal link: created for somebody, revoked, or opened by them.
 *
 * The events are named `guest_link.*` in the database, and the feed used to
 * call them that — "created a guest link" — while the People screen called the
 * same thing an invite link and the group's own link was an invite link too.
 * Three names for two links, so nobody could tell which one a line was about.
 * Here, as on the People screen, the one that belongs to a person is their
 * personal link and the one the whole group shares is the group link.
 *
 * It is "created" and not "sent": the event is written when the link is made,
 * and nothing knows whether anybody passed it on.
 *
 * Joining through the group link writes `guest_link.created` as well, with
 * the newcomer as their own actor and `via: "join_link"` beside it, because
 * the join mints a personal link behind the scenes. It is told as the join it
 * was.
 *
 * Whom a link was for is in the metadata — `participantName` always, and
 * `participantId` on events written since the feed started reading it. Older
 * rows lack one or the other and fall back to the phrase without them.
 */
function wordLink(
  entry: ActivityEntry,
  t: ActivityTranslate,
  viewerId: string | null,
): Parts | null {
  if (!entry.action.startsWith("guest_link.")) return null;
  const metadata = entry.metadata ?? {};

  if (entry.action === "guest_link.created" && metadata.via === "join_link") {
    return { sentence: t("joinedWithGroupLink") };
  }

  if (
    viewerId !== null &&
    metadata.participantId === viewerId &&
    // Their own link opened by themselves is not news about "you" twice.
    entry.actorParticipantId !== viewerId &&
    t.has(`actionsYou.${entry.action}`)
  ) {
    return { sentence: t(`actionsYou.${entry.action}`) };
  }

  const name = textOf(metadata.participantName);
  return name && t.has(`actionsNamed.${entry.action}`)
    ? { sentence: t(`actionsNamed.${entry.action}`, { name }) }
    : null;
}

/** How somebody came in with an account of their own, by the event's `via`. */
const JOINED_BY: Readonly<Record<string, string>> = {
  join_link: "joinedWithGroupLink",
  guest_link: "claimedPersonalLink",
  address: "tookPlaceWithAccount",
  request: "tookPlaceWithAccount",
};

/**
 * Somebody coming into the group with an account of their own.
 *
 * Every way in writes `member.added` with the newcomer as their own actor, and
 * the event's plain phrase — "added someone to the group", once "added a
 * member" — then read as if they had brought somebody else in: "Ada added a
 * member", about Ada arriving. `via` says which way it was. Through the group
 * link it is the same join a guest's own line already tells; through their
 * personal link it is a guest who has just made an account of it. Found by
 * their verified address, or asked in the app and accepted, it is an account
 * taking a place the group already kept for them.
 *
 * An event with none of these keeps the plain phrase.
 */
export function joinedBy(entry: ActivityEntry): string | null {
  const via = textOf(entry.metadata?.via);
  return entry.action === "member.added" && via
    ? (JOINED_BY[via] ?? null)
    : null;
}

function wordJoin(entry: ActivityEntry, t: ActivityTranslate): Parts | null {
  const how = joinedBy(entry);
  return how ? { sentence: t(how) } : null;
}

/**
 * Work the app does on its own, though the event stores a label for it.
 *
 * The scheduler writes "Scheduled" where a person's name goes, in English, and
 * the feed printed it as written: "Scheduled generated a recurring expense",
 * in French as much as in English. It is nobody.
 */
const DONE_BY_BALANCIA: ReadonlySet<string> = new Set(["recurring.generated"]);

/**
 * Who did it.
 *
 * The person as the group knows them *now* — the name on their row in this
 * group, which is the one every other screen prints — and only failing that the
 * label the event kept. The label is the name on their account at the time,
 * which is not always the one they go by here, and is empty for somebody whose
 * account never had one; the feed used to print it and called the same person
 * two things on two screens, or "Someone".
 *
 * An import is the one event the worker finishes minutes after its author left
 * the page. It records their account and not their seat, so the service looks
 * the seat up (`listGroupActivity`); when there is none — the person is gone,
 * or the import was nobody's — it is Balancia's.
 */
export function actorOf(
  entry: ActivityEntry,
  t: ActivityTranslate,
  names: ReadonlyMap<string, string> = new Map(),
  you: string | null = null,
): string {
  if (didByBalancia(entry, names)) return "Balancia";
  // The reader is "You" here as they are in every balance, not a name the
  // line then has to be read against.
  if (didByReader(entry, you)) return t("you");
  const seat = entry.actorParticipantId
    ? names.get(entry.actorParticipantId)
    : undefined;
  if (seat) return seat;
  return entry.actorLabel || t("someone");
}

/**
 * Whether the app did it by itself. Asked of the event and not of the name:
 * a member may be called Balancia too, and keeps their own face.
 */
export function didByBalancia(
  entry: ActivityEntry,
  names: ReadonlyMap<string, string> = new Map(),
): boolean {
  return (
    entry.actorType === "system" ||
    DONE_BY_BALANCIA.has(entry.action) ||
    (entry.action === "import.completed" &&
      !(entry.actorParticipantId && names.get(entry.actorParticipantId)))
  );
}
