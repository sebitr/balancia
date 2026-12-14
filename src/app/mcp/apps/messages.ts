import "server-only";
import { TONE } from "@/components/money/balance-tone";
import { DEFAULT_LOCALE, LOCALES, type AppLocale } from "@/i18n/locales";
import de from "../../../../messages/de.json";
import en from "../../../../messages/en.json";
import fr from "../../../../messages/fr.json";

/**
 * What the views say, in every language the app ships.
 *
 * A view is a page the host draws in a sandbox that may fetch nothing, so it
 * cannot ask for a catalogue: each one carries the messages it uses, for
 * every shipped language, as a JSON object in its script — a few hundred
 * bytes a language, not the 250 kB of a whole catalogue. The words are the
 * app's own keys wherever the app already says the same thing, and the
 * `mcpViews` namespace for the few it has no equivalent of, so Weblate
 * translates them with everything else.
 *
 * ## Which language
 *
 * The host's. `ui/initialize` hands the view the host's locale (BCP 47, such
 * as `fr-CH`), and the view matches it to the shipped languages the way
 * `negotiateLocale` matches `Accept-Language` — in full, then by its primary
 * subtag — falling back to English; it matches again, and redraws, when the
 * host says its context changed.
 *
 * The account's own Balancia language was the other candidate, and a tool
 * result could carry it. It is not used: the card is read in the middle of a
 * conversation, and the conversation's language is the one the reader is
 * reading in at that moment — a French chat about a German account's groups
 * should not change language for one card. It also keeps the tool results the
 * same for every client.
 *
 * ## The formatter
 *
 * The messages are ICU, as `next-intl` reads them, and the view formats them
 * itself with `FORMAT_SCRIPT` below: arguments, `plural` (with `=N` and `#`,
 * the categories from `Intl.PluralRules`) and `select`. That is all a message
 * the views use may contain — no rich-text tags, which a view would have to
 * turn into elements — and `messages.test.ts` holds every one of them, in
 * every language, to `intl-messageformat`'s own reading.
 */

type Catalogue = { readonly [key: string]: string | Catalogue };

/** Typed by locale, so a language added to `LOCALES` is a type error here. */
const CATALOGUES: Record<AppLocale, Catalogue> = { en, fr, de };

/** A message the app has, or one cut differently for a view. */
type Source =
  | string
  | { readonly key: string; readonly derive: (message: string) => string };

/** "you owe" as a pill: the same words, starting a phrase. */
function capitalised(key: string): Source {
  return {
    key,
    derive: (message) => {
      if (message.startsWith("{")) {
        throw new Error(`${key} starts with an argument, not a word.`);
      }
      return message.charAt(0).toUpperCase() + message.slice(1);
    },
  };
}

/** What the bridge itself says, in every view. */
const COMMON = {
  you: "membersPage.table.you",
  nothingToShow: "mcpViews.nothingToShow",
} as const satisfies Record<string, Source>;

export const BALANCES_MESSAGES = {
  ...COMMON,
  getsBack: `money.${TONE.positive.labelKey}`,
  owes: `money.${TONE.negative.labelKey}`,
  settledUp: "money.settledUpBadge",
  people: "dashboard.peopleCount",
  archived: "dashboard.archivedWord",
  noExpenses: "group.noExpensesTitle",
  balances: "group.balances",
  balancesIn: "mcpViews.balancesIn",
  repayments: "group.suggestedSettlements",
  repaymentsIn: "mcpViews.suggestedRepaymentsIn",
  allSettled: "addEntry.settle.nothingOutstanding",
  // The settle-up screen's sentences, from the reader's side.
  youPayBack: "settleUp.youPayBack",
  repaysYou: "settleUp.personRepaysYou",
  paysBack: "settleUp.paysBack",
  youOwe: "group.youOwe",
  youGetBack: "group.youGetBack",
} as const satisfies Record<string, Source>;

export const ENTRY_MESSAGES = {
  ...COMMON,
  expenseAddedTo: "mcpViews.expenseAddedTo",
  repaymentRecordedIn: "mcpViews.repaymentRecordedIn",
  deletedAgain: "mcpViews.deletedAgain",
  repayment: "transactionDetail.types.settlement",
  fromTo: "transactionDetail.fromTo",
  paidTo: "expensesList.settlementTitle",
  paidBy: "transactionDetail.paidBy",
  splitBetween: "transactionDetail.splitBetween",
  undo: "common.undo",
  undoing: "mcpViews.undoing",
  undone: "mcpViews.undone",
  notUndone: "mcpViews.notUndone",
  notUndoneAsk: "mcpViews.notUndoneAsk",
} as const satisfies Record<string, Source>;

export const OVERVIEW_MESSAGES = {
  ...COMMON,
  title: "dashboard.title",
  empty: "dashboard.empty",
  pillOwes: capitalised("dashboard.wordYouOwe"),
  pillOwed: capitalised("dashboard.wordOwedToYou"),
  pillMixed: "dashboard.sectionNeedsYou",
  pillSettled: "dashboard.settledWord",
  pillUnstarted: "dashboard.noExpensesWord",
  pillArchived: "dashboard.archivedWord",
  wordOwes: "dashboard.wordYouOwe",
  wordOwed: "dashboard.wordOwedToYou",
  owesYou: "group.personOwesYou",
  youOwePerson: "group.youOwePerson",
  spent: "group.currencySpent",
  people: "dashboard.peopleCount",
  expenses: "group.metaExpenses",
  // "Ada, Ben and 2 others" without the names, which the card lists above it.
  others: {
    key: "dashboard.membersWithOthers",
    derive: (message) => {
      const rest = message.replace(/^\{names\} /, "");
      if (rest.includes("{names}")) {
        throw new Error(
          `dashboard.membersWithOthers moved {names}: ${message}`,
        );
      }
      return rest;
    },
  },
} as const satisfies Record<string, Source>;

