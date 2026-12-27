import { describe, expect, it } from "vitest";
import { drawTide, type TideInput } from "./tide-shape";

const atRest: TideInput = {
  height: 800,
  edge: 256,
  lag: 0,
  swellY: 0,
  swell: 0,
  bay: { top: 100, bottom: 140, depth: 1, pull: 0 },
  name: { y: 0, halfHeight: 17, reach: 0 },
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
    expect(overflow.match(/Q/g)).toHaveLength(2);
  });

  it("pours a name past the edge, and straightens the side that touches the bay", () => {
    const folded = { ...atRest, edge: 72 };
    const far = drawTide({
      ...folded,
      name: { y: 400, halfHeight: 17, reach: 90 },
    });
    expect(Math.max(...xs(far.name))).toBe(162);

    // Just above the bay: the name reaches down to the bay's own top edge.
    const near = drawTide({
      ...folded,
      name: { y: 78, halfHeight: 17, reach: 90 },
    });
    expect(near.name).toContain(" 100");
  });

  it("never pours a name across the bay", () => {
    const { name } = drawTide({
      ...atRest,
      edge: 72,
      name: { y: 120, halfHeight: 17, reach: 90 },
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
            name: { y: 60, halfHeight: 17, reach: 90 },
          });
          expect(Object.values(outline).join()).not.toMatch(
            /NaN|Infinity|undefined/,
          );
        }
      }
    }
  });
});
