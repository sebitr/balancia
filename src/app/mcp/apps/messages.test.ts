import { IntlMessageFormat } from "intl-messageformat";
import { describe, expect, it } from "vitest";
import { LOCALES, negotiateLocale } from "@/i18n/locales";
import { BALANCES_HTML, ENTRY_HTML, OVERVIEW_HTML } from "./html";
import {
  FORMAT_SCRIPT,
  keyOf,
  lookup,
  VIEW_MESSAGE_TABLES,
  viewMessages,
} from "./messages";

/**
 * The views' words: every key they ask for is in every shipped catalogue, and
 * the little formatter they carry reads each message exactly as
 * `intl-messageformat` — which is what `next-intl` formats the app with —
 * reads it, in every language.
 */

type Part = string | { arg: string; value: string };

const { icuParts, chooseLanguage } = new Function(
  `${FORMAT_SCRIPT}\nreturn { icuParts: icuParts, chooseLanguage: chooseLanguage };`,
)() as {
  icuParts: (
    message: string,
    values: Record<string, unknown>,
    language: string,
    numberLocale: string,
  ) => Part[];
  chooseLanguage: (tag: unknown, shipped: string[]) => string;
};

const joined = (parts: Part[]) =>
  parts.map((part) => (typeof part === "string" ? part : part.value)).join("");

const TABLES = Object.entries(VIEW_MESSAGE_TABLES);

describe("the views' messages", () => {
  it.each(TABLES)(
    "%s: every key is translated in every shipped catalogue",
    (_view, table) => {
      // Looked up in each catalogue itself, never through the fallback to
      // English the build applies: a key missing from fr.json must fail here.
      const missing = LOCALES.flatMap((locale) =>
        Object.values(table)
          .map(keyOf)
          .filter((key) => lookup(locale, key) === undefined)
          .map((key) => `${locale}: ${key}`),
      );
      expect(missing).toEqual([]);
    },
  );

  it.each(TABLES)(
    "%s: no message carries markup the view would have to build",
    (_view, table) => {
      for (const [locale, messages] of Object.entries(viewMessages(table))) {
        for (const [id, message] of Object.entries(messages)) {
          expect(message, `${locale}: ${id}`).not.toMatch(/<\/?[a-z]/i);
        }
      }
    },
  );

  const VALUES = {
    name: "Ada",
    from: "Ben",
    to: "Clémence",
    group: "Flat",
    currency: "EUR",
    amount: "€90.00",
  };

  it.each(TABLES)(
    "%s: is formatted as intl-messageformat formats it, plurals included",
    (_view, table) => {
      for (const [locale, messages] of Object.entries(viewMessages(table))) {
        for (const [id, message] of Object.entries(messages)) {
          for (const count of [0, 1, 2, 5, 1000]) {
            const values = { ...VALUES, count };
            expect(
              joined(icuParts(message, values, locale, locale)),
              `${locale}: ${id} (${count})`,
            ).toBe(
              String(new IntlMessageFormat(message, locale).format(values)),
            );
          }
        }
      }
    },
  );

  it("hands back a name as an argument of its own, never folded into text", () => {
    expect(
      icuParts("{from} pays {to} back", { from: "<b>", to: "Ada" }, "en", "en"),
    ).toEqual([
      { arg: "from", value: "<b>" },
      " pays ",
      { arg: "to", value: "Ada" },
      " back",
    ]);
  });

  it("chooses the language the way Accept-Language is matched", () => {
    const shipped = [...LOCALES];
    for (const tag of [
      "fr",
      "fr-FR",
      "fr-CH",
      "FR-ca",
      "de-AT",
      "de",
      "en-GB",
      "ja-JP",
      "qa",
      "",
    ]) {
      expect(chooseLanguage(tag, shipped), tag).toBe(negotiateLocale(tag));
    }
    expect(chooseLanguage(undefined, shipped)).toBe("en");
  });

  it.each([
    ["balances", BALANCES_HTML],
    ["entry", ENTRY_HTML],
    ["overview", OVERVIEW_HTML],
  ])("%s embeds its words for every shipped language", (_view, html) => {
    const embedded = /var MESSAGES = (\{.*\});/.exec(html)?.[1];
    expect(embedded).toBeDefined();
    expect(Object.keys(JSON.parse(embedded!))).toEqual([...LOCALES]);
  });
});
