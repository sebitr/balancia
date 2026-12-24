import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { trackInputModality } from "@/components/motion/input-modality";
import { SlidingTray } from "./sliding-tray";

/** Three choices of 100px in a tray of 300, which jsdom will not lay out. */
const CHOICES = ["one", "two", "three"];

function Tray() {
  const [chosen, setChosen] = useState("one");
  return (
    <SlidingTray data-box="0 300" data-testid="tray" highlightClassName="">
      {CHOICES.map((choice, index) => (
        <button
          key={choice}
          data-box={`${index * 100} 100`}
          data-chosen={choice === chosen || undefined}
          onClick={() => setChosen(choice)}
        >
          {choice}
        </button>
      ))}
    </SlidingTray>
  );
}

const highlight = () => document.querySelector('[data-slot="tray-highlight"]');

const flights = vi.fn();

describe("the highlight in a tray", () => {
  let stop: () => void;

  beforeEach(() => {
    flights.mockClear();
    stop = trackInputModality();
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        // The highlight is wherever its own style has put it.
        const [left = 0, width = 0] = (
          this.dataset.box ??
          `${Number.parseFloat(this.style.translate)} ${Number.parseFloat(this.style.width)}`
        )
          .split(" ")
          .map(Number);
        return new DOMRect(left, 0, width, 30);
      },
    );
    HTMLElement.prototype.animate = flights.mockReturnValue({
      cancel: () => {},
    });
  });
  afterEach(() => {
    stop();
    vi.restoreAllMocks();
    Reflect.deleteProperty(HTMLElement.prototype, "animate");
  });

  it("stands under the choice, without travelling there on arrival", () => {
    render(<Tray />);
    expect(highlight()).toHaveStyle({
      translate: "0px 0px",
      width: "100px",
    });
    expect(screen.getByTestId("tray")).toHaveAttribute("data-sliding");
    expect(flights).not.toHaveBeenCalled();
  });

  it("travels from the old choice to the new one", () => {
    render(<Tray />);
    fireEvent.pointerDown(screen.getByText("three"));
    fireEvent.click(screen.getByText("three"));
    expect(highlight()).toHaveStyle({
      translate: "200px 0px",
    });
    expect(flights).toHaveBeenCalledOnce();
    expect(flights.mock.calls[0]?.[0]).toEqual([
      { transform: "translate(-200px, 0px) scale(1, 1)" },
      { transform: "none" },
    ]);
  });

  it("is simply there when the arrow keys chose", () => {
    render(<Tray />);
    fireEvent.keyDown(screen.getByText("one"), { key: "ArrowRight" });
    fireEvent.click(screen.getByText("two"));
    expect(highlight()).toHaveStyle({
      translate: "100px 0px",
    });
    expect(flights).not.toHaveBeenCalled();
  });
});

describe("a tray that cannot be measured", () => {
  it("leaves the choice to paint its own ground", () => {
    render(<Tray />);
    expect(highlight()).toBeNull();
    expect(screen.getByTestId("tray")).not.toHaveAttribute("data-sliding");
  });
});
