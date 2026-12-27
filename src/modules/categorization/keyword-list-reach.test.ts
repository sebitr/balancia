import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The keyword list stays off the screens that guess nothing.
 *
 * `seeds.ts` is what the classifier reads "Migros" by, and at 29 kB compressed
 * it was one of the largest things every signed-in screen downloaded. None of
 * them guessed anything: the command palette draws a category's icon, the icon
 * map asked this module's `index.ts` whether a code is a category, and the
 * index brings the classifier with it.
 *
 * So a component names the file it wants, `taxonomy` or `confidence` or
 * `normalize`, and only the entry form, which guesses as you type, may import
 * the index. A type is free either way: it does not survive compilation.
 */
const GUESSES = new Set([
  "src/components/entries/add-entry-form.tsx",
  "src/components/expenses/use-category-suggestion.ts",
]);

const IMPORTS_THE_INDEX =
  /^(?:import|export)\s+(?!type\b)[^;]*?from\s+["']@\/modules\/categorization["']/m;

describe("the category keyword list", () => {
  it("is imported by the entry form and no other component", () => {
    const importers = readdirSync("src/components", { recursive: true })
      .map((file) => path.posix.join("src/components", String(file)))
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
      .filter((file) => IMPORTS_THE_INDEX.test(readFileSync(file, "utf8")));
    expect(new Set(importers)).toEqual(GUESSES);
  });
});
