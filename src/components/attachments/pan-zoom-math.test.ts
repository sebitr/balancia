import { describe, expect, it } from "vitest";

import {
  DOUBLE_TAP_MS,
  DOUBLE_TAP_SCALE,
  EDGE_RESISTANCE,
  FIT,
  MAX_SCALE,
  NO_INSETS,
  ZOOM_STEP,
  clampScale,
  clampTransform,
  dismissProgress,
  effectiveInsets,
  fitBox,
  dragAxis,
  fitSize,
  isDoubleTap,
  isZoomed,
  panBy,
  panLimits,
  panRange,
  pinch,
  releaseVelocity,
  scrimOpacity,
  shouldDismiss,
  stepIndex,
  stepZoom,
  swipeDirection,
  swipeOffset,
  toggleZoom,
  wheelFactor,
  zoomAbout,
  type Insets,
  type Size,
  type Transform,
} from "./pan-zoom-math";

/**
 * The viewer's gestures, as arithmetic.
 *
 * jsdom cannot pinch, so the hook that listens to the pointer is only the
 * wiring; every decision it makes is one of these functions, and they are
 * checked here against a phone-sized stage holding a portrait receipt.
 */

/** An iPhone's stage, portrait. */
const STAGE: Size = { width: 390, height: 844 };
/** A 3000×4000 photo of a receipt: taller than the stage's shape. */
const PHOTO: Size = { width: 3000, height: 4000 };
/** What that photo fits to: the full width, and 520px of the height. */
const FITTED = fitSize(PHOTO, STAGE);

describe("fitting a picture to the stage", () => {
  it("fills the width of a portrait phone with a 3:4 photo", () => {
    expect(FITTED.width).toBe(390);
    expect(FITTED.height).toBeCloseTo(520);
  });

  it("fills the height when the picture is the taller shape", () => {
    const strip = fitSize({ width: 600, height: 6000 }, STAGE);
    expect(strip.height).toBe(844);
    expect(strip.width).toBeCloseTo(84.4);
  });

  it("scales a picture smaller than the stage up to it", () => {
    const small = fitSize({ width: 100, height: 100 }, STAGE);
    expect(small).toEqual({ width: 390, height: 390 });
  });

  it("takes the whole stage while the picture has no size yet", () => {
    expect(fitSize({ width: 0, height: 0 }, STAGE)).toEqual(STAGE);
  });

  it("is nothing on a stage with no size", () => {
    expect(fitSize(PHOTO, { width: 0, height: 0 })).toEqual({
      width: 0,
      height: 0,
    });
  });
});

describe("the scale", () => {
  it("is never below fit", () => {
    expect(clampScale(0.4)).toBe(1);
  });

  it("is never above the maximum", () => {
    expect(clampScale(40)).toBe(MAX_SCALE);
  });

  it("treats a scale that is not a number as fit", () => {
    expect(clampScale(Number.NaN)).toBe(1);
    expect(clampScale(Number.POSITIVE_INFINITY)).toBe(1);
  });

  it("counts as zoomed only past fit, ignoring float dust", () => {
    expect(isZoomed(FIT)).toBe(false);
    expect(isZoomed({ scale: 1.0000001, x: 0, y: 0 })).toBe(false);
    expect(isZoomed({ scale: 1.01, x: 0, y: 0 })).toBe(true);
  });
});

describe("panning", () => {
  it("has no room at fit", () => {
    expect(panLimits(1, FITTED, STAGE)).toEqual({ x: 0, y: 0 });
  });

  it("lets a zoomed picture's edge come in as far as the stage's edge", () => {
    // At 2×: 780 wide in a 390 stage, so 195 either way; 1040 tall in 844, 98.
    const limit = panLimits(2, FITTED, STAGE);
    expect(limit.x).toBeCloseTo(195);
    expect(limit.y).toBeCloseTo(98);
  });

  it("keeps an axis centred while the picture is still narrower than the stage along it", () => {
    // At 1.5× the photo is 780 tall: still shorter than 844.
    expect(panLimits(1.5, FITTED, STAGE).y).toBe(0);
  });

  it("stops at the edge however far the finger goes", () => {
    const zoomed: Transform = { scale: 2, x: 0, y: 0 };
    const moved = panBy(zoomed, { x: 5000, y: -5000 }, FITTED, STAGE);
    expect(moved.x).toBeCloseTo(195);
    expect(moved.y).toBeCloseTo(-98);
  });

  it("does not move a picture at fit at all", () => {
    expect(panBy(FIT, { x: 120, y: 80 }, FITTED, STAGE)).toEqual(FIT);
  });

  it("puts a picture back in the middle when the clamp lands on fit", () => {
    expect(
      clampTransform({ scale: 0.5, x: 40, y: -12 }, FITTED, STAGE),
    ).toEqual(FIT);
  });
});

