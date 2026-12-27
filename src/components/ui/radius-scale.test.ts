import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * One corner for a card, and every corner on a step.
 *
 * `--radius` is the root and each `rounded-*` step a multiple of it, so the
 * whole product can be re-rounded in one line. A corner written as a length
 * sits that out, and it is how cards came to have eight different corners,
 * from 12px to 22px: each new screen was transcribed from its own drawing.
 *
 * `rounded-2xl` is refused as well. `DESIGN.md` gives a card `xl` and gives
 * `2xl` to nothing, and half the cards wore it, five pixels rounder than the
 * other half beside them.
 *
 * Two things are let through:
 *
 *  - a mark of five pixels or less: a chart bar's top, a checkbox, the corner
 *    a comment points with. Those are drawn, not rounded.
 *  - a `calc()` from a step, which is how a control inside a tray stays
 *    concentric with it.
 *
 * The marketing pages have a scale of their own, per `AGENTS.md`.
 */

/** The largest corner that is still a mark rather than a surface. */
const MARK = 5;

const UNCOVERED = ["src/components/marketing", "src/app/page.tsx"];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (UNCOVERED.some((prefix) => path.startsWith(prefix))) return [];
    if (entry.isDirectory()) return sourceFiles(path);
    if (!entry.name.endsWith(".tsx") || entry.name.includes(".test.")) {
      return [];
    }
    return [path];
  });
}

/** The corners in a file that are on no step, as `line — class`. */
function strayCorners(source: string): string[] {
  const stripped = source
    .replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, " "))
    .replace(/(^|\s)\/\/[^\n]*/g, "$1");
  const found: string[] = [];
  const corner =
    /\brounded(?:-[trblse]{1,2})?-(?:2xl\b|\[(\d+(?:\.\d+)?)(px|rem)\])/g;
  let match: RegExpExecArray | null;
  while ((match = corner.exec(stripped))) {
    const px = Number(match[1]) * (match[2] === "rem" ? 16 : 1);
    if (px <= MARK) continue;
    const line = stripped.slice(0, match.index).split("\n").length;
    found.push(`${line} — ${match[0]}`);
  }
  return found;
}

describe("the corner scale", () => {
  it("finds a length and the unused step, and lets a mark through", () => {
    expect(strayCorners('"rounded-[17px]"')).toHaveLength(1);
    expect(strayCorners('"rounded-t-[22px]"')).toHaveLength(1);
    expect(strayCorners('"rounded-[0.6rem]"')).toHaveLength(1);
    expect(strayCorners('"lg:rounded-2xl"')).toHaveLength(1);
    expect(strayCorners('"rounded-[3px] rounded-xl"')).toHaveLength(0);
    expect(
      strayCorners('"rounded-[calc(var(--radius-xl)_-_--spacing(1))]"'),
    ).toHaveLength(0);
  });

  it("holds every corner in the product", () => {
    const strays = sourceFiles("src").flatMap((file) =>
      strayCorners(readFileSync(file, "utf8")).map(
        (stray) =>
          `${file}:${stray}: use rounded-md, -lg, -xl for a card, or -3xl for a sheet's top`,
      ),
    );
    expect(strays).toEqual([]);
  });
});
