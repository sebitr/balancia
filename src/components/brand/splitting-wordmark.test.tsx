import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SplittingWordmark } from "./splitting-wordmark";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const splitting = () => document.querySelector("[data-splitting]");

/*
 * The mark is a link nearly everywhere, and a link grown to a finger's size
 * (`tap-target`) lies over what is in it: the pointer comes over the link and
 * never over the mark. In the desktop menu the logo simply stood still.
 */
describe("the mark that splits the bill", () => {
  it("starts when the pointer comes over the link it stands in", () => {
    render(
      <a href="/dashboard" aria-label="Home">
        <SplittingWordmark />
      </a>,
    );
    expect(splitting()).toBeNull();
    fireEvent.pointerEnter(screen.getByRole("link"), { pointerType: "mouse" });
    expect(splitting()).not.toBeNull();
    act(() => vi.advanceTimersByTime(1200));
    expect(splitting()).toBeNull();
  });

  it("starts by itself where it is not a link", () => {
    render(<SplittingWordmark data-testid="mark" />);
    fireEvent.pointerEnter(screen.getByTestId("mark"), {
      pointerType: "mouse",
    });
    expect(splitting()).not.toBeNull();
  });

  it("holds still for a finger, whose tap is a navigation", () => {
    render(
      <a href="/dashboard" aria-label="Home">
        <SplittingWordmark />
      </a>,
    );
    fireEvent.pointerEnter(screen.getByRole("link"), { pointerType: "touch" });
    expect(splitting()).toBeNull();
  });
});
