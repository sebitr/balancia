import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { markSaved, useJustSaved } from "./just-saved";

function List({ ids }: { ids: readonly string[] }) {
  const saved = useJustSaved(ids.map((id) => ({ id })));
  return <p>{saved ?? "none"}</p>;
}

const tick = (ms: number) => act(() => vi.advanceTimersByTime(ms));

describe("the entry that was just saved", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    // Nothing one test saved is still waiting for the next one's list.
    vi.runAllTimers();
    vi.useRealTimers();
  });

  it("waits for the list to have the row, and is spent once shown", () => {
    const { rerender } = render(<List ids={["old"]} />);
    act(() => markSaved("new"));
    expect(screen.getByText("none")).toBeInTheDocument();

    // The server's answer lands long after the drawer has closed.
    tick(5_000);
    rerender(<List ids={["new", "old"]} />);
    expect(screen.getByText("new")).toBeInTheDocument();

    tick(1_800);
    expect(screen.getByText("none")).toBeInTheDocument();
  });

  it("marks a list opened afterwards, once", () => {
    markSaved("new");
    const first = render(<List ids={["new"]} />);
    expect(screen.getByText("new")).toBeInTheDocument();
    tick(1_800);
    first.unmount();

    render(<List ids={["new"]} />);
    expect(screen.getByText("none")).toBeInTheDocument();
  });

  it("is no longer news a minute later", () => {
    markSaved("new");
    vi.advanceTimersByTime(60_000);
    render(<List ids={["new"]} />);
    expect(screen.getByText("none")).toBeInTheDocument();
  });

  it("moves to the newer of two saves in a row", () => {
    render(<List ids={["first", "second"]} />);
    act(() => markSaved("first"));
    tick(1_000);
    act(() => markSaved("second"));
    tick(1_000);
    expect(screen.getByText("second")).toBeInTheDocument();
    tick(800);
    expect(screen.getByText("none")).toBeInTheDocument();
  });
});