export type ViewMessages = Readonly<Record<string, Source>>;

/** Every table, for the test that holds each key to every catalogue. */
export const VIEW_MESSAGE_TABLES = {
  balances: BALANCES_MESSAGES,
  entry: ENTRY_MESSAGES,
  overview: OVERVIEW_MESSAGES,
} as const;

export function keyOf(source: Source): string {
  return typeof source === "string" ? source : source.key;
}

/** A dotted key's message in one catalogue, or nothing. */
export function lookup(locale: AppLocale, key: string): string | undefined {
  let node: string | Catalogue | undefined = CATALOGUES[locale];
  for (const part of key.split(".")) {
    if (node === undefined || typeof node === "string") return undefined;
    node = node[part];
  }
  return typeof node === "string" && node.trim() !== "" ? node : undefined;
}

/**
 * A view's messages, by language: what its script embeds.
 *
 * A message a shipped catalogue has not translated falls back to English,
 * as `next-intl` would show the key's source; `messages.test.ts` refuses to
 * ship a language with one missing, so that is a safety net and not a plan.
 */
export function viewMessages(
  table: ViewMessages,
): Record<AppLocale, Record<string, string>> {
  const out = {} as Record<AppLocale, Record<string, string>>;
  for (const locale of LOCALES) {
    const messages: Record<string, string> = {};
    for (const [id, source] of Object.entries(table)) {
      const key = keyOf(source);
      const message = lookup(locale, key) ?? lookup(DEFAULT_LOCALE, key);
      if (message === undefined) {
        throw new Error(
          `A view asks for ${key}, which messages/en.json lacks.`,
        );
      }
      messages[id] =
        typeof source === "string" ? message : source.derive(message);
    }
    out[locale] = messages;
  }
  return out;
}

/**
 * The formatter and the language match, as script: two pure functions the
 * bridge calls, and `messages.test.ts` runs against `intl-messageformat`.
 *
 * `icuParts` returns the message as a list of text and arguments rather than
 * a string, so a view can put a name a member typed in an element of its own
 * — as a text node, like every other one.
 */
export const FORMAT_SCRIPT = String.raw`
function icuParse(text) {
  var at = 0;
  function space() {
    while (at < text.length && /\s/.test(text.charAt(at))) at++;
  }
  function word() {
    space();
    var start = at;
    while (at < text.length && !/[\s,{}]/.test(text.charAt(at))) at++;
    var found = text.slice(start, at);
    space();
    return found;
  }
  function body(plural) {
    var out = [];
    var literal = "";
    while (at < text.length && text.charAt(at) !== "}") {
      var c = text.charAt(at);
      if (c === "{" || (c === "#" && plural)) {
        if (literal) out.push(literal);
        literal = "";
        if (c === "#") {
          out.push({ pound: true });
          at++;
        } else {
          out.push(argument(plural));
        }
      } else {
        literal += c;
        at++;
      }
    }
    if (literal) out.push(literal);
    return out;
  }
  function argument(plural) {
    at++;
    var node = { arg: word() };
    if (text.charAt(at) === ",") {
      at++;
      node.type = word();
      node.options = {};
      if (text.charAt(at) === ",") at++;
      for (;;) {
        var key = word();
        if (!key || text.charAt(at) !== "{") break;
        at++;
        node.options[key] = body(plural || node.type === "plural");
        at++;
      }
    }
    while (at < text.length && text.charAt(at) !== "}") at++;
    at++;
    return node;
  }
  return body(false);
}

function icuParts(message, values, language, numberLocale) {
  var out = [];
  function number(n) {
    try {
      return new Intl.NumberFormat(numberLocale).format(n);
    } catch (error) {
      return String(n);
    }
  }
  function category(n) {
    try {
      return new Intl.PluralRules(language).select(n);
    } catch (error) {
      return n === 1 ? "one" : "other";
    }
  }
  function text(part) {
    if (typeof out[out.length - 1] === "string") out[out.length - 1] += part;
    else out.push(part);
  }
  function walk(nodes, count) {
    nodes.forEach(function (node) {
      if (typeof node === "string") return text(node);
      if (node.pound) return text(number(count));
      var value = values[node.arg];
      if (!node.options) {
        if (typeof value === "number") return text(number(value));
        out.push({ arg: node.arg, value: value === undefined || value === null ? "" : String(value) });
        return;
      }
      var options = node.options;
      if (node.type === "plural") {
        var n = Number(value);
        walk(options["=" + n] || options[category(n)] || options.other || [], n);
      } else {
        walk(options[String(value)] || options.other || [], count);
      }
    });
  }
  walk(icuParse(String(message)), 0);
  return out;
}

function chooseLanguage(tag, shipped) {
  if (typeof tag !== "string") return "en";
  var wanted = tag.toLowerCase();
  var primary = wanted.split("-")[0];
  for (var i = 0; i < shipped.length; i++) {
    if (shipped[i] === wanted || shipped[i] === primary) return shipped[i];
  }
  return "en";
}
`;
