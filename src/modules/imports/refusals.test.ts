import { describe, expect, it } from "vitest";
import en from "../../../messages/en.json";
import fr from "../../../messages/fr.json";
import de from "../../../messages/de.json";
import { balanciaJsonAdapter } from "./balancia-json";
import { splitwiseCsvAdapter } from "./splitwise-csv";
import { splitwiseJsonAdapter } from "./splitwise-json";
import {
  IMPORT_WARNING_CODES,
  ImportParseError,
  type ImportAdapter,
} from "./types";

/**
 * What an import says about a file, in the reader's language.
 *
 * Both used to be English sentences sent to every reader, and the half of a
 * refusal that says what to do about it — the columns the file does have, the
 * version it was written by — was never sent at all.
 */

const CATALOGUES = { en, fr, de };

function refusalOf(adapter: ImportAdapter, content: string): ImportParseError {
  try {
    adapter.parse(content);
  } catch (error) {
    if (error instanceof ImportParseError) return error;
    throw error;
  }
  throw new Error("expected the file to be refused");
}

describe("what an import says about a file", () => {
  it.each(Object.entries(CATALOGUES))(
    "has every warning in %s",
    (_locale, catalogue) => {
      const written = catalogue.importWizard.warnings as Record<string, string>;
      expect(
        IMPORT_WARNING_CODES.filter((code) => !written[code]?.trim()),
      ).toEqual([]);
    },
  );

  it.each([
    [splitwiseCsvAdapter, "", {}],
    [
      splitwiseCsvAdapter,
      "Name,Total\nAda,10\n",
      { missing: "Date, Description, Cost", found: "Name, Total" },
    ],
    [
      splitwiseCsvAdapter,
      "Date,Description,Category,Cost,Currency\n",
      { found: "Date, Description, Category, Cost, Currency" },
    ],
    [splitwiseJsonAdapter, "{", {}],
    [splitwiseJsonAdapter, '{"a":1}', {}],
    [splitwiseJsonAdapter, "[]", {}],
    [balanciaJsonAdapter, "{", {}],
    [balanciaJsonAdapter, '{"expenses":[]}', {}],
    [
      balanciaJsonAdapter,
      '{"balancia":{"exportVersion":99}}',
      { found: 99, supported: expect.any(Number) },
    ],
    [balanciaJsonAdapter, '{"balancia":{"exportVersion":1}}', {}],
  ] as const)(
    "refuses %o %j in words every language has",
    (adapter, content, params) => {
      const refusal = refusalOf(adapter, content);
      expect(refusal.params ?? {}).toEqual(params);
      for (const catalogue of Object.values(CATALOGUES)) {
        const sentence = (catalogue.serverErrors as Record<string, string>)[
          refusal.code ?? ""
        ];
        expect(sentence, refusal.message).toBeTruthy();
        for (const name of Object.keys(params)) {
          expect(sentence).toContain(`{${name}}`);
        }
      }
    },
  );
});
