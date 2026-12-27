/**
 * The outlines of the Tide menu, as `clip-path` strings.
 *
 * Pure geometry: numbers in, paths out, so it can be tested without a browser
 * and drawn sixty times a second without touching the DOM for anything but the
 * result. All coordinates are pixels from the menu's top left corner.
 */
export type TideInput = {
  /** Height of the menu. */
  height: number;
  /** Where the menu ends and the page begins. */
  edge: number;
  /** How far the middle of the shoreline trails the edge while it moves; negative when folding. */
  lag: number;
  /** The pointer's height, and how far the shoreline leans in there. */
  swellY: number;
  swell: number;
  /** The bay around the current page; `null` on a page the menu does not list. */
  bay: {
    top: number;
    bottom: number;
    /** 0 is a straight shoreline, 1 a bay reaching across the menu. */
    depth: number;
    /** How far the bay's end is drawn back by its own speed. */
    pull: number;
  } | null;
  /** The name poured out of a folded entry. */
  name: {
    y: number;
    halfHeight: number;
    /** Half its entry's height: what it grows to beside the bay. */
    rowHalfHeight: number;
    /** How far it goes past the edge. */
    reach: number;
  };
};

export type TideOutline = {
  /** The page's colour, inside the menu. */
  water: string;
  /** The menu's colour, past its own edge: the trailing middle while it folds. */
  overflow: string;
  /** The poured name. */
  name: string;
};

const HIDDEN = "inset(0 100% 0 0)";
/** Space left between the bay and the window's edge. */
export const BAY_INSET = 10;
const SHORE_STEP = 12;
const BAY_CORNER = 18;
const BAY_END_CORNER = 11;
/** A name this close to the bay has settled on its edge… */
const JOINED_GAP = 12;
/** …and one this much further away has not begun to. */
const JOIN_RANGE = 16;
/** How far under the menu's edge the overflow starts: enough to leave no seam. */
const OVERFLOW_BACK = 1;

const clamp = (value: number, low: number, high: number) =>
  Math.max(low, Math.min(high, value));
const round = (value: number) => Math.round(value * 10) / 10;
const at = (...values: number[]) => values.map(round).join(" ");
const toPath = (commands: string) => `path("${commands}")`;

