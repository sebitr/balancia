import { describe, expect, it } from "vitest";
import { drawTide, type TideInput } from "./tide-shape";

const atRest: TideInput = {
  height: 800,
  edge: 256,
  lag: 0,
  swellY: 0,
  swell: 0,
  bay: { top: 100, bottom: 140, depth: 1, pull: 0 },
  name: { y: 0, halfHeight: 17, rowHalfHeight: 24, reach: 0 },
};

/** Every x coordinate in a path: numbers alternate x, y. */
function xs(path: string) {
  return (path.match(/-?[\d.]+/g) ?? [])
    .filter((_, index) => index % 2 === 0)
    .map(Number);
}

describe("drawTide", () => {
  it("cuts the bay across the menu and stays inside it", () => {
    const { water, overflow, name } = drawTide(atRest);
    expect(Math.min(...xs(water))).toBe(10);
    expect(Math.max(...xs(water))).toBe(256);
    expect(overflow).toMatch(/^inset/);
    expect(name).toMatch(/^inset/);
  });

  it("leaves the shoreline straight on a page the menu does not list", () => {
    const { water } = drawTide({ ...atRest, bay: null });
    expect(new Set(xs(water))).toEqual(new Set([256]));
  });

  it("leans in at the pointer, never past the edge", () => {
    const { water } = drawTide({ ...atRest, bay: null, swell: 5, swellY: 396 });
    expect(Math.min(...xs(water))).toBeCloseTo(251, 0);
    expect(Math.max(...xs(water))).toBe(256);
  });

  it("lets the middle trail over the page while folding, turning the same corners as the bay", () => {
    const { overflow } = drawTide({ ...atRest, lag: -10 });
    expect(Math.max(...xs(overflow))).toBeCloseTo(266, 0);
    // One piece above the bay and one below: a single one would paint across its mouth.
    expect(overflow.match(/M/g)).toHaveLength(2);
    // Out along the trailing line and back along the bay's.
    expect(overflow.match(/Q/g)).toHaveLength(4);
  });

  /*
   * It is painted over the menu, and once began 24px inside its edge: while a
   * fold lasted, that cut every tile, the avatar and the end of Search and Add
   * clean off.
   */
  it("covers nothing of the menu but the bend of the bay's own corners", () => {
    const folding = { ...atRest, edge: 72, lag: -10 };
    const straight = drawTide({ ...folding, bay: null }).overflow;
    expect(Math.min(...xs(straight))).toBe(71);

    // Ends of lines and curves; what a curve bends towards is not on it.
    const points = (
      drawTide(folding)
        .overflow.replace(/Q-?[\d.]+ -?[\d.]+/g, "")
        .match(/-?[\d.]+/g) ?? []
    ).map(Number);
    for (let index = 0; index < points.length; index += 2) {
      const [x, y] = [points[index]!, points[index + 1]!];
      expect(x).toBeGreaterThanOrEqual(72 - 18 - 1);
      // Off the edge only level with the bay, where its corners end.
      if (x < 71) expect([100, 140]).toContain(y);
    }
  });

  it("pours a name past the edge, and straightens the side that touches the bay", () => {
    const folded = { ...atRest, edge: 72 };
    const far = drawTide({
      ...folded,
      name: { y: 400, halfHeight: 17, rowHalfHeight: 24, reach: 90 },
    });
    expect(Math.max(...xs(far.name))).toBe(162);

    // Just above the bay: the name reaches down to the bay's own top edge.
    const near = drawTide({
      ...folded,
      name: { y: 78, halfHeight: 17, rowHalfHeight: 24, reach: 90 },
    });
    expect(near.name).toContain(" 100");
  });

  /*
   * Only the side facing the bay used to grow to meet it, so the name of the
   * row next to the current one sat off the middle of its own pour.
   */
  it.each([
    ["below", 168],
    ["above", 72],
  ])("keeps a name in the middle of its pour just %s the bay", (_, y) => {
    const { name } = drawTide({
      ...atRest,
      edge: 72,
      bay: { top: 96, bottom: 144, depth: 1, pull: 0 },
      name: { y, halfHeight: 17, rowHalfHeight: 24, reach: 90 },
    });
    // The straight end of the pour: from its upper corner to its lower one.
    const tips = [...name.matchAll(/Q162 ([\d.]+)/g)].map((m) => Number(m[1]));
    expect(tips).toEqual([y - 24, y + 24]);
  });

  it("never pours a name across the bay", () => {
    const { name } = drawTide({
      ...atRest,
      edge: 72,
      name: { y: 120, halfHeight: 17, rowHalfHeight: 24, reach: 90 },
    });
    expect(name).toMatch(/^inset/);
  });

  it("draws only finite numbers at the extremes", () => {
    for (const edge of [0, 72, 256]) {
      for (const depth of [0, 0.5, 1]) {
        for (const lag of [-10, 0, 10]) {
          const outline = drawTide({
            ...atRest,
            edge,
            lag,
            bay: { top: 0, bottom: 42, depth, pull: 500 },
            name: { y: 60, halfHeight: 17, rowHalfHeight: 24, reach: 90 },
          });
          expect(Object.values(outline).join()).not.toMatch(
            /NaN|Infinity|undefined/,
          );
        }
      }
    }
  });
});