describe("zooming about a point", () => {
  it("keeps the point under the anchor where it was", () => {
    const anchor = { x: 100, y: -50 };
    const next = zoomAbout(FIT, 2, anchor, FITTED, STAGE);
    // The picture point under the anchor before: (100, -50) at scale 1.
    // After: offset + point × scale should land on the anchor again.
    expect(next.x + 100 * 2).toBeCloseTo(anchor.x);
    expect(next.y + -50 * 2).toBeCloseTo(anchor.y);
  });

  it("about the centre leaves the picture centred", () => {
    expect(zoomAbout(FIT, 3, { x: 0, y: 0 }, FITTED, STAGE)).toEqual({
      scale: 3,
      x: 0,
      y: 0,
    });
  });

  it("pulls the picture back in when zooming out near an edge", () => {
    const atEdge: Transform = { scale: 3, x: 390, y: 0 };
    const out = zoomAbout(atEdge, 1.5, { x: 190, y: 0 }, FITTED, STAGE);
    const limit = panLimits(1.5, FITTED, STAGE);
    expect(Math.abs(out.x)).toBeLessThanOrEqual(limit.x + 1e-9);
  });

  it("goes to fit, centred, when zoomed out past it", () => {
    const zoomed: Transform = { scale: 2, x: 100, y: 40 };
    expect(zoomAbout(zoomed, 0.5, { x: 50, y: 50 }, FITTED, STAGE)).toEqual(
      FIT,
    );
  });
});

describe("a double tap", () => {
  it("zooms in to the double-tap scale about the tapped point", () => {
    const anchor = { x: -120, y: 200 };
    const next = toggleZoom(FIT, anchor, FITTED, STAGE);
    expect(next.scale).toBe(DOUBLE_TAP_SCALE);
    // The tapped corner moves toward the middle, not away from it.
    expect(next.x).toBeGreaterThan(0);
    expect(next.y).toBeLessThan(0);
  });

  it("goes back to fit from any zoom", () => {
    expect(
      toggleZoom({ scale: 4, x: 30, y: -20 }, { x: 0, y: 0 }, FITTED, STAGE),
    ).toEqual(FIT);
  });

  it("is two taps close in time and space", () => {
    const first = { point: { x: 10, y: 10 }, t: 1000 };
    expect(isDoubleTap(first, { x: 20, y: 18 }, 1000 + DOUBLE_TAP_MS - 1)).toBe(
      true,
    );
  });

  it("is not two taps too far apart in time", () => {
    const first = { point: { x: 10, y: 10 }, t: 1000 };
    expect(isDoubleTap(first, { x: 10, y: 10 }, 1000 + DOUBLE_TAP_MS + 1)).toBe(
      false,
    );
  });

  it("is not two taps too far apart on the glass", () => {
    const first = { point: { x: 10, y: 10 }, t: 1000 };
    expect(isDoubleTap(first, { x: 90, y: 10 }, 1100)).toBe(false);
  });

  it("is not a first tap", () => {
    expect(isDoubleTap(null, { x: 0, y: 0 }, 0)).toBe(false);
  });
});

describe("stepping the zoom", () => {
  it("multiplies by the step going in and divides going out", () => {
    const once = stepZoom(FIT, 1, FITTED, STAGE);
    expect(once.scale).toBeCloseTo(ZOOM_STEP);
    const back = stepZoom(once, -1, FITTED, STAGE);
    expect(back).toEqual(FIT);
  });

  it("stops at the maximum", () => {
    let transform: Transform = FIT;
    for (let i = 0; i < 20; i++)
      transform = stepZoom(transform, 1, FITTED, STAGE);
    expect(transform.scale).toBe(MAX_SCALE);
  });
});

