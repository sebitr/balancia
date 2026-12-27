import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Red words are written in `--destructive-ink`, never in `--destructive`.
 *
 * The two are one hue at two lightnesses. `--destructive` is a fill — a wash
 * under a button, a border, a ring — and owes what it sits on 3:1. Words owe
 * 4.5:1, and in the dark theme the fill gives them 4.4:1 on a card and 3.6:1
 * on its own wash. The light theme hides it, the two being almost the same red
 * there, which is how some fifty error lines and "Delete account" came to be
 * written in the wrong one.
 *
 * `token-contrast.test.ts` holds the ink to its ratios and cannot see which of
 * the two a component asked for. This reads the components.
 */

/**
 * Glyphs that stand alone: a picture owes its ground 3:1, which the fill has,
 * and nothing is read in it. An icon beside words of its own colour is not
 * one of these — it takes the ink with them.
 */
const EXEMPT: { file: string; token: string; why: string }[] = [
  {
    file: "src/components/ui/sonner.tsx",
    token: "text-destructive",
    why: "the alert glyph in a toast's disc; the toast's words are the foreground",
  },
  {
    file: "src/components/offline/pending-strip.tsx",
    token: "text-destructive",
    why: "the triangle at the head of the strip; its words are muted",
  },
  {
    file: "src/components/payouts/payout-methods-card.tsx",
    token: "hover:text-destructive",
    why: "the bin on a button with no words, under the pointer",
  },
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    if (!/\.(tsx?|css)$/.test(entry.name)) return [];
    if (entry.name.includes(".test.")) return [];
    return [path];
  });
}

/**
 * Every place the fill is asked for as a text colour: the utility, behind any
 * variants and with any opacity (`data-[invalid=true]:text-destructive`,
 * `text-destructive/90`), the token named in brackets, and a plain `color:`.
 *
 * Comments are blanked first, or prose about the class reads as a use of it.
 */
function fillsOnText(source: string): { token: string; line: number }[] {
  const stripped = source
    .replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, " "))
    .replace(/(^|\s)\/\/[^\n]*/g, "$1");
  const uses = [
    /[^\s"'`]*(?<![\w-])text-destructive(?![\w-])[^\s"'`]*/g,
    /[^\s"'`]*(?<![\w-])text-[[(][^\s"'`]*--(?:color-)?destructive(?![\w-])[^\s"'`]*/g,
    /(?<![\w-])color:\s*["'`]?var\(--(?:color-)?destructive\)/g,
  ];
  return uses.flatMap((use) =>
    [...stripped.matchAll(use)].map((match) => ({
      token: match[0],
      line: stripped.slice(0, match.index).split("\n").length,
    })),
  );
}

describe("red text", () => {
  const found = sourceFiles("src").flatMap((file) =>
    fillsOnText(readFileSync(file, "utf8")).map((use) => ({ file, ...use })),
  );
  const isExempt = (use: { file: string; token: string }) =>
    EXEMPT.some((one) => one.file === use.file && one.token === use.token);

  it("is written in the ink, not in the fill", () => {
    expect(
      found
        .filter((use) => !isExempt(use))
        .map(
          ({ file, line, token }) =>
            `${file}:${line} — ${token} is a fill; words take text-destructive-ink`,
        ),
    ).toEqual([]);
  });

  /**
   * A wash is part of what the words are read against, and the ink clears its
   * ratio on /15 at the most; `token-contrast.test.ts` has the numbers. Hover
   * counts: a button is read with the pointer on it.
   */
  it("stands on no wash stronger than /15, under the pointer included", () => {
    const strong = sourceFiles("src").flatMap((file) =>
      [...readFileSync(file, "utf8").matchAll(/"[^"\n]*"|`[^`]*`/g)]
        .filter(([classes]) => classes.includes("text-destructive-ink"))
        .flatMap(([classes]) => [
          ...classes.matchAll(
            /[^\s"`]*(?<![\w-])bg-destructive(?:\/(\d+))?(?![\w/-])/g,
          ),
        ])
        .filter(([, alpha]) => Number(alpha ?? 100) > 15)
        .map(([token]) => `${file} — ${token}`),
    );
    expect(strong).toEqual([]);
  });

  it("has no exemption left over from a glyph that is gone", () => {
    expect(
      EXEMPT.filter(
        (one) =>
          !found.some(
            (use) => use.file === one.file && use.token === one.token,
          ),
      ),
    ).toEqual([]);
  });

  it.each([
    ['"text-sm text-destructive"', 1],
    ['"data-[invalid=true]:text-destructive"', 1],
    ['"*:data-[slot=x]:text-destructive/90"', 1],
    ['"dark:hover:text-destructive!"', 1],
    ['"text-(--destructive) text-[var(--color-destructive)]"', 2],
    ['style={{ color: "var(--destructive)" }}', 1],
    ['"text-destructive-ink bg-destructive/10 border-destructive"', 0],
    ['style={{ backgroundColor: "var(--destructive)" }}', 0],
    ["// text-destructive is a fill\n/* text-destructive */", 0],
  ])("reads %s", (source, uses) => {
    expect(fillsOnText(source)).toHaveLength(uses);
  });
});
