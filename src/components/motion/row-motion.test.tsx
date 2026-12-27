import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { trackInputModality } from "./input-modality";
import { leaveRow, RowMotion } from "./row-motion";

/** One day and what happened on it, as the phone's list draws them. */
type Day = readonly [date: string, ...ids: string[]];

const HEADING = 20;
const ROW = 50;

function List({
  days,
  arrived = null,
  list = "all",
  heading = HEADING,
}: {
  days: readonly Day[];
  arrived?: string | null;
  list?: string;
  heading?: number;
}) {
  return (
    <RowMotion list={list} arrived={arrived}>
      {days.map(([date, ...ids]) => (
        <section key={date} data-row-group={date} data-testid={date}>
          <h2 data-height={heading}>{date}</h2>
          <ul>
            {ids.map((id) => (
              <li key={id} data-row-id={id} data-height={ROW}>
                {id}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </RowMotion>
  );
}

/** Everything stacked from the top, which is all the layout a list has. */
function heightOf(element: Element): number {
  if (element instanceof HTMLElement && element.dataset.height) {
    return Number(element.dataset.height);
  }
  return [...element.children].reduce((sum, child) => sum + heightOf(child), 0);
}

const flights: { on: string; frames: PropertyIndexedKeyframes }[] = [];
const cancelled: string[] = [];
const nameOf = (element: Element) =>
  element instanceof HTMLElement
    ? (element.dataset.rowId ?? element.dataset.rowGroup ?? element.tagName)
    : "";
/** What moved, and how: `[["c", "0 50px"]]`. */
const moves = () =>
  flights.map(({ on, frames }) => [on, (frames.translate as string[])[0]]);

const LIST: Day[] = [
  ["monday", "a", "b", "c"],
  ["sunday", "d"],
  ["saturday", "e", "f"],
];

describe("the rows of a list", () => {
  let stop: () => void;

  beforeEach(() => {
    stop = trackInputModality();
    flights.length = 0;
    cancelled.length = 0;
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(
      function (this: HTMLElement) {
        let top = 0;
        let above = this.previousElementSibling;
        for (; above; above = above.previousElementSibling) {
          top += heightOf(above);
        }
        return top;
      },
    );
    vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(
      function (this: HTMLElement) {
        return this.parentElement;
      },
    );
    HTMLElement.prototype.animate = function (
      this: HTMLElement,
      frames: PropertyIndexedKeyframes,
    ) {
      const on = nameOf(this);
      flights.push({ on, frames });
      return { cancel: () => cancelled.push(on) } as unknown as Animation;
    } as typeof HTMLElement.prototype.animate;
  });
  afterEach(() => {
    stop();
    vi.restoreAllMocks();
    Reflect.deleteProperty(HTMLElement.prototype, "animate");
    Reflect.deleteProperty(HTMLElement.prototype, "getAnimations");
    document.querySelector("[data-slot=sheet-overlay]")?.remove();
  });

  describe("one that is deleted", () => {
    it("goes sideways at once, and the rest close the gap when it has gone", () => {
      const { rerender } = render(<List days={LIST} />);

      leaveRow("b");
      expect(moves()).toEqual([["b", "0 0"]]);
      expect(flights[0]!.frames).toEqual({
        opacity: [1, 0],
        translate: ["0 0", "12px 0"],
      });

      flights.length = 0;
      rerender(
        <List
          days={[["monday", "a", "c"], LIST[1]!, LIST[2]!]}
          arrived={null}
        />,
      );
      // The row below within its day, and each day below as one piece: the
      // heading and the card move together, and nothing inside them does.
      expect(moves()).toEqual([
        ["c", "0 50px"],
        ["sunday", "0 50px"],
        ["saturday", "0 50px"],
      ]);
    });

    it("takes its day with it when it was the last one there", () => {
      const { rerender } = render(<List days={LIST} />);

      leaveRow("d");
      expect(moves()).toEqual([["sunday", "0 0"]]);

      flights.length = 0;
      rerender(<List days={[LIST[0]!, LIST[2]!]} />);
      expect(moves()).toEqual([["saturday", "0 70px"]]);
    });

    it("comes back when the deletion is refused", () => {
      const { rerender } = render(<List days={LIST} />);

      const stay = leaveRow("b");
      stay();
      expect(cancelled).toEqual(["b"]);

      // Whatever takes it away later is not this deletion.
      flights.length = 0;
      rerender(<List days={[["monday", "a", "c"], LIST[1]!, LIST[2]!]} />);
      expect(flights).toEqual([]);
    });

    it("leaves the next page free to fill the end of the list", () => {
      const { rerender } = render(<List days={LIST} />);
      leaveRow("b");
      flights.length = 0;

      rerender(
        <List
          days={[["monday", "a", "c"], LIST[1]!, ["saturday", "e", "f", "g"]]}
        />,
      );
      expect(moves()).toEqual([
        ["c", "0 50px"],
        ["sunday", "0 50px"],
        ["saturday", "0 50px"],
      ]);
    });
  });

  describe("one that is added or put back", () => {
    it("slides in while the rest make room", () => {
      const { rerender } = render(<List days={LIST} />);

      rerender(
        <List
          days={[["monday", "a", "new", "b", "c"], LIST[1]!, LIST[2]!]}
          arrived="new"
        />,
      );
      expect(moves()).toEqual([
        ["new", "-12px 0"],
        ["b", "0 -50px"],
        ["c", "0 -50px"],
        ["sunday", "0 -50px"],
        ["saturday", "0 -50px"],
      ]);
      expect(flights[0]!.frames.opacity).toEqual([0, 1]);
    });

    it("brings its day with it when it is the first one there", () => {
      const { rerender } = render(<List days={[LIST[0]!, LIST[2]!]} />);

      rerender(<List days={LIST} arrived="d" />);
      expect(moves()).toEqual([
        ["sunday", "-12px 0"],
        ["saturday", "0 -70px"],
      ]);
    });

    it("moves once, however long the row stays marked", () => {
      const { rerender } = render(<List days={[LIST[0]!, LIST[2]!]} />);
      rerender(<List days={LIST} arrived="d" />);
      flights.length = 0;

      rerender(<List days={LIST} arrived="d" />);
      rerender(<List days={LIST} arrived={null} />);
      expect(flights).toEqual([]);
    });

    /** A drawer slides away over the list for 260ms after a save. */
    it("waits for whatever is over the list to be gone", () => {
      const started: number[] = [];
      HTMLElement.prototype.animate = ((
        _: unknown,
        options: KeyframeAnimationOptions,
      ) => {
        started.push(options.delay ?? 0);
        expect(options.fill).toBe("backwards");
        return { cancel: () => {} };
      }) as unknown as typeof HTMLElement.prototype.animate;
      const { rerender } = render(<List days={[LIST[0]!, LIST[2]!]} />);

      // The scrim of a sheet that is on its way out.
      const scrim = document.createElement("div");
      scrim.dataset.slot = "sheet-overlay";
      document.body.append(scrim);
      rerender(<List days={LIST} arrived="d" />);
      expect(started).toEqual([260, 260]);
    });

    it("replaces the entrance every row has of its own", () => {
      const own = vi.fn();
      HTMLElement.prototype.getAnimations = function (this: HTMLElement) {
        return [{ cancel: () => own(nameOf(this)) }] as unknown as Animation[];
      };
      const { rerender } = render(<List days={[LIST[0]!, LIST[2]!]} />);

      rerender(<List days={LIST} arrived="d" />);
      expect(own.mock.calls).toEqual([["d"]]);
    });
  });

  describe("nothing else moves them", () => {
    it("not the first look, saved row or not", () => {
      render(<List days={LIST} arrived="a" />);
      expect(flights).toEqual([]);
    });

    it("not somebody else's change", () => {
      const { rerender } = render(<List days={LIST} />);
      rerender(<List days={[["monday", "x", "a", "c"], LIST[2]!]} />);
      expect(flights).toEqual([]);
    });

    it("not a filter, even one that takes away a row on its way out", () => {
      const { rerender } = render(<List days={LIST} />);
      leaveRow("b");
      flights.length = 0;

      rerender(<List days={[["monday", "a", "c"]]} list="kind=expense" />);
      expect(flights).toEqual([]);
      // Nor is the deletion remembered into the list after that.
      rerender(<List days={LIST} list="all" />);
      rerender(<List days={[["monday", "a", "c"]]} list="all" />);
      expect(flights).toEqual([]);
    });

    it("not a filter that brings the saved row into view", () => {
      const { rerender } = render(
        <List days={[["monday", "a"]]} list="q=a" arrived={null} />,
      );
      rerender(<List days={LIST} list="all" arrived="b" />);
      expect(flights).toEqual([]);
    });

    it("not a list that was put in another order at the same time", () => {
      const { rerender } = render(<List days={LIST} />);
      leaveRow("b");
      flights.length = 0;
      rerender(<List days={[["monday", "c", "a"], LIST[1]!, LIST[2]!]} />);
      expect(flights).toEqual([]);
    });

    // `offsetTop` is rounded, and rounds another way once a day above has gone.
    it("not a row that is only a pixel from where it was", () => {
      const { rerender } = render(<List days={LIST} />);
      leaveRow("d");
      flights.length = 0;
      rerender(<List days={[LIST[0]!, LIST[2]!]} heading={HEADING + 1} />);
      expect(moves()).toEqual([["saturday", "0 69px"]]);
    });

    it("not the keyboard", () => {
      const { rerender } = render(<List days={LIST} />);
      fireEvent.keyDown(screen.getByText("a"), { key: "Enter" });

      leaveRow("b");
      rerender(<List days={[["monday", "a", "c"], LIST[1]!, LIST[2]!]} />);
      rerender(<List days={LIST} arrived="b" />);
      expect(flights).toEqual([]);
    });

    it("not a browser that cannot", () => {
      Reflect.deleteProperty(HTMLElement.prototype, "animate");
      const { rerender } = render(<List days={LIST} />);
      expect(() => leaveRow("b")()).not.toThrow();
      rerender(<List days={[LIST[0]!]} />);
      rerender(<List days={LIST} arrived="d" />);
      expect(screen.getByTestId("sunday")).toBeInTheDocument();
    });
  });

  it("stops listening when it goes", () => {
    render(<List days={LIST} />).unmount();
    leaveRow("b");
    expect(flights).toEqual([]);
  });
});
