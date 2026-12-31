import { parse } from "csv-parse/sync";
import Decimal from "decimal.js";
import type { IncomeCategory } from "@/modules/categorization";
import {
  currencyExponent,
  isSupportedCurrency,
} from "@/modules/currencies/iso-4217";
import { isCalendarDate } from "./limits";
import {
  ImportParseError,
  type ImportAdapter,
  type ImportWarning,
  type ParsedImport,
  type StagedExpense,
  type StagedParticipant,
  type StagedRow,
  type StagedShare,
} from "./types";

/**
 * Splitwise per-group CSV adapter.
 *
 * Splitwise's spreadsheet export is a wide table: fixed leading columns
 * (Date, Description, Category, Cost, Currency) followed by one column per
 * person, holding that person's signed net position for the row. Positive
 * means they are owed (they paid more than their share); negative means they
 * owe.
 *
 * Exports differ across years and locales, so nothing is assumed positionally:
 * headers are matched by name against known aliases with accents folded away
 * ("Coût", "Devise", "Catégorie"), the person columns are whatever is left, and
 * the trailing balance summary is dropped whatever it is called. Rows that
 * cannot be understood become warnings rather than failing the file.
 */

/**
 * Lowercases and strips diacritics, so "Coût", "Catégorie" and "Währung" match
 * the plain-ASCII aliases below. Splitwise localises its headers, and writing
 * every accented spelling out by hand is how a locale gets missed.
 */
function normalizeLabel(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
}

// Aliases are written without accents; normalizeLabel strips them from the file.
const DATE_HEADERS = ["date", "fecha", "datum", "data"];
const DESCRIPTION_HEADERS = [
  "description",
  "descripcion",
  "descricao",
  "beschreibung",
  "descrizione",
  "omschrijving",
];
const CATEGORY_HEADERS = [
  "category",
  "categorie",
  "categoria",
  "kategorie",
  "kategori",
];
const COST_HEADERS = [
  "cost",
  "amount",
  "cout",
  "montant",
  "coste",
  "costo",
  "custo",
  "betrag",
  "kosten",
  "importo",
  "bedrag",
];
const CURRENCY_HEADERS = [
  "currency",
  "devise",
  "moneda",
  "wahrung",
  "valuta",
  "moeda",
  "divisa",
];

/** Non-person trailing columns some exports include. */
const IGNORED_HEADERS = ["", "total", "balance", "total balance", "saldo"];

function findHeader(
  headers: readonly string[],
  candidates: readonly string[],
): number {
  return headers.findIndex((header) =>
    candidates.includes(normalizeLabel(header)),
  );
}

/**
 * Where a negative cost is filed. Money coming back is what a negative cost
 * is, and a refund — a purchase reversed — is the income category that says
 * so; Splitwise's own label names what the money was originally spent on.
 */
const REFUND_CATEGORY: IncomeCategory = "refunds";

/** Splitwise marks repayments with this description. */
const SETTLEMENT_DESCRIPTIONS = new Set([
  "payment",
  "settle all balances",
  "pago",
  "zahlung",
]);

/**
 * The category Splitwise files a payment under.
 *
 * A payment recorded in Splitwise's own app is exported with a description
 * like "Bob paid Carol", this category, and its amount as the cost — so it
 * passes neither of the older tests above, and was imported as an expense in a
 * "Payment" category: the right balances, but a repayment counted as group
 * spending.
 *
 * Only the English label is here, because only the English label has been
 * seen in an export (spliit-app/spliit#342). A localised export's word goes in
 * when one turns up; until then such a row may still be recognised by its
 * description, and a row recognised by nothing imports as an expense that
 * leaves every balance where Splitwise had it.
 */
const PAYMENT_CATEGORIES = new Set(["payment"]);

/**
 * Labels of the balance summary Splitwise appends after the transactions.
 *
 * Some exports leave its date blank, others repeat the export date, so the row
 * has to be recognised by its label. It is only treated as a summary when the
 * cost cell is empty too, which keeps a real expense called "Total …" safe.
 */
const TOTAL_ROW_LABELS = [
  "total balance",
  "solde total",
  "saldo total",
  "saldo totale",
  "gesamtsaldo",
  "totale saldo",
  "totaalsaldo",
  "balance",
  "total",
  "solde",
  "saldo",
];