describe("a pinch", () => {
  const mid = { x: 0, y: 0 };

  it("follows the spread of the fingers", () => {
    const next = pinch(FIT, 100, mid, 250, mid, FITTED, STAGE);
    expect(next.scale).toBeCloseTo(2.5);
  });

  it("never shrinks the picture below fit", () => {
    expect(pinch(FIT, 200, mid, 50, mid, FITTED, STAGE)).toEqual(FIT);
  });

  it("never grows it past the maximum", () => {
    expect(pinch(FIT, 10, mid, 1000, mid, FITTED, STAGE).scale).toBe(MAX_SCALE);
  });

  it("keeps the point between the fingers between them", () => {
    const start = { x: 80, y: -40 };
    const next = pinch(FIT, 100, start, 200, start, FITTED, STAGE);
    // The picture point under the start midpoint is (80, -40) at scale 1.
    expect(next.x + 80 * next.scale).toBeCloseTo(start.x);
    expect(next.y + -40 * next.scale).toBeCloseTo(start.y);
  });

  it("carries the picture with a hand that drifts", () => {
    const still = pinch(FIT, 100, mid, 300, mid, FITTED, STAGE);
    const drifted = pinch(FIT, 100, mid, 300, { x: 40, y: 0 }, FITTED, STAGE);
    expect(drifted.x - still.x).toBeCloseTo(40);
  });

  it("ignores fingers that came down on the same spot", () => {
    const start: Transform = { scale: 2, x: 10, y: 10 };
    expect(pinch(start, 0, mid, 100, mid, FITTED, STAGE)).toBe(start);
  });
});

describe("the wheel", () => {
  it("zooms in on a wheel turned toward the reader and out the other way", () => {
    expect(wheelFactor(-100, 0, false, 800)).toBeGreaterThan(1);
    expect(wheelFactor(100, 0, false, 800)).toBeLessThan(1);
  });

  it("comes back to where it started after the same turn both ways", () => {
    expect(
      wheelFactor(-60, 0, false, 800) * wheelFactor(60, 0, false, 800),
    ).toBeCloseTo(1);
  });

  it("is more eager for a trackpad pinch, which arrives with ctrlKey", () => {
    expect(wheelFactor(-10, 0, true, 800)).toBeGreaterThan(
      wheelFactor(-10, 0, false, 800),
    );
  });

  it("reads line and page deltas as pixels", () => {
    expect(wheelFactor(-3, 1, false, 800)).toBeCloseTo(
      wheelFactor(-48, 0, false, 800),
    );
    expect(wheelFactor(-0.1, 2, false, 800)).toBeCloseTo(
      wheelFactor(-80, 0, false, 800),
    );
  });

  it("never more than doubles or halves in one event", () => {
    expect(wheelFactor(-100_000, 0, true, 800)).toBeCloseTo(2);
    expect(wheelFactor(100_000, 0, true, 800)).toBeCloseTo(0.5);
  });
});

describe("telling a drag's direction", () => {
  it("is undecided inside the slop", () => {
    expect(dragAxis({ x: 4, y: 5 })).toBeNull();
  });

  it("is horizontal when it went further sideways", () => {
    expect(dragAxis({ x: -30, y: 12 })).toBe("horizontal");
  });

  it("is vertical when it went further up or down", () => {
    expect(dragAxis({ x: 8, y: 40 })).toBe("vertical");
  });
});

