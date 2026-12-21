"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import {
  FIT,
  NO_INSETS,
  clampTransform,
  effectiveInsets,
  fitBox,
  distance,
  dismissProgress,
  dragAxis,
  fitSize,
  isDoubleTap,
  isZoomed,
  midpoint,
  panBy,
  pinch,
  releaseVelocity,
  scrimOpacity,
  shouldDismiss,
  stepZoom,
  swipeDirection,
  swipeOffset,
  toggleZoom,
  wheelFactor,
  zoomAbout,
  DOUBLE_TAP_MS,
  type Insets,
  type Point,
  type Sample,
  type Size,
  type Transform,
} from "./pan-zoom-math";

/**
 * Pinch, wheel, drag, double tap, swipe and pull-to-close on one element.
 *
 * Pointer events only, so a finger, a pen and a mouse go through one path, and
 * every pointer is captured on the stage so a drag that leaves it keeps being
 * heard. The stage carries `touch-action: none`: without it the browser would
 * take a pinch for its own page zoom and a vertical drag for a scroll.
 *
 * What a gesture is allowed to become is decided once, when it leaves the
 * slop, and held until every finger is up:
 *
 *  - zoomed in, one finger pans. It never navigates and never closes — the
 *    reader is looking at a corner of a receipt, and reaching the edge of it
 *    must not throw them to the next one.
 *  - at fit, one finger swipes sideways between pictures or pulls down to
 *    close, following the finger and springing back if let go short.
 *  - two fingers pinch, and a pinch is spent once it starts: lifting one
 *    finger does not turn the other into a swipe or a pull, so a pinch out
 *    that ends with a drift downward never closes the viewer.
 *
 * The maths is in `pan-zoom-math.ts`, where it is tested. This file is the
 * part jsdom cannot drive: which event leads to which function.
 */

export interface PanZoomOptions {
  /** The picture's own size, `0×0` until it has loaded. */
  readonly natural: Size;
  /**
   * The chrome over the stage's top and bottom. The picture fits between
   * them; zoomed in, it may use the whole stage. See `pan-zoom-math.ts`.
   */
  readonly insets?: Insets;
  readonly hasPrevious: boolean;
  readonly hasNext: boolean;
  /** Changes when the picture does; the zoom goes back to fit. */
  readonly resetKey: string | number | null;
  readonly onNavigate: (direction: -1 | 1) => void;
  readonly onDismiss: () => void;
  /** A single tap from a finger or a pen, once it is sure not to be a double. */
  readonly onTap: () => void;
  /** A finger zoomed in: the viewer gets its controls out of the way. */
  readonly onTouchZoom: () => void;
}

/** The phase a pointer gesture is in. */
type Mode =
  "idle" | "pending" | "pan" | "swipe" | "dismiss" | "pinch" | "spent";

export interface PanZoom {
  /** Attach to the stage, the element the gestures are heard on. */
  readonly stageRef: (element: HTMLElement | null) => void;
  readonly transform: Transform;
  /**
   * The insets the picture is fitted between — the ones given, or none on a
   * stage too short to spare them. Draw the picture's box with these.
   */
  readonly insets: Insets;
  /** The swipe or pull in progress, added on top of the transform. */
  readonly offset: Point;
  /** The scrim's opacity, which falls as the picture is pulled away. */
  readonly scrim: number;
  /** True while the picture eases back to rest, for the transition. */
  readonly settling: boolean;
  readonly zoomed: boolean;
  readonly zoomIn: () => void;
  readonly zoomOut: () => void;
  readonly fit: () => void;
  readonly pan: (delta: Point) => void;
}

const REST: Point = { x: 0, y: 0 };

/** How long an ease back to rest takes, in ms; the viewer's transition. */
export const SETTLE_MS = 250;