function isTotalRowLabel(description: string): boolean {
  const normalized = normalizeLabel(description);
  return TOTAL_ROW_LABELS.some((label) => normalized.startsWith(label));
}

function parseDecimalCell(value: string): Decimal | null {
  const trimmed = value.trim();
  if (trimmed === "" || trimmed === "-") return null;
  // Accept "1,234.56" and "1.234,56"; reject anything else.
  let normalized = trimmed.replace(/\s/g, "");
  const lastComma = normalized.lastIndexOf(",");
  const lastDot = normalized.lastIndexOf(".");
  if (lastComma > lastDot) {
    normalized = normalized.replace(/\./g, "").replace(",", ".");
  } else {
    normalized = normalized.replace(/,/g, "");
  }
  if (!/^-?\d+(\.\d+)?$/.test(normalized)) return null;
  try {
    return new Decimal(normalized);
  } catch {
    return null;
  }
}

/** Converts a major-unit decimal into integer minor units for a currency. */
function toMinorUnits(value: Decimal, currency: string): string {
  const exponent = currencyExponent(currency);
  return value
    .times(new Decimal(10).pow(exponent))
    .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN)
    .toFixed(0);
}

/**
 * Picks the field delimiter from the header line.
 *
 * Splitwise exports from locales that use a decimal comma are semicolon
 * separated. Guessing from the header rather than the whole file avoids being
 * confused by commas inside quoted descriptions.
 */
function detectDelimiter(content: string): string {
  const firstLine = content.split(/\r?\n/, 1)[0] ?? "";
  const semicolons = (firstLine.match(/;/g) ?? []).length;
  const commas = (firstLine.match(/,/g) ?? []).length;
  const tabs = (firstLine.match(/\t/g) ?? []).length;
  if (semicolons > commas && semicolons >= tabs) return ";";
  if (tabs > commas && tabs > semicolons) return "\t";
  return ",";
}

/** Which of the two numbers before the year is the day. */
type DateOrder = "dayFirst" | "monthFirst";

/**
 * Splitwise writes ISO dates. A spreadsheet that opened the export and saved it
 * writes them the way its own country does: `03/07/2026` is the third of July
 * in France and the seventh of March in the United States.
 */
const SLASHED = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
/** Switzerland, Germany and others, who all put the day first. */
const DOTTED = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/;

/**
 * The date as `YYYY-MM-DD`, or null where it is not a day.
 *
 * Checked against the calendar and not only for its shape: `2024-02-30` looks
 * right and is not a day. PostgreSQL would refuse it at commit.
 */
function calendarDate(year: string, month: string, day: string): string | null {
  const date = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  return isCalendarDate(date) ? date : null;
}

/** Both readings of a slashed date, the impossible ones left null. */
function slashedReadings(
  value: string,
): Record<DateOrder, string | null> | null {
  const match = SLASHED.exec(value.trim());
  if (!match) return null;
  const [, first, second, year] = match;
  return {
    dayFirst: calendarDate(year, second, first),
    monthFirst: calendarDate(year, first, second),
  };
}

/**
 * The order one file writes its dates in, told by those that can only be read
 * one way. Null where there is none, or where they disagree.
 *
 * A file is written by one program on one computer, so `14/07/2026` further
 * down says what `03/07/2026` means. Each used to be read alone, with the
 * month first when in doubt, which put half of July in July and the other half
 * across the year.
 */
function dateOrderOf(values: readonly string[]): DateOrder | null {
  const orders = new Set<DateOrder>();
  for (const value of values) {
    const readings = slashedReadings(value);
    if (!readings) continue;
    if (readings.dayFirst && !readings.monthFirst) orders.add("dayFirst");
    if (readings.monthFirst && !readings.dayFirst) orders.add("monthFirst");
  }
  return orders.size === 1 ? [...orders][0] : null;
}