export function drawTide(input: TideInput): TideOutline {
  const { height, edge, lag, swellY, swell, bay, name } = input;

  /** The shoreline at a given height. */
  const shore = (y: number) =>
    edge -
    swell * Math.exp(-((y - swellY) ** 2) / 9000) -
    lag * Math.sin(Math.PI * clamp(y / height, 0, 1));

  const hasBay =
    bay !== null && bay.depth > 0.001 && Math.abs(bay.bottom - bay.top) >= 1;
  const bayTop = bay ? Math.min(bay.top, bay.bottom) : 0;
  const bayBottom = bay ? Math.max(bay.top, bay.bottom) : 0;

  // The name and the bay. Near each other, the side of the name that faces the
  // bay settles on the bay's own edge: one line, with no step between the two.
  const half = name.halfHeight;
  const above = name.y < (bayTop + bayBottom) / 2;
  const gap = hasBay
    ? Math.abs(name.y - (bayTop + bayBottom) / 2) -
      (bayBottom - bayTop) / 2 -
      half
    : Number.POSITIVE_INFINITY;
  const reach = gap < 0 ? 0 : Math.max(0, name.reach);
  // An entry next to the bay is all the way there, however tall it is.
  const joined = Math.max(JOINED_GAP, name.rowHalfHeight - half);
  const join =
    clamp((joined + JOIN_RANGE - gap) / JOIN_RANGE, 0, 1) *
    Math.min(1, reach / 12);

  // The page's colour never needs to go past the edge: the page is there.
  const inside = (y: number) => Math.min(edge, shore(y));
  const right = Math.ceil(edge);

  /** Points along a shoreline, strictly between two heights. */
  const pointsOf = (line: (y: number) => number, from: number, to: number) => {
    const points: string[] = [];
    for (
      let y = (Math.floor(from / SHORE_STEP) + 1) * SHORE_STEP;
      y < to;
      y += SHORE_STEP
    ) {
      points.push(`L${at(line(y), y)}`);
    }
    return points;
  };
  const follow = (line: (y: number) => number, from: number, to: number) =>
    pointsOf(line, from, to).join("");
  /** The same from the lower height to the upper, to close a shape. */
  const followBack = (from: number, to: number) =>
    pointsOf(back, from, to).reverse().join("");

  let water = `M${right} 0L${at(inside(0), 0)}`;
  // Folding, the middle of the shoreline is still out over the page.
  const isTrailing = lag < -0.05;
  // It is painted over what stands in the menu, so it keeps to the shoreline.
  const back = (y: number) => inside(y) - OVERFLOW_BACK;
  let overflow = "";

  if (bay && hasBay) {
    const deepest = Math.max(0, edge - BAY_INSET);
    const pull = Math.min(deepest * 0.8, Math.max(0, deepest - 34), bay.pull);
    const end = edge - (deepest - pull) * clamp(bay.depth, 0, 1);
    const width = Math.max(0, edge - end);
    const corner = Math.min(BAY_CORNER, width / 2);
    const topCorner = corner * (above ? 1 - join : 1);
    const bottomCorner = corner * (above ? 1 : 1 - join);
    const endCorner = Math.min(
      BAY_END_CORNER,
      width / 2,
      (bayBottom - bayTop) / 2,
    );
    const from = bayTop - topCorner;
    const to = bayBottom + bottomCorner;
    const intoBay = (x: number) =>
      `L${at(x, from)}Q${at(x, bayTop)} ${at(x - topCorner, bayTop)}`;
    const outOfBay = (x: number) =>
      `L${at(x - bottomCorner, bayBottom)}Q${at(x, bayBottom)} ${at(x, to)}`;

    water +=
      follow(inside, 0, from) +
      intoBay(inside(from)) +
      `L${at(end + endCorner, bayTop)}Q${at(end, bayTop)} ${at(end, bayTop + endCorner)}` +
      `L${at(end, bayBottom - endCorner)}Q${at(end, bayBottom)} ${at(end + endCorner, bayBottom)}` +
      outOfBay(inside(to)) +
      follow(inside, to, height);
    if (isTrailing) {
      // Two pieces, one on each side of the bay, turning its corners exactly as
      // the water does: cut any other way, the join shows as a notch. Each goes
      // back along the water's own line, so all they cover is what it had cut.
      const [upper, lower] = [back(from), back(to)];
      overflow =
        `M${at(back(0), 0)}L${at(shore(0), 0)}${follow(shore, 0, from)}${intoBay(shore(from))}` +
        `L${at(upper - topCorner, bayTop)}Q${at(upper, bayTop)} ${at(upper, from)}` +
        `${followBack(0, from)}Z` +
        `M${at(lower - bottomCorner, bayBottom)}${outOfBay(shore(to))}${follow(shore, to, height)}` +
        `L${at(shore(height), height)}L${at(back(height), height)}` +
        `${followBack(to, height)}L${at(lower, to)}Q${at(lower, bayBottom)} ${at(lower - bottomCorner, bayBottom)}Z`;
    }
  } else {
    water += follow(inside, 0, height);
    if (isTrailing) {
      overflow =
        `M${at(back(0), 0)}L${at(shore(0), 0)}${follow(shore, 0, height)}` +
        `L${at(shore(height), height)}L${at(back(height), height)}` +
        `${followBack(0, height)}Z`;
    }
  }
  water += `L${at(inside(height), height)}L${right} ${round(height)}Z`;

  const body = {
    water: toPath(water),
    overflow: overflow ? toPath(overflow) : HIDDEN,
  };
  if (reach < 0.5) return { ...body, name: HIDDEN };

  const { y } = name;
  const base = edge - (edge - shore(y)) * (1 - Math.min(1, reach / 40));
  const root = Math.min(edge - 16, shore(y) - 1);
  const tip = base + reach;
  const tipCorner = Math.min(12, reach / 2);
  const flare = Math.min(14, reach / 2);
  const nearFlare = Math.min(flare, Math.max(0, gap - 1)) * (1 - join);
  const topFlare = above ? flare : nearFlare;
  const bottomFlare = above ? nearFlare : flare;
  const bridge = join > 0 ? gap * join : 0;
  // Reaching the bay on one side takes as much on the other: the words stand at
  // `y`, beside their icon, and have to be in the middle of what carries them.
  const top = y - half - bridge;
  const bottom = y + half + bridge;

  const poured =
    `M${at(root, top - topFlare)}L${at(shore(top - topFlare), top - topFlare)}` +
    `Q${at(base, top, base + topFlare, top)}` +
    `L${at(tip - tipCorner, top)}Q${at(tip, top, tip, top + tipCorner)}` +
    `L${at(tip, bottom - tipCorner)}Q${at(tip, bottom, tip - tipCorner, bottom)}` +
    `L${at(base + bottomFlare, bottom)}` +
    `Q${at(base, bottom, shore(bottom + bottomFlare), bottom + bottomFlare)}` +
    `L${at(root, bottom + bottomFlare)}Z`;

  return { ...body, name: toPath(poured) };
}
