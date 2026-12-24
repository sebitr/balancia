import { afterEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { trackInputModality } from "@/components/motion/input-modality";
import { BusyLabel } from "./busy-label";

const label = () => document.querySelector('[data-slot="busy-label"]');

describe("a button's label", () => {
  let stop: (() => void) | undefined;
  afterEach(() => stop?.());

  it("keeps its words, and puts the spinner where the icon was", () => {
    const icon = <svg data-testid="icon" />;
    const { rerender } = render(
      <BusyLabel busy={false} icon={icon}>
        Create
      </BusyLabel>,
    );
    expect(screen.getByTestId("icon")).toBeInTheDocument();
    expect(label()).not.toHaveClass("motion-swap");

    rerender(
      <BusyLabel busy icon={icon}>
        Create
      </BusyLabel>,
    );
    expect(screen.queryByTestId("icon")).not.toBeInTheDocument();
    expect(label()?.querySelector(".animate-spin")).toBeInTheDocument();
    expect(label()).toHaveTextContent("Create");
    expect(label()).toHaveClass("motion-swap");
  });

  it("says what it is doing where there is a word for it", () => {
    render(
      <BusyLabel busy busyLabel="Saving…">
        Save
      </BusyLabel>,
    );
    expect(label()).toHaveTextContent("Saving…");
  });

  it("changes at once when it was the keyboard that asked", () => {
    stop = trackInputModality();
    const { rerender } = render(<BusyLabel busy={false}>Save</BusyLabel>);
    fireEvent.keyDown(document.body, { key: "Enter" });
    rerender(<BusyLabel busy>Save</BusyLabel>);
    expect(label()).not.toHaveClass("motion-swap");
  });
});
