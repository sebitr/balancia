import Decimal from "decimal.js";
import {
  currencyExponent,
  isSupportedCurrency,
} from "@/modules/currencies/iso-4217";
import { isCalendarDate } from "./limits";
import { apportion, type Weight } from "./spliit-shares";
import {
  ImportParseError,
  type ImportAdapter,
  type ImportWarning,
  type ParsedImport,
  type StagedParticipant,
  type StagedRow,
  type StagedShare,
} from "./types";

/**
 * Spliit's JSON export of one group.
 *
 * The layout is read from the export route itself,
 * `src/app/groups/[groupId]/expenses/export/json/route.ts` in
 * spliit-app/spliit as of commit f293974 (November 2026), and from its
 * history: the first version (commit 28902ad,
 * January 2024) has `currency`, `participants` and `expenses`; `currencyCode`
 * (af4bfe3) and the original amount of a foreign expense (d641540) came in
 * April 2025; `notes` and each expense's `id` in August 2026 (09a83a0). So
 * every one of those may be missing.
 *
 * Spliit offers CSV too, which is not read. It gives the payer their own share
 * rather than what they paid, so an expense somebody paid without being part of
 * it names no payer at all. It is recognised so that it can be refused: its
 * columns are close enough to Splitwise's that it would otherwise be read as
 * one, with "Is Reimbursement" for a person.
 *
 * Spliit stores amounts as whole units of its own idea of each currency's
 * smallest unit, and a split as weights. Both are handled here: the split is
 * worked out as Spliit does it (`spliit-shares.ts`), then carried into
 * Balancia's unit. A JSON number is only ever a whole one on its way to a
 * BigInt; anything else is refused.
 */

/**
 * Where Spliit's own table of currencies (`src/lib/currency-data.json`,
 * `en-US`) gives other than two decimals. Several differ from ISO 4217 — it
 * counts forints and rupiah whole — and a code it does not list gets two.
 */
const SPLIIT_NO_DECIMALS = new Set(
  (
    "AFN ALL AMD BIF CLP COP CRC DJF GNF HUF IDR IQD IRR ISK JPY KMF KRW LBP " +
    "MGA MMK MUR PKR PYG RSD RWF SOS SYP TZS UGX UZS VND XAF XOF YER"
  ).split(" "),
);
const SPLIIT_THREE_DECIMALS = new Set("BHD JOD KWD LYD OMR TND".split(" "));

