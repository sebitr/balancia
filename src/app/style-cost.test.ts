import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Two ways a line of `globals.css` makes everything that moves cost more, and
 * neither shows on the screen that line is about.
 */
const css = readFileSync(
  path.join(process.cwd(), "src/app/globals.css"),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//g, "");

describe("what a stylesheet costs while something moves", () => {
  /*
   * An animation run from script writes inline styles, on every frame. One
   * selector that reads `style`, and each of those writes sends the browser
   * back to ask whether it matches now. Inside a `:has()` on the root that was
   * more than half of the style work of folding the desktop menu.
   */
  it("selects nothing by its inline style", () => {
    expect(css.match(/\[\s*style\b[^\]]*\]/g) ?? []).toEqual([]);
  });

  /*
   * A variable everything inherits is worked out again for everything when it
   * changes. This one changes at the press that folds the menu, on the box
   * around the whole page.
   */
  it("hands the menu's width to what stands beside it, and not to the page", () => {
    expect(css).toMatch(/@property --app-sidebar-w\s*\{[^}]*inherits:\s*false/);
  });
});
