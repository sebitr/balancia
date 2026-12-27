import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Capitals are spaced once, in `section-heading.ts`.
 *
 * Each screen had been transcribed from its own drawing, so the same label
 * came in a dozen trackings and three weights. A class string that sets both
 * capitals and a tracking of its own is how that starts again.
 */

const HOME = "src/components/ui/section-heading.ts";

/** Marketing is editorial and keeps its own style. */
const UNCOVERED = ["src/components/marketing", "src/app/page.tsx"];

const EXEMPT: { file: string; why: string }[] = [
  {
    file: "src/components/expenses/transactions-table.tsx",
    why: "column headings, a third style shared by every table",
  },
  {
    file: "src/components/recurring/recurring-table.tsx",
    why: "column headings",
  },
  { file: "src/components/members/people-table.tsx", why: "column headings" },
  { file: "src/components/entries/detail-blocks.tsx", why: "column headings" },
  { file: "src/components/merge/merge-preview.tsx", why: "column headings" },
  {
    file: "src/components/settlements/settle-up-screen.tsx",
    why: "the currency pill in the desk card's corner, which starts at lg",
  },
  {
    file: "src/components/settings/money-formats.tsx",
    why: "the Preview pill, in the accent",
  },
  {
    file: "src/components/layout/app-sidebar.tsx",
    why: "the menu's ink comes from .tide-label, which LABEL would repaint",
  },
  {
    file: "src/components/backup/setup/key-step.tsx",
    why: "a field for a key, not a heading",
  },
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    if (!/\.tsx?$/.test(entry.name) || entry.name.includes(".test.")) return [];
    if (path === HOME) return [];
    if (UNCOVERED.some((prefix) => path.startsWith(prefix))) return [];
    return [path];
  });
}

/** `first-letter:uppercase` capitalises a sentence and is not a label. */
function spacedCapitals(source: string): string[] {
  const stripped = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  return (stripped.match(/"[^"\n]*"|`[^`]*`/g) ?? []).filter((literal) => {
    const classes = literal.slice(1, -1).split(/\s+/);
    return (
      classes.some(
        (name) =>
          /(^|:)uppercase$/.test(name) && !name.startsWith("first-letter:"),
      ) && classes.some((name) => /(^|:)tracking-/.test(name))
    );
  });
}

describe("section headings and labels", () => {
  const found = sourceFiles("src")
    .map((file) => ({
      file,
      literals: spacedCapitals(readFileSync(file, "utf8")),
    }))
    .filter(({ literals }) => literals.length > 0);

  it("spaces capitals nowhere but in section-heading.ts", () => {
    const offenders = found
      .filter(({ file }) => !EXEMPT.some((one) => one.file === file))
      .flatMap(({ file, literals }) =>
        literals.map((literal) => `${file}: ${literal} — use LABEL`),
      );
    expect(offenders).toEqual([]);
  });
});