function spliitExponent(code: string): number {
  if (SPLIIT_NO_DECIMALS.has(code)) return 0;
  return SPLIIT_THREE_DECIMALS.has(code) ? 3 : 2;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asText(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/** A whole number the file holds exactly, or nothing. */
function asWhole(value: unknown): bigint | null {
  return typeof value === "number" && Number.isSafeInteger(value)
    ? BigInt(value)
    : null;
}

/** A value worth quoting, without calling anything a file could have shaped. */
function asPlain(value: unknown): string {
  return typeof value === "string" || typeof value === "number"
    ? String(value)
    : "";
}

function asDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const day = value.slice(0, 10);
  return isCalendarDate(day) ? day : null;
}

/** The cells of a CSV header line, lowercased and unquoted. */
function headerCells(content: string): string[] {
  const line = content.replace(/^\ufeff/, "").split(/\r?\n/, 1)[0] ?? "";
  // A spreadsheet that saves the file again may separate with ";" or a tab.
  return line
    .split(/[,;\t]/)
    .map((cell) => cell.replace(/"/g, "").trim().toLowerCase());
}

function isSpliitCsv(content: string): boolean {
  const cells = headerCells(content);
  return cells.includes("is reimbursement") && cells.includes("split mode");
}

function readJson(content: string): unknown {
  return JSON.parse(content.replace(/^\ufeff/, ""));
}

interface Currency {
  readonly code: string;
  /** Decimals of the unit the file's amounts are counted in. */
  readonly fileExponent: number;
}

/**
 * The one currency of a Spliit group.
 *
 * A group made before April 2025, or one set to a custom currency, has only a
 * symbol, and Spliit counts it in hundredths. The symbol is taken where it
 * names one currency — the euro sign, or a code in capitals, since "all" and
 * "Bob" spell codes too. "$" does not, and guessing would put every balance in
 * the wrong money.
 */
function currencyOf(group: Record<string, unknown>): Currency {
  const declared = asText(group.currencyCode)?.toUpperCase();
  if (declared) {
    if (!isSupportedCurrency(declared)) {
      throw new ImportParseError(
        "This server does not know the group's currency.",
        "importSpliitCurrency",
        { currency: declared.slice(0, 20) },
      );
    }
    return { code: declared, fileExponent: spliitExponent(declared) };
  }
  const symbol = asText(group.currency) ?? "";
  const code = symbol === "€" ? "EUR" : symbol;
  if (!isSupportedCurrency(code)) {
    throw new ImportParseError(
      "The file gives only a currency symbol, not which currency it is.",
      "importSpliitNoCurrency",
      { symbol: symbol.slice(0, 20) || "–" },
    );
  }
  return { code, fileExponent: 2 };
}

/** The same sum counted in `to` decimals, or null where that would round it. */
function rescale(value: bigint, from: number, to: number): bigint | null {
  if (to >= from) return value * 10n ** BigInt(to - from);
  const step = 10n ** BigInt(from - to);
  return value % step === 0n ? value / step : null;
}

/**
 * What an expense in another currency was before Spliit converted it, as a line
 * for its note: `USD 12.00 × 0.92`.
 *
 * Spliit wrote `originalAmount` in whole currency units until it was found to
 * (pull request 425), and in minor units since, and the file does not say
 * which. So it is only quoted where one of the two readings, at the rate given,
 * comes to the total.
 */
function originalLine(
  expense: Record<string, unknown>,
  total: bigint,
  currency: Currency,
): string | null {
  const code = asText(expense.originalCurrency)?.toUpperCase();
  const original = asWhole(expense.originalAmount);
  const rateText = asPlain(expense.conversionRate);
  if (!code || !/^[A-Z]{3}$/.test(code) || original === null) return null;
  if (!/^\d{1,12}(\.\d{1,12})?$/.test(rateText)) return null;

  const exponent = spliitExponent(code);
  const rate = new Decimal(rateText);
  const unit = new Decimal(10).pow(-currency.fileExponent);
  const converted = new Decimal(total.toString()).times(unit);
  const read = [
    new Decimal(original.toString()).times(new Decimal(10).pow(-exponent)),
    new Decimal(original.toString()),
  ].find((amount) => amount.times(rate).minus(converted).abs().lte(unit));
  return read ? `${code} ${read.toFixed(exponent)} × ${rate.toString()}` : null;
}

/**
 * Everybody in the group, named as the preview will show them.
 *
 * Names are what the mapping is keyed on, so two people called the same are
 * numbered — in the order of their ids, which the order of the list in the file
 * is not promised to be, so that a second export numbers them the same way.
 */
function namesById(entries: readonly unknown[]): {
  names: Map<string, string>;
  numbered: number;
} {
  const people = entries.flatMap((entry) => {
    const record = asRecord(entry);
    const id = asText(record?.id);
    return id ? [{ id, name: asText(record?.name) ?? "?" }] : [];
  });

  const names = new Map<string, string>();
  const used = new Set<string>();
  const lastSuffix = new Map<string, number>();
  let numbered = 0;
  for (const { id, name } of [...people].sort((a, b) =>
    a.id < b.id ? -1 : 1,
  )) {
    const key = name.toLowerCase();
    let unique = name;
    let suffix = lastSuffix.get(key) ?? 1;
    while (used.has(unique.toLowerCase())) {
      suffix += 1;
      unique = `${name} (${suffix})`;
    }
    if (unique !== name) numbered += 1;
    lastSuffix.set(key, suffix);
    used.add(unique.toLowerCase());
    names.set(id, unique);
  }
  // Back in the file's order, which is the order the preview lists them in.
  return {
    names: new Map(people.map(({ id }) => [id, names.get(id)!])),
    numbered,
  };
}

/** What each person weighs in the split, or null where the file is unreadable. */
function weightsOf(
  expense: Record<string, unknown>,
  names: ReadonlyMap<string, string>,
): Weight[] | null {
  const evenly = expense.splitMode === "EVENLY";
  const weights = new Map<string, bigint>();
  for (const entry of asArray(expense.paidFor)) {
    const record = asRecord(entry);
    const id = asText(record?.participantId);
    const weight = evenly ? 1n : asWhole(record?.shares);
    if (!id || !names.has(id) || weights.has(id)) return null;
    if (weight === null || weight < 0n) return null;
    weights.set(id, weight);
  }
  return [...weights].map(([id, weight]) => ({ id, weight }));
}

const SPLIT_MODES: ReadonlySet<unknown> = new Set([
  "EVENLY",
  "BY_SHARES",
  "BY_PERCENTAGE",
  "BY_AMOUNT",
]);

export const spliitJsonAdapter: ImportAdapter = {
  format: "spliit_json",

  detect(content: string, fileName: string): boolean {
    const name = fileName.toLowerCase();
    if (name.endsWith(".csv")) return isSpliitCsv(content);
    if (!name.endsWith(".json")) return false;
    try {
      const group = asRecord(readJson(content));
      if (!group || group.balancia !== undefined) return false;
      const { participants, expenses } = group;
      if (!Array.isArray(participants) || !Array.isArray(expenses)) {
        return false;
      }
      if (
        typeof group.currency !== "string" &&
        typeof group.currencyCode !== "string"
      ) {
        return false;
      }
      return (
        expenses.length === 0 ||
        expenses.some((entry) => {
          const record = asRecord(entry);
          return (
            record !== null &&
            "paidById" in record &&
            Array.isArray(record.paidFor)
          );
        })
      );
    } catch {
      return false;
    }
  },

  parse(content: string): ParsedImport {
    if (isSpliitCsv(content)) {
      throw new ImportParseError(
        "That is Spliit's CSV export, which does not say who paid every expense. Export the group as JSON.",
        "importSpliitCsv",
      );
    }

    let payload: unknown;
    try {
      payload = readJson(content);
    } catch {
      throw new ImportParseError(
        "That file is not valid JSON.",
        "importNotJson",
      );
    }
    const group = asRecord(payload);
    if (
      !group ||
      !Array.isArray(group.participants) ||
      !Array.isArray(group.expenses)
    ) {
      throw new ImportParseError(
        "This JSON file is not a Spliit export.",
        "importNotSpliit",
      );
    }

    const { names, numbered } = namesById(group.participants);
    const entries: unknown[] = group.expenses;
    if (names.size === 0 && entries.length === 0) {
      throw new ImportParseError(
        "No importable entries were found in that file.",
        "importNothing",
      );
    }
    const currency = entries.length > 0 ? currencyOf(group) : null;

    const warnings: ImportWarning[] = [];
    const rows: { rowNumber: number; row: StagedRow }[] = [];
    let repeating = 0;
    let converted = 0;
    let guessedUnits = 0;

    entries.forEach((entry, index) => {
      const rowNumber = index + 1;
      const skip = (
        code: ImportWarning["code"],
        message: string,
        params?: ImportWarning["params"],
      ) => {
        warnings.push({ rowNumber, code, message, params });
      };

      const expense = asRecord(entry);
      if (!expense || !currency) {
        skip("unreadable", "Skipped an entry that is not an object");
        return;
      }
      const date = asDate(expense.expenseDate);
      if (!date) {
        skip("date", "Skipped an entry with a missing or unreadable date");
        return;
      }
      const total = asWhole(expense.amount);
      if (total === null || total === 0n) {
        skip("amount", "Skipped an entry with an unreadable amount");
        return;
      }
      if (!SPLIT_MODES.has(expense.splitMode)) {
        skip("splitUnknown", "Skipped an entry split in an unknown way", {
          mode: asPlain(expense.splitMode).slice(0, 40) || "–",
        });
        return;
      }
      const payerName = names.get(asText(expense.paidById) ?? "");
      const weights = weightsOf(expense, names);
      if (!payerName || !weights) {
        skip("people", "Skipped an entry with unreadable participant amounts");
        return;
      }
      if (weights.every(({ weight }) => weight === 0n)) {
        skip("nobody", "Skipped an entry that names nobody as owing");
        return;
      }

      // Split in Spliit's own unit, and only then carried into ours.
      const expenseId = asText(expense.id);
      const split = apportion(total, weights, expenseId);
      const to = currencyExponent(currency.code);
      // Money that came back is recorded the other way round, not as a
      // negative amount.
      const sign = total < 0n ? -1n : 1n;
      const amount = rescale(sign * total, currency.fileExponent, to);
      const shares: StagedShare[] = [];
      let exact = amount !== null;
      // In the order the file lists them.
      for (const { id } of weights) {
        const share = rescale(sign * split.get(id)!, currency.fileExponent, to);
        if (share === null) exact = false;
        else if (share !== 0n) {
          shares.push({
            sourceName: names.get(id)!,
            amount: share.toString(),
          });
        }
      }
      if (amount === null || !exact) {
        skip(
          "precision",
          "Skipped an entry with more decimals than its currency has",
          { currency: currency.code },
        );
        return;
      }

      const totalWeight = weights.reduce((sum, { weight }) => sum + weight, 0n);
      if (
        !expenseId &&
        weights.some(({ weight }) => (total * weight) % totalWeight !== 0n)
      ) {
        guessedUnits += 1;
      }
      if ((asText(expense.recurrenceRule) ?? "NONE") !== "NONE") repeating += 1;

      const title = asText(expense.title);
      const foreign = asText(expense.originalCurrency)?.toUpperCase();
      let original: string | null = null;
      if (foreign && foreign !== currency.code) {
        converted += 1;
        original = originalLine(expense, total, currency);
      }
      const notes = [asText(expense.notes), original].filter(Boolean);

      if (expense.isReimbursement === true) {
        const others = shares.filter((share) => share.sourceName !== payerName);
        if (others.length === 0) {
          skip("paymentSelf", "Skipped a payment from someone to themselves");
          return;
        }
        if (others.length > 1) {
          warnings.push({
            rowNumber,
            code: "paymentPairs",
            message: "Added a payment to several people as one for each",
          });
        }
        for (const share of others) {
          rows.push({
            rowNumber,
            row: {
              kind: "settlement",
              date,
              amount: share.amount,
              currency: currency.code,
              fromSourceName: sign > 0n ? payerName : share.sourceName,
              toSourceName: sign > 0n ? share.sourceName : payerName,
              notes: [title, ...notes].filter(Boolean).join("\n") || null,
            },
          });
        }
        return;
      }

      const category = asText(asRecord(expense.category)?.name);

      rows.push({
        rowNumber,
        row: {
          kind: "expense",
          ...(sign < 0n ? { direction: "in" as const } : {}),
          description: title ?? "Imported expense",
          // "Payment" is where Spliit files its reimbursements, and says
          // nothing about an expense. A spending label says nothing about
          // money coming in, either.
          category: sign < 0n || category === "Payment" ? null : category,
          notes: notes.join("\n") || null,
          date,
          amount: amount.toString(),
          currency: currency.code,
          payers: [{ sourceName: payerName, amount: amount.toString() }],
          shares,
        },
      });
    });

    const tally = (
      count: number,
      code: ImportWarning["code"],
      message: string,
    ) => {
      if (count > 0) {
        warnings.push({
          rowNumber: null,
          code,
          params: { count },
          message,
        });
      }
    };
    tally(
      guessedUnits,
      "spliitRounding",
      "Some amounts do not divide evenly and the file does not say who had the odd unit",
    );
    tally(
      converted,
      "spliitConverted",
      "Entries in another currency come in as converted to the group's",
    );
    tally(repeating, "spliitRecurring", "Repeating schedules are not set up");

    tally(
      numbered,
      "numberedNames",
      "People who share a name are numbered so they stay separate",
    );

    const participants: StagedParticipant[] = [...names.values()].map(
      (sourceName) => ({ sourceName }),
    );
    return {
      format: "spliit_json",
      rows,
      participants,
      currencies: currency && rows.length > 0 ? [currency.code] : [],
      warnings,
      detected: {
        entryCount: entries.length,
        importable: rows.length,
        sourceGroup: asText(group.name),
      },
    };
  },
};