/** The row's date as `YYYY-MM-DD`, or what to say about leaving it out. */
function readDate(
  value: string,
  order: DateOrder | null,
): { date: string } | { warning: Omit<ImportWarning, "rowNumber"> } {
  const trimmed = value.trim();
  const unrecognised: { warning: Omit<ImportWarning, "rowNumber"> } = {
    warning: {
      code: "date",
      message: "Skipped a row with an unrecognised date",
      detail: value.slice(0, 60),
    },
  };

  const readings = slashedReadings(trimmed);
  if (readings) {
    const { dayFirst, monthFirst } = readings;
    if (dayFirst && monthFirst && dayFirst !== monthFirst) {
      if (order) return { date: readings[order]! };
      return {
        warning: {
          code: "dateTwoWays",
          params: { value: trimmed, dayFirst, monthFirst },
          message: "Skipped a row whose date can be read two ways",
          detail: `${trimmed}, write it as ${dayFirst} or ${monthFirst}`,
        },
      };
    }
    const date = dayFirst ?? monthFirst;
    return date ? { date } : unrecognised;
  }

  const dotted = DOTTED.exec(trimmed);
  if (dotted) {
    const [, day, month, year] = dotted;
    const date = calendarDate(year, month, day);
    return date ? { date } : unrecognised;
  }

  return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) && isCalendarDate(trimmed)
    ? { date: trimmed }
    : unrecognised;
}

/** Money one person handed another, in major units. */
interface Transfer {
  readonly from: string;
  readonly to: string;
  readonly amount: Decimal;
}

/**
 * The repayments a row's nets describe: one for each pair, until every net on
 * the row is covered.
 *
 * The positive net is the person who handed the money over. Splitwise stores a
 * payment as an expense the payer paid in full and the recipient owes in full,
 * so the net is paid − owed as on every other row. It is also the only reading
 * under which the file's own "Total balance" row comes out: in the trip-group
 * fixture, Ada's expenses leave her on +81.67, the payment row gives her −25,
 * and the file ends her on +56.67 — so she received it. Taking the negative
 * net for the payer, as this once did, reversed every repayment and put both
 * people out by twice its amount; splitwise-fixtures.test.ts now holds every
 * fixture to that row.
 *
 * A payment between two people comes back as a single transfer. One that names
 * more — a "Settle all balances" across a group of four — gives each person's
 * net and nothing else, so which of them paid whom is not in the file. Any
 * pairing that covers every net leaves each balance exactly where Splitwise
 * had it; this one walks the payers and the recipients in column order. Taking
 * only the first positive and the first negative, as this once did, recorded
 * one payment of the wrong size and left everyone else's share of the row out.
 *
 * Null when the nets do not add up to zero, which no set of payments can
 * reproduce. `lessThan(0)` rather than `isNegative()`, which is true of −0 too.
 */
function pairTransfers(nets: ReadonlyMap<string, Decimal>): Transfer[] | null {
  const total = [...nets.values()].reduce(
    (sum, value) => sum.plus(value),
    new Decimal(0),
  );
  if (!total.isZero()) return null;

  const payers = [...nets]
    .filter(([, value]) => value.greaterThan(0))
    .map(([name, value]) => ({ name, left: value }));
  const recipients = [...nets]
    .filter(([, value]) => value.lessThan(0))
    .map(([name, value]) => ({ name, left: value.negated() }));

  const transfers: Transfer[] = [];
  let payer = 0;
  let recipient = 0;
  while (payer < payers.length && recipient < recipients.length) {
    const amount = Decimal.min(payers[payer].left, recipients[recipient].left);
    transfers.push({
      from: payers[payer].name,
      to: recipients[recipient].name,
      amount,
    });
    payers[payer].left = payers[payer].left.minus(amount);
    recipients[recipient].left = recipients[recipient].left.minus(amount);
    if (payers[payer].left.isZero()) payer += 1;
    if (recipients[recipient].left.isZero()) recipient += 1;
  }
  return transfers;
}

/**
 * Whether a description reads "<payer> paid <recipient>", naming the two people
 * the row moves money between, in that order and spelled as their columns are.
 *
 * That is how Splitwise describes a payment in its export. A name that is not
 * a column, or the two the other way round, is somebody's own description of
 * something else and proves nothing.
 */
function describesTransfer(description: string, transfer: Transfer): boolean {
  return (
    normalizeLabel(description) ===
    normalizeLabel(`${transfer.from} paid ${transfer.to}`)
  );
}

