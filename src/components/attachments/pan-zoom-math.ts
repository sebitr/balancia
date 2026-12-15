/**
 * The arithmetic behind the image viewer's zoom, pan, swipe and dismiss.
 *
 * Kept apart from the hook that listens to the pointer so that it can be
 * tested: jsdom has no layout and cannot perform a pinch, but every decision
 * a gesture ends in — how far the picture may move, where a zoom is anchored,
 * whether a flick was a swipe or a slip — is a function of a few numbers, and
 * those can be checked exactly.
 *
 * Two boxes matter. The **stage** is the whole screen the gestures are heard
 * on and the picture may be zoomed across. The **fit box** is the stage less
 * the chrome that sits over it — the top bar, and the thumbnails and summary
 * at the foot — given as `Insets`. At fit the picture is drawn `object-contain`
 * in the fit box, so the bars never cover its edges; zoomed in, it may use the
 * whole stage, and pan limits are worked out against the stage.
 *
 * The insets do not change when the chrome fades: a tap that hides the bars
 * leaves the picture exactly where it was, and nothing jumps.
 *
 * Coordinates are in CSS pixels, measured from the **centre of the fit box**,
 * which is the centre of the picture at rest and the point the transform
 * below is applied about.
 */

export interface Size {
  readonly width: number;
  readonly height: number;
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

/**
 * Where the picture is. `scale` is relative to fit — 1 is the whole picture in
 * the stage, never less — and `x`/`y` move its centre away from the stage's.
 */
export interface Transform {
  readonly scale: number;
  readonly x: number;
  readonly y: number;
}

export const FIT: Transform = { scale: 1, x: 0, y: 0 };

/** How much of the stage the chrome covers at its top and bottom edges. */
export interface Insets {
  readonly top: number;
  readonly bottom: number;
}

export const NO_INSETS: Insets = { top: 0, bottom: 0 };

/**
 * The box the picture fits into: the stage less its insets. Insets that
 * would leave nothing (a landscape phone under a tall summary card) are given
 * up rather than leaving the picture no room at all.
 */
export function fitBox(stage: Size, insets: Insets = NO_INSETS): Size {
  const height = stage.height - insets.top - insets.bottom;
  if (height < stage.height * MIN_FIT_SHARE) return stage;
  return { width: stage.width, height };
}

/** The share of the stage the fit box may not shrink below. */
export const MIN_FIT_SHARE = 0.4;

/**
 * The insets actually in use — none, when `fitBox` has given them up — so
 * that the maths and the drawing agree on where the fit box is.
 */
export function effectiveInsets(stage: Size, insets: Insets): Insets {
  const box = fitBox(stage, insets);
  return box.height === stage.height ? NO_INSETS : insets;
}

/** Never smaller than fit: a receipt shrunk into a corner shows nothing more. */
export const MIN_SCALE = 1;
/** Five times fit is past the grain of any phone photo of a till slip. */
export const MAX_SCALE = 5;
/** Where a double tap lands: close enough to read a line item. */
export const DOUBLE_TAP_SCALE = 2.5;
/** One press of + or −, or of the zoom pill's buttons. */
export const ZOOM_STEP = 1.5;
/** One press of an arrow key while zoomed, in pixels. */
export const PAN_STEP = 80;

/** Movement before a press becomes a drag rather than a tap, in pixels. */
export const SLOP = 10;
/** Two taps closer together than this, in time and space, are a double tap. */
export const DOUBLE_TAP_MS = 300;
export const DOUBLE_TAP_DISTANCE = 30;

/** A horizontal swipe past this share of the stage's width changes picture. */
export const SWIPE_DISTANCE = 0.2;
/** Or a flick at least this fast, in px/ms, that also travelled this far. */
export const SWIPE_VELOCITY = 0.4;
export const SWIPE_MIN_DISTANCE = 30;
/** How much of the finger's travel a swipe past the last picture follows. */
export const EDGE_RESISTANCE = 0.3;

/** A downward drag past this share of the stage's height closes the viewer. */
export const DISMISS_DISTANCE = 0.15;
/** Or a downward flick at least this fast, in px/ms, past this many px. */
export const DISMISS_VELOCITY = 0.5;
export const DISMISS_MIN_DISTANCE = 40;
/** How dim the scrim gets as the picture is pulled away: 1 is gone. */
export const DISMISS_FADE = 0.7;

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * The size the picture is drawn at when it fits: as large as the stage allows
 * in both directions, keeping its shape. A picture with no size yet (still
 * loading) fills the stage, which is what `object-contain` would show anyway.
 */
export function fitSize(natural: Size, stage: Size): Size {
  if (natural.width <= 0 || natural.height <= 0) return stage;
  if (stage.width <= 0 || stage.height <= 0) return { width: 0, height: 0 };
  const ratio = Math.min(
    stage.width / natural.width,
    stage.height / natural.height,
  );
  return { width: natural.width * ratio, height: natural.height * ratio };
}

/** The scale held to [MIN_SCALE, MAX_SCALE]. */
export function clampScale(scale: number): number {
  if (!Number.isFinite(scale)) return MIN_SCALE;
  return clamp(scale, MIN_SCALE, MAX_SCALE);
}

/** The range an offset may take along one axis. */
export interface Range {
  readonly min: number;
  readonly max: number;
}

/**
 * Where the picture's centre may sit along one axis, from the fit box's centre.
 *
 * `size` is the scaled picture, `span` the stage, `rest` the fitted picture
 * and `shift` how far the fit box's centre sits from the stage's (down is
 * positive).
 *
 *  - Larger than the stage: an edge of the picture may come in as far as the
 *    stage's edge and no further, so a zoomed picture never shows plum
 *    between itself and the side it was pushed toward.
 *  - Smaller: it cannot be moved, and as it grows from its size at fit to the
 *    stage's, it slides from the fit box's centre to the stage's. The two
 *    rules meet where the picture is exactly the stage's size, so zooming
 *    through that point moves nothing suddenly.
 */
export function axisRange(
  size: number,
  span: number,
  rest: number,
  shift: number,
): Range {
  if (size >= span) {
    const limit = (size - span) / 2;
    // `+ 0` turns a -0 into a 0, which keeps equality checks honest.
    return { min: -limit - shift + 0, max: limit - shift + 0 };
  }
  const progress = span > rest ? clamp((size - rest) / (span - rest), 0, 1) : 1;
  const at = -shift * progress + 0;
  return { min: at, max: at };
}

/** Where the picture's centre may sit, along both axes. */
export function panRange(
  scale: number,
  fitted: Size,
  stage: Size,
  insets: Insets = NO_INSETS,
): { readonly x: Range; readonly y: Range } {
  const used = effectiveInsets(stage, insets);
  return {
    x: axisRange(fitted.width * scale, stage.width, fitted.width, 0),
    y: axisRange(
      fitted.height * scale,
      stage.height,
      fitted.height,
      (used.top - used.bottom) / 2,
    ),
  };
}

/**
 * How far the picture's centre may sit from the stage's in each direction,
 * with no chrome over the stage: the symmetric case of `panRange`.
 */
export function panLimits(scale: number, fitted: Size, stage: Size): Point {
  const range = panRange(scale, fitted, stage);
  return { x: range.x.max, y: range.y.max };
}

/** A transform with its scale and its offset both inside their limits. */
export function clampTransform(
  transform: Transform,
  fitted: Size,
  stage: Size,
  insets: Insets = NO_INSETS,
): Transform {
  const scale = clampScale(transform.scale);
  if (scale === MIN_SCALE) return FIT;
  const range = panRange(scale, fitted, stage, insets);
  return {
    scale,
    // `+ 0` turns a -0 into a 0, which keeps equality checks honest.
    x: clamp(transform.x, range.x.min, range.x.max) + 0,
    y: clamp(transform.y, range.y.min, range.y.max) + 0,
  };
}

/**
 * Zoom to `scale` keeping the point under `anchor` where it is.
 *
 * The point of the picture under the anchor is `(anchor − offset) / scale` in
 * the picture's own units; holding it under the anchor at the new scale gives
 * the new offset. Then the result is clamped, so zooming out near an edge
 * pulls the picture back in rather than leaving a gap.
 */
export function zoomAbout(
  transform: Transform,
  scale: number,
  anchor: Point,
  fitted: Size,
  stage: Size,
  insets: Insets = NO_INSETS,
): Transform {
  const next = clampScale(scale);
  const ratio = next / transform.scale;
  return clampTransform(
    {
      scale: next,
      x: anchor.x - (anchor.x - transform.x) * ratio,
      y: anchor.y - (anchor.y - transform.y) * ratio,
    },
    fitted,
    stage,
    insets,
  );
}

/**
 * A double tap: back to fit if zoomed at all, otherwise in to
 * `DOUBLE_TAP_SCALE` about the tapped point.
 */
export function toggleZoom(
  transform: Transform,
  anchor: Point,
  fitted: Size,
  stage: Size,
  insets: Insets = NO_INSETS,
): Transform {
  if (isZoomed(transform)) return FIT;
  return zoomAbout(transform, DOUBLE_TAP_SCALE, anchor, fitted, stage, insets);
}

/** One step in (`direction` 1) or out (-1), about the fit box's centre. */
export function stepZoom(
  transform: Transform,
  direction: 1 | -1,
  fitted: Size,
  stage: Size,
  insets: Insets = NO_INSETS,
): Transform {
  const scale =
    direction > 0 ? transform.scale * ZOOM_STEP : transform.scale / ZOOM_STEP;
  return zoomAbout(transform, scale, { x: 0, y: 0 }, fitted, stage, insets);
}

/** Move the picture by a delta, held inside its limits. */
export function panBy(
  transform: Transform,
  delta: Point,
  fitted: Size,
  stage: Size,
  insets: Insets = NO_INSETS,
): Transform {
  return clampTransform(
    { ...transform, x: transform.x + delta.x, y: transform.y + delta.y },
    fitted,
    stage,
    insets,
  );
}

/** Anything past fit, with a margin for the float a pinch leaves behind. */
export function isZoomed(transform: Transform): boolean {
  return transform.scale > MIN_SCALE + 0.001;
}

export function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function midpoint(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/**
 * Where two fingers have taken the picture since they came down.
 *
 * The scale follows the spread of the fingers; the point that was between them
 * stays between them, so the picture both grows about the pinch and follows it
 * if the hand drifts.
 */
export function pinch(
  start: Transform,
  startDistance: number,
  startMid: Point,
  currentDistance: number,
  currentMid: Point,
  fitted: Size,
  stage: Size,
  insets: Insets = NO_INSETS,
): Transform {
  if (startDistance <= 0) return start;
  const scale = clampScale((start.scale * currentDistance) / startDistance);
  const ratio = scale / start.scale;
  return clampTransform(
    {
      scale,
      x: currentMid.x - (startMid.x - start.x) * ratio,
      y: currentMid.y - (startMid.y - start.y) * ratio,
    },
    fitted,
    stage,
    insets,
  );
}

/**
 * The zoom factor one wheel event asks for.
 *
 * A trackpad pinch arrives as a wheel event with `ctrlKey` set and small,
 * fine deltas; a mouse wheel as larger notches. Both are turned into a
 * multiplier with `exp`, so zooming in and back out by the same amount lands
 * where it started. Line and page deltas are turned into pixels first.
 */
export function wheelFactor(
  deltaY: number,
  deltaMode: number,
  ctrlKey: boolean,
  pageHeight: number,
): number {
  const pixels =
    deltaMode === 1
      ? deltaY * 16
      : deltaMode === 2
        ? deltaY * pageHeight
        : deltaY;
  const sensitivity = ctrlKey ? 0.01 : 0.002;
  // One event never more than doubles or halves: a stray huge delta from a
  // free-spinning wheel would otherwise jump from fit to the maximum at once.
  return Math.exp(clamp(-pixels * sensitivity, -Math.LN2, Math.LN2));
}

/** What a one-finger drag at fit turns into once it has left the slop. */
export type DragAxis = "horizontal" | "vertical" | null;

/** Undecided until past the slop; then whichever way it went further. */
export function dragAxis(delta: Point): DragAxis {
  if (Math.hypot(delta.x, delta.y) < SLOP) return null;
  return Math.abs(delta.x) > Math.abs(delta.y) ? "horizontal" : "vertical";
}

/**
 * How far a horizontal swipe moves the picture. Toward a neighbour it follows
 * the finger; toward the end of the list it gives, so the reader feels the
 * edge rather than being told about it.
 */
export function swipeOffset(
  dx: number,
  hasPrevious: boolean,
  hasNext: boolean,
): number {
  if (dx > 0 && !hasPrevious) return dx * EDGE_RESISTANCE;
  if (dx < 0 && !hasNext) return dx * EDGE_RESISTANCE;
  return dx;
}

/**
 * Which way a released horizontal swipe goes: 1 to the next picture, -1 to the
 * previous, 0 to stay. A finger moving left (`dx` < 0) brings the next one in.
 */
export function swipeDirection(
  dx: number,
  velocityX: number,
  stageWidth: number,
  hasPrevious: boolean,
  hasNext: boolean,
): -1 | 0 | 1 {
  const far = Math.abs(dx) > stageWidth * SWIPE_DISTANCE;
  const flicked =
    Math.abs(velocityX) > SWIPE_VELOCITY &&
    Math.abs(dx) > SWIPE_MIN_DISTANCE &&
    // A flick back against the drag cancels it rather than committing it.
    Math.sign(velocityX) === Math.sign(dx);
  if (!far && !flicked) return 0;
  if (dx < 0 && hasNext) return 1;
  if (dx > 0 && hasPrevious) return -1;
  return 0;
}

/** How far toward closed a vertical drag is, from 0 at rest to 1. */
export function dismissProgress(dy: number, stageHeight: number): number {
  if (stageHeight <= 0) return 0;
  return clamp(Math.abs(dy) / (stageHeight * 0.5), 0, 1);
}

/** The scrim's opacity for that progress: it fades as the picture leaves. */
export function scrimOpacity(progress: number): number {
  return 1 - clamp(progress, 0, 1) * DISMISS_FADE;
}

/**
 * Whether a released vertical drag closes the viewer. Only downward: pulling
 * a picture up is somebody looking for the bottom of a long receipt, and it
 * springs back.
 */
export function shouldDismiss(
  dy: number,
  velocityY: number,
  stageHeight: number,
): boolean {
  if (dy <= 0) return false;
  if (dy > stageHeight * DISMISS_DISTANCE) return true;
  return velocityY > DISMISS_VELOCITY && dy > DISMISS_MIN_DISTANCE;
}

/** One sample of a moving pointer, for working out how fast it let go. */
export interface Sample {
  readonly x: number;
  readonly y: number;
  readonly t: number;
}

/** How far back a release looks to measure its speed, in ms. */
export const VELOCITY_WINDOW = 100;

/**
 * The pointer's speed at release, in px/ms, over the last `VELOCITY_WINDOW`.
 *
 * Over the whole gesture a slow drag finished with a flick would average to
 * slow; over the last event alone one jittery sample decides. A finger that
 * stopped before lifting has no recent samples and reads as still.
 */
export function releaseVelocity(
  samples: readonly Sample[],
  now: number,
): Point {
  const recent = samples.filter((sample) => now - sample.t <= VELOCITY_WINDOW);
  if (recent.length < 2) return { x: 0, y: 0 };
  const first = recent[0];
  const last = recent[recent.length - 1];
  const elapsed = last.t - first.t;
  if (elapsed <= 0) return { x: 0, y: 0 };
  return { x: (last.x - first.x) / elapsed, y: (last.y - first.y) / elapsed };
}

/** Whether two taps make a double tap. */
export function isDoubleTap(
  previous: { readonly point: Point; readonly t: number } | null,
  point: Point,
  t: number,
): boolean {
  if (!previous) return false;
  return (
    t - previous.t <= DOUBLE_TAP_MS &&
    distance(previous.point, point) <= DOUBLE_TAP_DISTANCE
  );
}

/** The next index in a list, not wrapping: the ends are ends. */
export function stepIndex(
  index: number,
  direction: number,
  count: number,
): number {
  return clamp(index + direction, 0, Math.max(0, count - 1));
}
