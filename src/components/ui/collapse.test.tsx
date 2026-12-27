import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Collapse } from "./collapse";

function Section({ keepMounted }: { keepMounted?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-controls="more"
        onClick={() => setOpen((was) => !was)}
      >
        More
      </button>
      <Collapse id="more" open={open} keepMounted={keepMounted}>
        <a href="/somewhere">Inside</a>
      </Collapse>
    </>
  );
}

const toggle = () => fireEvent.click(screen.getByRole("button"));
/** What the trigger points at. */
const body = () => document.getElementById("more")!;
const section = () => body().closest("[data-slot=collapse]");

/**
 * jsdom has no animations, which is a browser with nothing to wait for. This
 * gives it one that ends when the test says.
 */
function withTransition() {
  let end: () => void = () => {};
  const finished = new Promise<void>((resolve) => {
    end = resolve;
  });
  Element.prototype.getAnimations = vi.fn(
    () => [{ finished }] as unknown as Animation[],
  );
  return () =>
    act(async () => {
      end();
      await finished;
    });
}

describe("a section that opens and closes", () => {
  afterEach(() => {
    // @ts-expect-error -- jsdom never had it.
    delete Element.prototype.getAnimations;
  });

  it("holds nothing while it is shut, and is still there to be pointed at", () => {
    render(<Section />);

    expect(screen.queryByText("Inside")).not.toBeInTheDocument();
    // An `aria-controls` that names nothing is worse than none.
    expect(body()).toBeInTheDocument();
  });

  it("shows its content, and takes it away again", () => {
    render(<Section />);

    toggle();
    expect(screen.getByRole("link", { name: "Inside" })).toBeInTheDocument();
    expect(section()).toHaveAttribute("data-state", "open");

    toggle();
    expect(screen.queryByText("Inside")).not.toBeInTheDocument();
    expect(section()).toHaveAttribute("data-state", "closed");
  });

  it("keeps the content until it has finished closing, out of reach", async () => {
    render(<Section />);
    toggle();
    const finish = withTransition();

    toggle();
    expect(screen.getByText("Inside")).toBeInTheDocument();
    // On its way out already: no Tab lands in it and nothing reads it.
    expect(body()).toHaveAttribute("inert");

    await finish();
    expect(screen.queryByText("Inside")).not.toBeInTheDocument();
  });

  it("clips only while it moves, so a focus ring at the edge is whole", async () => {
    const finish = withTransition();
    render(<Section />);

    toggle();
    expect(body()).toHaveAttribute("data-clipped");

    await finish();
    expect(body()).not.toHaveAttribute("data-clipped");
    expect(body()).not.toHaveAttribute("inert");
  });

  it("stays open when it is opened again on its way out", async () => {
    render(<Section />);
    toggle();
    const finish = withTransition();

    toggle();
    toggle();
    await finish();

    expect(screen.getByRole("link", { name: "Inside" })).toBeInTheDocument();
    expect(body()).not.toHaveAttribute("inert");
  });

  it("can keep what it holds, inert, for content that is not made twice", () => {
    render(<Section keepMounted />);

    expect(screen.getByText("Inside")).toBeInTheDocument();
    expect(body()).toHaveAttribute("inert");
    expect(body()).toHaveAttribute("data-clipped");
  });
});
