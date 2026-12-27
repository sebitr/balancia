/**
 * How the reader last acted: with the keyboard, or with a finger or a mouse.
 *
 * A shortcut, an arrow key or Escape is pressed far more often than it is
 * looked at, and an animation on it only makes the app feel slower than the
 * hands. So nothing animates on its account: `globals.css` cuts every `motion-*`
 * surface to nothing under `<html data-input="keyboard">`, and an animation
 * started from script asks `shouldAnimate()` first.
 */
export type InputModality = "keyboard" | "pointer";

let modality: InputModality = "pointer";

/** Pressing one of these alone is not an action: Ctrl and a click is a click. */
const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock"]);

function set(next: InputModality): void {
  if (modality === next) return;
  modality = next;
  document.documentElement.dataset.input = next;
}

/**
 * Keeps `data-input` on `<html>` in step with the reader. On the capture phase,
 * so it is already right when the handler that opens something runs.
 */
export function trackInputModality(): () => void {
  const onKeyDown = (event: KeyboardEvent) => {
    if (!MODIFIERS.has(event.key)) set("keyboard");
  };
  const onPointerDown = () => set("pointer");
  const onPointerMove = (event: PointerEvent) => {
    // Browsers replay a motionless move after a scroll, to refresh what is
    // hovered. Only real travel means a hand is on the mouse.
    if (event.movementX !== 0 || event.movementY !== 0) set("pointer");
  };

  document.documentElement.dataset.input = modality;
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("pointerdown", onPointerDown, true);
  window.addEventListener("pointermove", onPointerMove, {
    capture: true,
    passive: true,
  });

  return () => {
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("pointerdown", onPointerDown, true);
    window.removeEventListener("pointermove", onPointerMove, true);
    modality = "pointer";
    delete document.documentElement.dataset.input;
  };
}

/** What the reader last acted with, for a change that depends on which. */
export function inputModality(): InputModality {
  return modality;
}

/** Whether a change should be animated at all, asked at the moment of it. */
export function shouldAnimate(): boolean {
  return (
    modality !== "keyboard" &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}