describe("swiping between pictures", () => {
  it("follows the finger toward a neighbour", () => {
    expect(swipeOffset(-120, true, true)).toBe(-120);
  });

  it("gives at the ends of the list", () => {
    expect(swipeOffset(-100, true, false)).toBeCloseTo(-100 * EDGE_RESISTANCE);
    expect(swipeOffset(100, false, true)).toBeCloseTo(100 * EDGE_RESISTANCE);
  });

  it("goes to the next picture past a fifth of the stage leftward", () => {
    expect(swipeDirection(-100, 0, 390, true, true)).toBe(1);
  });

  it("goes to the previous picture past a fifth of the stage rightward", () => {
    expect(swipeDirection(100, 0, 390, true, true)).toBe(-1);
  });

  it("stays on a short, slow drag", () => {
    expect(swipeDirection(-50, 0.1, 390, true, true)).toBe(0);
  });

  it("goes on a short flick", () => {
    expect(swipeDirection(-50, -0.8, 390, true, true)).toBe(1);
  });

  it("does not go on a flick back against the drag", () => {
    expect(swipeDirection(-50, 0.8, 390, true, true)).toBe(0);
  });

  it("does not go past the last picture or before the first", () => {
    expect(swipeDirection(-300, -2, 390, true, false)).toBe(0);
    expect(swipeDirection(300, 2, 390, false, true)).toBe(0);
  });
});

describe("pulling down to close", () => {
  it("closes past a share of the stage's height", () => {
    expect(shouldDismiss(150, 0, 844)).toBe(true);
  });

  it("springs back short of it", () => {
    expect(shouldDismiss(80, 0.1, 844)).toBe(false);
  });

  it("closes on a quick flick down", () => {
    expect(shouldDismiss(60, 0.9, 844)).toBe(true);
  });

  it("does not close on a twitch, however fast", () => {
    expect(shouldDismiss(20, 3, 844)).toBe(false);
  });

  it("never closes on a pull upward", () => {
    expect(shouldDismiss(-400, -3, 844)).toBe(false);
  });

  it("dims the scrim as the picture goes, but never to nothing", () => {
    expect(scrimOpacity(dismissProgress(0, 844))).toBe(1);
    const half = scrimOpacity(dismissProgress(211, 844));
    expect(half).toBeLessThan(1);
    expect(half).toBeGreaterThan(scrimOpacity(1));
    expect(scrimOpacity(dismissProgress(5000, 844))).toBeCloseTo(0.3);
  });

  it("has no progress on a stage with no height", () => {
    expect(dismissProgress(100, 0)).toBe(0);
  });
});

describe("the speed at release", () => {
  it("is measured over the last tenth of a second", () => {
    const samples = [
      { x: 0, y: 0, t: 0 },
      // A slow start…
      { x: 10, y: 0, t: 400 },
      // …and a flick at the end.
      { x: 30, y: 0, t: 450 },
      { x: 90, y: 0, t: 500 },
    ];
    expect(releaseVelocity(samples, 500).x).toBeCloseTo(80 / 100);
  });

  it("is nothing for a finger that stopped before lifting", () => {
    const samples = [
      { x: 0, y: 0, t: 0 },
      { x: 200, y: 0, t: 100 },
    ];
    expect(releaseVelocity(samples, 600)).toEqual({ x: 0, y: 0 });
  });

  it("is nothing with a single sample", () => {
    expect(releaseVelocity([{ x: 0, y: 0, t: 0 }], 0)).toEqual({ x: 0, y: 0 });
  });
});

describe("moving through the list", () => {
  it("steps forward and back", () => {
    expect(stepIndex(1, 1, 3)).toBe(2);
    expect(stepIndex(1, -1, 3)).toBe(0);
  });

  it("does not wrap at either end", () => {
    expect(stepIndex(2, 1, 3)).toBe(2);
    expect(stepIndex(0, -1, 3)).toBe(0);
  });
});

/**
 * The chrome over the stage: a 76px top bar, and on a phone a 300px foot of
 * thumbnails and the expense's summary card. The picture fits between them,
 * and zoomed in it may use the whole stage.
 */
