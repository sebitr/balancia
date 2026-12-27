import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Every surface that opens moves the way its kind does, and says it in one
 * class.
 *
 * Written out at each one, in `animate-in` and `zoom-in-95` and a duration,
 * they had drifted to six durations and three curves, and none of them could
 * be told to hold still for the keyboard. The other half is in `globals.css`,
 * where a class that is missing from either "hold still" list would be the one
 * surface that ignores a reader who asked for no motion, or, worse, the one
 * Base UI never unmounts.
 */
const SURFACES = {
  "alert-dialog.tsx": ["motion-backdrop", "motion-dialog"],
  "dialog.tsx": ["motion-backdrop", "motion-dialog"],
  "dialog-size.ts": ["lg:motion-desk-dialog"],
  "dropdown-menu.tsx": ["motion-popup"],
  "popover.tsx": ["motion-popup"],
  "select.tsx": ["motion-popup"],
  "sheet.tsx": ["motion-backdrop", "motion-sheet"],
  "tooltip.tsx": ["motion-tooltip"],
} as const;

const read = (file: string) =>
  readFileSync(new URL(file, import.meta.url), "utf8");
const css = read("../../app/globals.css");

/** From an opening to the closing brace at the same depth. */
function block(from: string): string {
  const start = css.indexOf(from);
  expect(start, `${from} not found`).toBeGreaterThan(-1);
  let depth = 0;
  for (let at = css.indexOf("{", start); at < css.length; at += 1) {
    if (css[at] === "{") depth += 1;
    if (css[at] === "}") depth -= 1;
    if (depth === 0) return css.slice(start, at);
  }
  throw new Error(`${from} never closes`);
}

describe("every surface that opens", () => {
  it.each(Object.entries(SURFACES))("%s moves by its class", (file, moves) => {
    for (const move of moves) expect(read(`./${file}`)).toContain(move);
  });

  it("is never animated by hand in the shared components", () => {
    const files = readdirSync(new URL(".", import.meta.url)).filter(
      (file) => /\.tsx?$/.test(file) && !file.includes(".test."),
    );
    for (const file of files) {
      expect(read(`./${file}`), file).not.toMatch(
        /data-(open|closed):(animate|fade|zoom|slide)-/,
      );
    }
  });

  it("holds still for the keyboard and for reduced motion", () => {
    const keyboard = block(
      ':root[data-input="keyboard"]\n  :is(\n    .motion-popup',
    );
    const reduced = css.slice(
      css.lastIndexOf("@media (prefers-reduced-motion: reduce)"),
    );
    // `motion-desk-dialog` only ever rides on `motion-sheet`.
    const moves = new Set(Object.values(SURFACES).flat());
    moves.delete("lg:motion-desk-dialog");
    for (const move of moves) {
      expect(keyboard, move).toContain(`.${move}`);
      expect(reduced, move).toContain(`.${move}`);
    }
    // Cut, never removed: Base UI unmounts a surface when its animation ends.
    expect(keyboard).toContain("animation-duration: 1ms");
  });

  /** Not a surface, but it opens, and there is one way for that too. */
  it("opens a section of the page by its class, and as still", () => {
    expect(read("./collapse.tsx")).toContain("motion-collapse");
    const keyboard = block(':root[data-input="keyboard"]\n  :is(.motion-press');
    const reduced = block("  .motion-press,\n  .motion-settle,\n");
    for (const rules of [keyboard, reduced]) {
      expect(rules).toContain(".motion-collapse,");
      expect(rules).toContain(".motion-collapse > *");
      // A transition cut to nothing is one `collapse.tsx` does not wait for.
      expect(rules).toContain("transition-duration: 0s");
    }
  });

  it("leaves a placeholder plain for a reader who asked for no motion", () => {
    const reduced = css.slice(
      css.lastIndexOf("@media (prefers-reduced-motion: reduce)"),
    );
    expect(reduced).toMatch(/\.motion-shimmer::after \{\s*content: none;/);
  });
});