export function usePanZoom(options: PanZoomOptions): PanZoom {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [stage, setStage] = useState<Size>({ width: 0, height: 0 });
  const [stored, setTransform] = useState<Transform>(FIT);
  const [offset, setOffset] = useState<Point>(REST);
  const [settling, setSettling] = useState(false);

  const insets = effectiveInsets(stage, options.insets ?? NO_INSETS);
  const fitted = fitSize(options.natural, fitBox(stage, insets));
  // Held to the stage as it is now, not as it was when the transform was
  // set: a phone turned on its side while zoomed shows no gap at the edge.
  // Deriving it here rather than writing it back in an effect saves a render.
  const transform = clampTransform(stored, fitted, stage, insets);

  // Bound once per element; these keep the listeners reading current values.
  const latest = useRef({ options, stage, transform, insets });
  useEffect(() => {
    latest.current = { options, stage, transform, insets };
  });

  const fittedRef = useRef(fitted);
  useEffect(() => {
    fittedRef.current = fitted;
  });

  /**
   * Let the next change of transform or offset ease rather than jump, for as
   * long as an ease takes. A finger's own movement never eases — the picture
   * stays under it — but a spring back, a double tap and a key do.
   */
  const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const ease = useCallback(() => {
    clearTimeout(settleTimer.current);
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setSettling(false);
      return;
    }
    setSettling(true);
    settleTimer.current = setTimeout(() => setSettling(false), SETTLE_MS);
  }, []);
  const still = useCallback(() => {
    clearTimeout(settleTimer.current);
    setSettling(false);
  }, []);
  useEffect(() => () => clearTimeout(settleTimer.current), []);

  // A new picture starts at fit, with nothing left mid-gesture.
  const [lastKey, setLastKey] = useState(options.resetKey);
  if (lastKey !== options.resetKey) {
    setLastKey(options.resetKey);
    setTransform(FIT);
    setOffset(REST);
    setSettling(false);
  }

  // The stage's size, kept current through rotation and window resizes.
  useEffect(() => {
    if (!element) return;
    const measure = () => {
      const rect = element.getBoundingClientRect();
      setStage((previous) =>
        previous.width === rect.width && previous.height === rect.height
          ? previous
          : { width: rect.width, height: rect.height },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);

  useEffect(() => {
    if (!element) return;

    const pointers = new Map<number, Point>();
    let mode: Mode = "idle";
    let start: Point = REST;
    let startTransform: Transform = FIT;
    let startDistance = 0;
    let startMid: Point = REST;
    let samples: Sample[] = [];
    let lastTap: { point: Point; t: number } | null = null;
    let tapTimer: ReturnType<typeof setTimeout> | undefined;

    /** A client position, from the fit box's centre. */
    const local = (event: { clientX: number; clientY: number }): Point => {
      const rect = element.getBoundingClientRect();
      const { insets: used } = latest.current;
      return {
        x: event.clientX - (rect.left + rect.width / 2),
        y:
          event.clientY -
          (rect.top + rect.height / 2 + (used.top - used.bottom) / 2),
      };
    };

    /** Put the offset back to rest, easing unless motion is reduced. */
    const springBack = () => {
      ease();
      setOffset(REST);
    };

    const twoPointers = (): [Point, Point] => {
      const [a, b] = [...pointers.values()];
      return [a, b];
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      element.setPointerCapture?.(event.pointerId);
      const point = local(event);
      pointers.set(event.pointerId, point);

      if (pointers.size === 1) {
        mode = "pending";
        start = point;
        startTransform = latest.current.transform;
        samples = [{ ...point, t: event.timeStamp }];
        still();
        return;
      }

      if (pointers.size === 2) {
        // A second finger turns whatever the first was doing into a pinch,
        // and puts back anything it had started to swipe or pull.
        if (mode === "swipe" || mode === "dismiss") setOffset(REST);
        mode = "pinch";
        const [a, b] = twoPointers();
        startDistance = distance(a, b);
        startMid = midpoint(a, b);
        startTransform = latest.current.transform;
        clearTimeout(tapTimer);
        lastTap = null;
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      if (!pointers.has(event.pointerId)) return;
      const point = local(event);
      pointers.set(event.pointerId, point);
      const { options: current, stage: size, insets: used } = latest.current;
      const box = fittedRef.current;

      if (mode === "pinch" && pointers.size >= 2) {
        const [a, b] = twoPointers();
        const next = pinch(
          startTransform,
          startDistance,
          startMid,
          distance(a, b),
          midpoint(a, b),
          box,
          size,
          used,
        );
        setTransform(next);
        if (isZoomed(next) && event.pointerType !== "mouse")
          current.onTouchZoom();
        return;
      }

      if (pointers.size !== 1) return;
      samples.push({ ...point, t: event.timeStamp });
      if (samples.length > 20) samples = samples.slice(-20);
      const delta = { x: point.x - start.x, y: point.y - start.y };

      if (mode === "pending") {
        const axis = dragAxis(delta);
        if (!axis) return;
        if (isZoomed(startTransform)) {
          mode = "pan";
        } else if (event.pointerType === "mouse") {
          // A mouse has no swipe or pull idiom; dragging at fit does nothing,
          // so a text selection or a careless click never changes picture.
          mode = "spent";
          return;
        } else {
          mode = axis === "horizontal" ? "swipe" : "dismiss";
        }
        clearTimeout(tapTimer);
        lastTap = null;
      }

      if (mode === "pan") {
        setTransform(panBy(startTransform, delta, box, size, used));
      } else if (mode === "swipe") {
        setOffset({
          x: swipeOffset(delta.x, current.hasPrevious, current.hasNext),
          y: 0,
        });
      } else if (mode === "dismiss") {
        setOffset({ x: 0, y: delta.y });
      }
    };

    const onPointerUp = (event: PointerEvent) => {
      if (!pointers.has(event.pointerId)) return;
      const point = local(event);
      pointers.delete(event.pointerId);
      element.releasePointerCapture?.(event.pointerId);
      const { options: current, stage: size } = latest.current;

      if (mode === "pinch") {
        // One finger left on the glass is the end of a pinch, not the start
        // of a swipe: it is spent until every finger is up.
        mode = pointers.size === 0 ? "idle" : "spent";
        return;
      }
      if (pointers.size > 0) return;

      const delta = { x: point.x - start.x, y: point.y - start.y };
      const velocity = releaseVelocity(samples, event.timeStamp);

      if (mode === "pending") {
        mode = "idle";
        const now = event.timeStamp;
        if (isDoubleTap(lastTap, point, now)) {
          clearTimeout(tapTimer);
          lastTap = null;
          const next = toggleZoom(
            latest.current.transform,
            point,
            fittedRef.current,
            size,
            latest.current.insets,
          );
          if (isZoomed(next) && event.pointerType !== "mouse") {
            current.onTouchZoom();
          }
          ease();
          setTransform(next);
          return;
        }
        lastTap = { point, t: now };
        if (event.pointerType !== "mouse") {
          // Wait to be sure the tap is not the first half of a double.
          clearTimeout(tapTimer);
          tapTimer = setTimeout(
            () => latest.current.options.onTap(),
            DOUBLE_TAP_MS,
          );
        }
        return;
      }

      const ended = mode;
      mode = "idle";

      if (ended === "swipe") {
        const direction = swipeDirection(
          delta.x,
          velocity.x,
          size.width,
          current.hasPrevious,
          current.hasNext,
        );
        if (direction !== 0) {
          setOffset(REST);
          current.onNavigate(direction);
        } else {
          springBack();
        }
        return;
      }

      if (ended === "dismiss") {
        if (shouldDismiss(delta.y, velocity.y, size.height)) {
          current.onDismiss();
        } else {
          springBack();
        }
      }
    };

    const onPointerCancel = (event: PointerEvent) => {
      pointers.delete(event.pointerId);
      element.releasePointerCapture?.(event.pointerId);
      if (mode === "swipe" || mode === "dismiss") springBack();
      mode = pointers.size === 0 ? "idle" : "spent";
    };

    const onWheel = (event: WheelEvent) => {
      // Inside the viewer a wheel is a zoom, never a scroll of the page behind.
      event.preventDefault();
      const factor = wheelFactor(
        event.deltaY,
        event.deltaMode,
        event.ctrlKey,
        latest.current.stage.height,
      );
      const anchor = local(event);
      setTransform((currentTransform) =>
        zoomAbout(
          currentTransform,
          currentTransform.scale * factor,
          anchor,
          fittedRef.current,
          latest.current.stage,
          latest.current.insets,
        ),
      );
    };

    element.addEventListener("pointerdown", onPointerDown);
    element.addEventListener("pointermove", onPointerMove);
    element.addEventListener("pointerup", onPointerUp);
    element.addEventListener("pointercancel", onPointerCancel);
    element.addEventListener("wheel", onWheel, { passive: false });

    return () => {
      clearTimeout(tapTimer);
      element.removeEventListener("pointerdown", onPointerDown);
      element.removeEventListener("pointermove", onPointerMove);
      element.removeEventListener("pointerup", onPointerUp);
      element.removeEventListener("pointercancel", onPointerCancel);
      element.removeEventListener("wheel", onWheel);
    };
  }, [element, ease, still]);

  const zoomIn = useCallback(() => {
    ease();
    setTransform((current) =>
      stepZoom(
        current,
        1,
        fittedRef.current,
        latest.current.stage,
        latest.current.insets,
      ),
    );
  }, [ease]);

  const zoomOut = useCallback(() => {
    ease();
    setTransform((current) =>
      stepZoom(
        current,
        -1,
        fittedRef.current,
        latest.current.stage,
        latest.current.insets,
      ),
    );
  }, [ease]);

  const fit = useCallback(() => {
    ease();
    setTransform(FIT);
  }, [ease]);

  const pan = useCallback(
    (delta: Point) => {
      ease();
      setTransform((current) =>
        panBy(
          current,
          delta,
          fittedRef.current,
          latest.current.stage,
          latest.current.insets,
        ),
      );
    },
    [ease],
  );

  const progress = offset.y !== 0 ? dismissProgress(offset.y, stage.height) : 0;

  return {
    stageRef: setElement,
    transform,
    insets,
    offset,
    scrim: scrimOpacity(progress),
    settling,
    zoomed: isZoomed(transform),
    zoomIn,
    zoomOut,
    fit,
    pan,
  };
}