export const splitwiseCsvAdapter: ImportAdapter = {
  format: "splitwise_csv",

  detect(content: string, fileName: string): boolean {
    if (!fileName.toLowerCase().endsWith(".csv")) return false;
    // Match whole header cells rather than substrings of the line: "Coût" only
    // counts as a cost column, never as part of some unrelated word.
    const firstLine = content.split(/\r?\n/, 1)[0] ?? "";
    const cells = firstLine
      .split(detectDelimiter(content))
      .map((cell) =>
        normalizeLabel(cell.replace(/^\ufeff/, "").replace(/"/g, "")),
      );
    return (
      cells.some((cell) => DATE_HEADERS.includes(cell)) &&
      cells.some((cell) => COST_HEADERS.includes(cell))
    );
  },

  parse(content: string): ParsedImport {
    let records: string[][];
    try {
      records = parse(content, {
        bom: true,
        skip_empty_lines: true,
        relax_column_count: true,
        trim: true,
        delimiter: detectDelimiter(content),
      }) as string[][];
    } catch {
      throw new ImportParseError(
        "That file could not be read as CSV.",
        "importNotCsv",
      );
    }

    if (records.length === 0) {
      throw new ImportParseError("The file is empty.", "importEmpty");
    }

    const headers = records[0].map((header) => header.trim());
    const dateIndex = findHeader(headers, DATE_HEADERS);
    const descriptionIndex = findHeader(headers, DESCRIPTION_HEADERS);
    const costIndex = findHeader(headers, COST_HEADERS);
    const currencyIndex = findHeader(headers, CURRENCY_HEADERS);
    const categoryIndex = findHeader(headers, CATEGORY_HEADERS);

    const missing: string[] = [];
    if (dateIndex === -1) missing.push("Date");
    if (descriptionIndex === -1) missing.push("Description");
    if (costIndex === -1) missing.push("Cost");
    if (missing.length > 0) {
      throw new ImportParseError(
        `This does not look like a Splitwise export: missing the ${missing.join(", ")} column(s).`,
        "importColumnsMissing",
        {
          missing: missing.join(", "),
          found: headers.join(", ").slice(0, 300),
        },
      );
    }

    // Whatever is not a known column, and not blank, is a person.
    const structuralIndexes = new Set(
      [
        dateIndex,
        descriptionIndex,
        costIndex,
        currencyIndex,
        categoryIndex,
      ].filter((index) => index !== -1),
    );
    const personColumns: { index: number; name: string }[] = [];
    headers.forEach((header, index) => {
      if (structuralIndexes.has(index)) return;
      const name = header.trim();
      if (name === "" || IGNORED_HEADERS.includes(normalizeLabel(name))) return;
      personColumns.push({ index, name });
    });

    if (personColumns.length === 0) {
      throw new ImportParseError(
        "No participant columns were found in the export.",
        "importNoPeople",
        { found: headers.join(", ").slice(0, 300) },
      );
    }

    const warnings: ImportWarning[] = [];
    const rows: { rowNumber: number; row: StagedRow }[] = [];
    const currencies = new Set<string>();
    const dateOrder = dateOrderOf(
      records.slice(1).map((record) => record[dateIndex] ?? ""),
    );

    for (let index = 1; index < records.length; index += 1) {
      const record = records[index];
      // Header row is 1; data starts at 2, matching what a spreadsheet shows.
      const rowNumber = index + 1;
      const description = (record[descriptionIndex] ?? "").trim();
      const costCell = (record[costIndex] ?? "").trim();

      // The export ends with a balance summary; it is not a transaction.
      if (
        (record[dateIndex] ?? "").trim() === "" ||
        (costCell === "" && isTotalRowLabel(description))
      ) {
        continue;
      }

      const read = readDate(record[dateIndex] ?? "", dateOrder);
      if ("warning" in read) {
        warnings.push({ rowNumber, ...read.warning });
        continue;
      }
      const { date } = read;

      const currency = (
        currencyIndex === -1 ? "" : (record[currencyIndex] ?? "")
      )
        .trim()
        .toUpperCase();
      if (currency === "" || !isSupportedCurrency(currency)) {
        warnings.push({
          rowNumber,
          code: "currency",
          params: { currency: currency || "–" },
          message: `Skipped a row with an unsupported currency`,
          detail: currency || "(blank)",
        });
        continue;
      }
      currencies.add(currency);

      const cost = parseDecimalCell(costCell);
      if (!cost) {
        warnings.push({
          rowNumber,
          code: "amount",
          message: "Skipped a row with an unreadable amount",
          detail: costCell.slice(0, 60),
        });
        continue;
      }

      // Each person column holds their signed net for the row.
      const nets = new Map<string, Decimal>();
      let unreadable = false;
      for (const column of personColumns) {
        const cell = record[column.index] ?? "";
        const value =
          cell.trim() === "" ? new Decimal(0) : parseDecimalCell(cell);
        if (value === null) {
          unreadable = true;
          break;
        }
        nets.set(column.name, value);
      }
      if (unreadable) {
        warnings.push({
          rowNumber,
          code: "people",
          message: "Skipped a row with an unreadable participant amount",
        });
        continue;
      }

      const category =
        categoryIndex === -1
          ? null
          : (record[categoryIndex] ?? "").trim() || null;
      const readAsExpense = () =>
        readExpense({
          description,
          category,
          date,
          cost,
          currency,
          nets,
          people: personColumns.map((column) => column.name),
        });

      // A row is a repayment on either of two kinds of evidence. The first is
      // what the importer always went by: Splitwise's own word for one in the
      // description, or a cost of zero — nothing was spent, so there is no
      // expense to record — and a row like that is a repayment whatever its
      // nets say. The second is how a payment recorded in Splitwise is
      // actually exported: "Bob paid Carol" under the Payment category, with a
      // cost. That only counts when the nets agree, moving one amount from one
      // person to one other, because a Payment row that splits a cost between
      // three people is an expense somebody filed oddly, and imported as one
      // it still leaves every balance right.
      const transfers = pairTransfers(nets);
      const labelled =
        SETTLEMENT_DESCRIPTIONS.has(description.toLowerCase()) || cost.isZero();
      const lookalike =
        transfers?.length === 1 &&
        (PAYMENT_CATEGORIES.has(normalizeLabel(category ?? "")) ||
          describesTransfer(description, transfers[0]));

      if (labelled || lookalike) {
        if (transfers === null || transfers.length === 0) {
          warnings.push({
            rowNumber,
            code: transfers === null ? "unbalanced" : "paymentPeople",
            message:
              transfers === null
                ? "Skipped a payment row where what was paid and what was received differ"
                : "Skipped a payment row that names no payer or recipient",
          });
          continue;
        }
        if (transfers.length > 1) {
          const exponent = currencyExponent(currency);
          warnings.push({
            rowNumber,
            code: "paymentPairs",
            message:
              "Recorded a payment between more than two people as one payment for each pair",
            detail: transfers
              .map(
                (transfer) =>
                  `${transfer.from} to ${transfer.to} ${transfer.amount.toFixed(exponent)}`,
              )
              .join(", ")
              .slice(0, 200),
          });
        }
        // Until the importer looked past the description, a lookalike came in
        // as an expense, under an expense's fingerprint. A group imported then
        // still holds it, and the commit step has to know it by that
        // fingerprint too, or importing the file again writes the payment a
        // second time beside it.
        const formerlyReadAs = labelled ? undefined : readAsExpense().row;
        for (const transfer of transfers) {
          rows.push({
            rowNumber,
            row: {
              kind: "settlement",
              date,
              amount: toMinorUnits(transfer.amount, currency),
              currency,
              fromSourceName: transfer.from,
              toSourceName: transfer.to,
              notes: description || null,
              ...(formerlyReadAs ? { formerlyReadAs } : {}),
            },
          });
        }
        continue;
      }

      const expense = readAsExpense();
      if (expense.warning) {
        warnings.push({ rowNumber, ...expense.warning });
      }
      rows.push({ rowNumber, row: expense.row });
    }

    const participants: StagedParticipant[] = personColumns.map((column) => ({
      sourceName: column.name,
    }));

    return {
      format: "splitwise_csv",
      rows,
      participants,
      currencies: [...currencies].sort(),
      warnings,
      detected: {
        headers,
        personColumns: personColumns.map((column) => column.name),
        rowCount: rows.length,
      },
    };
  },
};

/**
 * A row read as an expense: who paid and who owes, rebuilt from the nets.
 *
 * Also what the importer once made of a payment it did not recognise, which is
 * why a recognised one keeps a copy of it: the fingerprint of this reading is
 * what a group imported back then holds for that line.
 */
function readExpense(input: {
  readonly description: string;
  readonly category: string | null;
  readonly date: string;
  readonly cost: Decimal;
  readonly currency: string;
  readonly nets: ReadonlyMap<string, Decimal>;
  /** Every person column, for the equal split of a row where nobody owes. */
  readonly people: readonly string[];
}): {
  row: StagedExpense;
  warning: Omit<ImportWarning, "rowNumber"> | null;
} {
  const { description, category, date, cost, currency, nets, people } = input;

  // A negative cost is money that came back: a refund. Balancia records that
  // as income rather than as a negative expense, which the database refuses —
  // and income is the same row read from the other side. So the cost and every
  // net are flipped, the row is rebuilt like any expense, and it is marked
  // `in`; the balance engine flips it back, and everyone ends exactly where the
  // export's own columns put them.
  const refund = cost.isNegative();
  const spent = refund ? cost.negated() : cost;
  const netOf = refund
    ? new Map([...nets].map(([name, net]) => [name, net.negated()]))
    : nets;
  const filing = refund
    ? { direction: "in" as const, category: REFUND_CATEGORY }
    : { category };

  // For an expense: owed share = paid − net, and paid is only non-zero for
  // the people who actually put money in. Splitwise gives us the net, so
  // reconstruct shares as (equal-cost split implied by the net) — concretely,
  // share = paid − net where the positives are the payers' surplus.
  const payers: StagedShare[] = [];
  const shares: StagedShare[] = [];

  // Everyone's share is their cost contribution: cost is distributed such
  // that share_i = paid_i − net_i. We know net_i; we recover paid_i by
  // assigning the total cost to those with positive net proportionally to
  // their surplus, which is exactly how Splitwise's export encodes it.
  const positiveSum = [...netOf.values()]
    .filter((value) => value.greaterThan(0))
    .reduce((sum, value) => sum.plus(value), new Decimal(0));

  if (positiveSum.isZero()) {
    // Every net is zero, so each person paid exactly their own share. The
    // export records no split, but any split where paid equals owed has the
    // same (nil) effect on the balances — so keep the expense rather than
    // losing it, split evenly, and say so in the preview.
    const evenShare = spent.dividedBy(people.length);
    const even = people.map((name) => ({
      sourceName: name,
      amount: toMinorUnits(evenShare, currency),
    }));
    const total = BigInt(toMinorUnits(spent, currency));
    const settled = balanceToTotal(even, total);

    return {
      row: {
        kind: "expense",
        description: description || "Imported expense",
        ...filing,
        date,
        amount: total.toString(),
        currency,
        payers: settled,
        shares: settled,
      },
      warning: {
        code: "equalSplit",
        message:
          "Imported with an equal split: the export shows nobody owing anything on this row, so it records no payer",
        detail: description.slice(0, 60),
      },
    };
  }

  for (const [name, net] of netOf) {
    const paid = net.greaterThan(0)
      ? spent.times(net).dividedBy(positiveSum)
      : new Decimal(0);
    const share = paid.minus(net);
    if (paid.greaterThan(0)) {
      payers.push({
        sourceName: name,
        amount: toMinorUnits(paid, currency),
      });
    }
    if (!share.isZero()) {
      shares.push({
        sourceName: name,
        amount: toMinorUnits(share, currency),
      });
    }
  }

  // Rounding can leave the parts a minor unit off the total; nudge the
  // largest share so the expense is internally consistent.
  const totalMinor = BigInt(toMinorUnits(spent, currency));
  const balanced = balanceToTotal(shares, totalMinor);
  const balancedPayers = balanceToTotal(payers, totalMinor);

  return {
    row: {
      kind: "expense",
      description: description || "Imported expense",
      ...filing,
      date,
      amount: totalMinor.toString(),
      currency,
      payers: balancedPayers,
      shares: balanced,
    },
    warning: null,
  };
}

/** Adjusts the largest entry so the parts sum exactly to `total`. */
function balanceToTotal(
  entries: readonly StagedShare[],
  total: bigint,
): StagedShare[] {
  if (entries.length === 0) return [];
  const values = entries.map((entry) => BigInt(entry.amount));
  const sum = values.reduce((accumulator, value) => accumulator + value, 0n);
  const difference = total - sum;
  if (difference === 0n) {
    return entries.map((entry, index) => ({
      sourceName: entry.sourceName,
      amount: values[index].toString(),
    }));
  }

  let targetIndex = 0;
  let largest = -1n;
  values.forEach((value, index) => {
    const magnitude = value < 0n ? -value : value;
    if (magnitude > largest) {
      largest = magnitude;
      targetIndex = index;
    }
  });
  values[targetIndex] += difference;

  return entries.map((entry, index) => ({
    sourceName: entry.sourceName,
    amount: values[index].toString(),
  }));
}
