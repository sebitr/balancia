import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fireEvent } from "@testing-library/react";
import { shouldAnimate, trackInputModality } from "./input-modality";

const marked = () => document.documentElement.dataset.input;

describe("how the reader last acted", () => {
  let stop: () => void;
  beforeEach(() => {
    stop = trackInputModality();
  });
  afterEach(() => stop());

  it("starts as a pointer, which is what a phone is", () => {
    expect(marked()).toBe("pointer");
    expect(shouldAnimate()).toBe(true);
  });

  it("stops animating at a key, and starts again at a press", () => {
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(marked()).toBe("keyboard");
    expect(shouldAnimate()).toBe(false);

    fireEvent.pointerDown(document.body);
    expect(marked()).toBe("pointer");
    expect(shouldAnimate()).toBe(true);
  });

  it("does not count a modifier held for a click", () => {
    fireEvent.keyDown(document.body, { key: "Meta" });
    expect(marked()).toBe("pointer");
  });

  it("leaves nothing behind when it stops", () => {
    fireEvent.keyDown(document.body, { key: "a" });
    stop();
    expect(marked()).toBeUndefined();
    expect(shouldAnimate()).toBe(true);
  });
});