describe("fitting between the chrome", () => {
  const CHROME: Insets = { top: 76, bottom: 300 };
  /** 390 × 468: the stage less 376px of chrome. */
  const BOX = fitBox(STAGE, CHROME);
  /** The photo fitted to that: 351 × 468. */
  const INSET_FIT = fitSize(PHOTO, BOX);
  /** The fit box's centre sits 112px above the stage's. */
  const SHIFT = (CHROME.top - CHROME.bottom) / 2;

  it("fits into the stage less the chrome", () => {
    expect(BOX).toEqual({ width: 390, height: 468 });
    expect(INSET_FIT.height).toBeCloseTo(468);
    expect(INSET_FIT.width).toBeCloseTo(351);
  });

  it("is the whole stage with no chrome", () => {
    expect(fitBox(STAGE)).toEqual(STAGE);
    expect(fitBox(STAGE, NO_INSETS)).toEqual(STAGE);
  });

  it("gives the insets up rather than leave the picture a sliver", () => {
    // A landscape phone, 390 tall, under the same chrome: 14px would be left.
    const landscape = { width: 844, height: 390 };
    expect(fitBox(landscape, CHROME)).toEqual(landscape);
    expect(effectiveInsets(landscape, CHROME)).toEqual(NO_INSETS);
    expect(effectiveInsets(STAGE, CHROME)).toEqual(CHROME);
  });

  it("rests at the fit box's centre", () => {
    expect(
      clampTransform({ scale: 1, x: 30, y: 30 }, INSET_FIT, STAGE, CHROME),
    ).toEqual(FIT);
  });

  it("lets a picture larger than the stage reach the stage's edges, not the chrome's", () => {
    // At 3× the photo is 1404 tall: 280 more than the stage on each side.
    const range = panRange(3, INSET_FIT, STAGE, CHROME);
    expect(range.y.min).toBeCloseTo(-280 - SHIFT);
    expect(range.y.max).toBeCloseTo(280 - SHIFT);

    // Pushed all the way down, its top edge meets the stage's top edge.
    const down = panBy(
      { scale: 3, x: 0, y: 0 },
      { x: 0, y: 5000 },
      INSET_FIT,
      STAGE,
      CHROME,
    );
    const centre = SHIFT + down.y;
    expect(centre - (INSET_FIT.height * 3) / 2).toBeCloseTo(-STAGE.height / 2);

    // And all the way up, its bottom edge meets the stage's bottom edge,
    // under the foot rather than stopping above it.
    const up = panBy(
      { scale: 3, x: 0, y: 0 },
      { x: 0, y: -5000 },
      INSET_FIT,
      STAGE,
      CHROME,
    );
    expect(SHIFT + up.y + (INSET_FIT.height * 3) / 2).toBeCloseTo(
      STAGE.height / 2,
    );
  });

  it("slides a picture smaller than the stage from the fit box's centre to the stage's as it grows", () => {
    // 1.5× is 702 tall: 234 of the 376 between fit and the stage's height.
    const range = panRange(1.5, INSET_FIT, STAGE, CHROME);
    expect(range.y.min).toBe(range.y.max);
    expect(range.y.min).toBeCloseTo(-SHIFT * (234 / 376));
  });

  it("does not jump where the picture grows past the stage", () => {
    const exact = STAGE.height / INSET_FIT.height;
    const below = panRange(exact - 1e-6, INSET_FIT, STAGE, CHROME);
    const above = panRange(exact + 1e-6, INSET_FIT, STAGE, CHROME);
    expect(below.y.min).toBeCloseTo(-SHIFT, 3);
    expect(above.y.min).toBeCloseTo(-SHIFT, 3);
    expect(above.y.max).toBeCloseTo(-SHIFT, 3);
  });

  it("keeps the point under the anchor while zoomed past the stage", () => {
    const start: Transform = { scale: 3, x: 0, y: 0 };
    const anchor = { x: 40, y: 60 };
    const next = zoomAbout(start, 4, anchor, INSET_FIT, STAGE, CHROME);
    // The picture point under the anchor: (anchor − offset) / scale.
    expect((anchor.x - next.x) / next.scale).toBeCloseTo(
      (anchor.x - start.x) / start.scale,
    );
    expect((anchor.y - next.y) / next.scale).toBeCloseTo(
      (anchor.y - start.y) / start.scale,
    );
  });

  it("is the old symmetric case with no chrome", () => {
    const range = panRange(2, FITTED, STAGE);
    expect(range.y.min).toBeCloseTo(-range.y.max);
    expect(range.y.max).toBeCloseTo(panLimits(2, FITTED, STAGE).y);
  });
});
