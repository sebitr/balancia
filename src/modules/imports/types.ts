/**
 * Staging model for imports.
 *
 * Every source format is normalized into these shapes before anything touches
 * the domain. Adapters produce staged rows; the commit step turns staged rows
 * into expenses and settlements. Nothing about a source's file layout leaks
 * past this boundary — not Splitwise's, and not Balancia's own export.
 */

import type { EntryDirection } from "@/modules/expenses/direction";

export type ImportSourceFormat =
  "splitwise_csv" | "splitwise_json" | "spliit_json" | "balancia_json";

export interface StagedParticipant {
  /** Name exactly as it appeared in the source. */
  readonly sourceName: string;
  readonly email?: string | null;
}

export interface StagedShare {
  readonly sourceName: string;
  /** Minor units, as a decimal string. Positive = owes this much. */
  readonly amount: string;
}

export interface StagedExpense {
  readonly kind: "expense";
  /**
   * Which way the money went. A Balancia backup carries one, and a Splitwise
   * row with a negative cost — a refund — is read as `in`. Absent means `out`,
   * which is what every other row records and what an entry written before
   * income existed was.
   */
  readonly direction?: EntryDirection;
  readonly description: string;
  readonly category?: string | null;
  /**
   * Only a Balancia backup carries one — no other source has a second level.
   * Kept only when it belongs to the category the row resolves to.
   */
  readonly subcategory?: string | null;
  readonly notes?: string | null;
  /** YYYY-MM-DD. */
  readonly date: string;
  /** Total in minor units, as a decimal string. */
  readonly amount: string;
  readonly currency: string;
  /** Who paid, and how much. Several payers are supported. */
  readonly payers: readonly StagedShare[];
  /** Who owes what. Must sum to `amount`. */
  readonly shares: readonly StagedShare[];
}

export interface StagedSettlement {
  readonly kind: "settlement";
  readonly date: string;
  readonly amount: string;
  readonly currency: string;
  readonly fromSourceName: string;
  readonly toSourceName: string;
  readonly notes?: string | null;
  /**
   * The expense an earlier version of the importer made of the same line.
   *
   * The Splitwise CSV importer once recognised a repayment only by a
   * description like "Payment" or a cost of zero, and took the way Splitwise
   * actually exports one — "Bob paid Carol", under the Payment category — for
   * an expense. A group imported then holds that expense under an expense's
   * fingerprint, which the payment read from the same line does not share.
   * The commit step treats either fingerprint as already imported; without
   * this, importing the file again would write the payment beside the expense
   * and count it twice.
   *
   * Only ever looked up, never written: a line imported for the first time is
   * stored under its own fingerprint alone.
   */
  readonly formerlyReadAs?: StagedExpense;
}

export type StagedRow = StagedExpense | StagedSettlement;

/**
 * What a preview can say about a file, each a key under
 * `importWizard.warnings`. The sources share them: a reader is told what
 * is wrong with a line, not which reader of ours found it.
 */
export const IMPORT_WARNING_CODES = [
  "unreadable",
  "date",
  "dateTwoWays",
  "currency",
  "amount",
  "tooLarge",
  "people",
  "nobody",
  "negative",
  "mixedSigns",
  "unbalanced",
  "paymentPeople",
  "paymentSelf",
  "paymentPairs",
  "equalSplit",
  "numberedNames",
  "longName",
  "shortened",
  "recurring",
  "receipts",
  "converted",
  "precision",
  "splitUnknown",
  "spliitRounding",
  "spliitConverted",
  "spliitRecurring",
] as const;

export type ImportWarningCode = (typeof IMPORT_WARNING_CODES)[number];

export interface ImportWarning {
  readonly rowNumber: number | null;
  readonly code: ImportWarningCode;
  /** What the sentence for `code` names. */
  readonly params?: Readonly<Record<string, string | number>>;
  /** The same in English, for the stored run and the log. */
  readonly message: string;
  /** Non-blocking detail, e.g. the raw line that could not be parsed. */
  readonly detail?: string;
}

export interface ParsedImport {
  readonly format: ImportSourceFormat;
  readonly rows: readonly { rowNumber: number; row: StagedRow }[];
  readonly participants: readonly StagedParticipant[];
  readonly currencies: readonly string[];
  readonly warnings: readonly ImportWarning[];
  /** Headers or structural facts worth showing in the preview. */
  readonly detected: Record<string, unknown>;
}

export class ImportParseError extends Error {
  constructor(
    message: string,
    /** A key under `serverErrors`, where the refusal has been translated. */
    readonly code: string,
    /** What that sentence names, such as the columns the file does have. */
    readonly params?: Readonly<Record<string, string | number>>,
  ) {
    super(message);
    this.name = "ImportParseError";
  }
}

export interface ImportAdapter {
  readonly format: ImportSourceFormat;
  /** Cheap check used to pick an adapter for an uploaded file. */
  detect(content: string, fileName: string): boolean;
  parse(content: string): ParsedImport;
}
