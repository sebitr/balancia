import { StrictMode, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { renderWithIntl } from "../../../tests/helpers/intl";
import { HISTORY_KEY, ImageViewer, type ViewerItem } from "./image-viewer";

/**
 * The viewer as a reader meets it: opened from a button, moved through with
 * the keyboard, zoomed, closed, and focus back where it started.
 *
 * jsdom has no layout and no fingers. The pointer tests below drive the
 * wiring — which gesture is allowed to become what — on a stage with no size;
 * the distances and thresholds themselves are in `pan-zoom-math.test.ts`, and
 * how a real pinch feels can only be checked on a device.
 */

const ITEMS: ViewerItem[] = [
  {
    id: "a",
    src: "/api/attachments/a/download",
    name: "till-slip.jpg",
    contentType: "image/jpeg",
  },
  {
    id: "b",
    src: "/api/attachments/b/download",
    name: "taxi.png",
    contentType: "image/png",
  },
  {
    id: "c",
    src: "/api/attachments/c/download",
    name: "hotel.webp",
    contentType: "image/webp",
  },
];

function Harness({
  items = ITEMS,
  details,
  onIndexChange,
}: {
  items?: ViewerItem[];
  details?: React.ReactNode;
  onIndexChange?: (index: number) => void;
}) {
  const [index, setIndex] = useState<number | null>(null);
  return (
    <>
      <button type="button" onClick={() => setIndex(0)}>
        Open receipt
      </button>
      <ImageViewer
        items={items}
        index={index}
        onIndexChange={(next) => {
          onIndexChange?.(next);
          setIndex(next);
        }}
        onClose={() => setIndex(null)}
        details={details}
      />
    </>
  );
}

async function openViewer(ui = <Harness />) {
  const user = userEvent.setup();
  renderWithIntl(ui);
  const opener = screen.getByRole("button", { name: "Open receipt" });
  await user.click(opener);
  const dialog = await screen.findByRole("dialog");
  return { user, opener, dialog };
}

function stage(): HTMLElement {
  const element = document.querySelector<HTMLElement>(
    '[data-slot="image-viewer-stage"]',
  );
  if (!element) throw new Error("no stage");
  return element;
}

function picture(): HTMLImageElement {
  const element = stage().querySelector("img");
  if (!element) throw new Error("no picture");
  return element;
}

beforeEach(() => {
  window.history.replaceState(null, "");
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the image viewer", () => {
  it("is named after the file and says how to use it", async () => {
    const { dialog } = await openViewer();
    expect(dialog).toHaveAccessibleName("till-slip.jpg");
    expect(dialog).toHaveAccessibleDescription(
      "Move between the 3 images with ← and →. Zoom with + and −, fit to the screen with 0, close with Escape.",
    );
    expect(screen.getByText("1 of 3")).toBeInTheDocument();
  });

  it("moves with the arrow keys, closes with Escape, and gives focus back to its opener", async () => {
    const onIndexChange = vi.fn();
    const { user, opener } = await openViewer(
      <Harness onIndexChange={onIndexChange} />,
    );

    await user.keyboard("{ArrowRight}");
    expect(onIndexChange).toHaveBeenLastCalledWith(1);
    expect(screen.getByRole("dialog")).toHaveAccessibleName("taxi.png");
    expect(screen.getByText("2 of 3")).toBeInTheDocument();

    await user.keyboard("{ArrowRight}{ArrowRight}");
    // The last picture is the end: no wrap back to the first.
    expect(screen.getByRole("dialog")).toHaveAccessibleName("hotel.webp");

    await user.keyboard("{ArrowLeft}");
    expect(screen.getByRole("dialog")).toHaveAccessibleName("taxi.png");

    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(opener).toHaveFocus();
  });

  it("closes from its close button", async () => {
    const { user, opener } = await openViewer();
    await user.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(opener).toHaveFocus();
  });

  it("zooms with + and −, goes back to fit with 0, and pans rather than moves while zoomed", async () => {
    const onIndexChange = vi.fn();
    const { user } = await openViewer(
      <Harness onIndexChange={onIndexChange} />,
    );

    expect(stage()).not.toHaveAttribute("data-zoomed");
    expect(picture().style.transform).toContain("scale(1)");

    await user.keyboard("+");
    expect(stage()).toHaveAttribute("data-zoomed");
    expect(picture().style.transform).toContain("scale(1.5)");

    await user.keyboard("=");
    expect(picture().style.transform).toContain("scale(2.25)");

    // Zoomed in, the arrows move the picture and never change it.
    await user.keyboard("{ArrowRight}{ArrowLeft}{ArrowUp}{ArrowDown}");
    expect(onIndexChange).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toHaveAccessibleName("till-slip.jpg");

    await user.keyboard("-");
    expect(picture().style.transform).toContain("scale(1.5)");

    await user.keyboard("0");
    expect(stage()).not.toHaveAttribute("data-zoomed");
    expect(picture().style.transform).toContain("scale(1)");

    // Out from fit goes nowhere: never smaller than the whole picture.
    await user.keyboard("-");
    expect(picture().style.transform).toContain("scale(1)");
  });

  it("zooms from the zoom pill, which shows how far in it is", async () => {
    const { user } = await openViewer();
    const zoomOut = screen.getByRole("button", { name: "Zoom out" });
    expect(zoomOut).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(stage()).toHaveAttribute("data-zoomed");
    expect(
      screen.getByRole("button", { name: "Fit to screen" }),
    ).toHaveTextContent("150%");
    expect(zoomOut).toBeEnabled();

    await user.click(screen.getByRole("button", { name: "Fit to screen" }));
    expect(stage()).not.toHaveAttribute("data-zoomed");
    expect(
      screen.getByRole("button", { name: "Fit to screen" }),
    ).toHaveTextContent("Fit");
  });

  it("starts each picture at fit", async () => {
    const { user } = await openViewer();
    await user.keyboard("+");
    await user.click(screen.getByRole("button", { name: "Next image" }));
    expect(screen.getByRole("dialog")).toHaveAccessibleName("taxi.png");
    expect(stage()).not.toHaveAttribute("data-zoomed");
  });

  it("marks the picture on show in the thumbnails and moves to another", async () => {
    const { user } = await openViewer();
    const thumbnails = screen.getByRole("navigation", { name: "Images" });
    const current = screen.getByRole("button", { name: "Show till-slip.jpg" });
    expect(current).toHaveAttribute("aria-current", "true");
    expect(thumbnails).toContainElement(current);
    // From `lg` the strip moves onto the stage's foot rather than going away.
    expect(thumbnails.className).toContain("lg:absolute");
    expect(thumbnails.className).not.toContain("lg:hidden");

    await user.click(screen.getByRole("button", { name: "Show hotel.webp" }));
    expect(screen.getByRole("dialog")).toHaveAccessibleName("hotel.webp");
    expect(
      screen.getByRole("button", { name: "Show hotel.webp" }),
    ).toHaveAttribute("aria-current", "true");
    expect(
      screen.getByRole("button", { name: "Show till-slip.jpg" }),
    ).not.toHaveAttribute("aria-current");
  });

  it("disables the arrow buttons at the ends", async () => {
    const { user } = await openViewer();
    expect(
      screen.getByRole("button", { name: "Previous image" }),
    ).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Show hotel.webp" }));
    expect(screen.getByRole("button", { name: "Next image" })).toBeDisabled();
  });

  it("offers the file to download and, separately, the original in a new tab", async () => {
    await openViewer();
    const download = screen.getByRole("link", { name: "Download" });
    expect(download).toHaveAttribute("href", ITEMS[0].src);
    expect(download).toHaveAttribute("download", "till-slip.jpg");

    const original = screen.getByRole("link", { name: "Open original" });
    expect(original).toHaveAttribute("href", ITEMS[0].src);
    expect(original).toHaveAttribute("target", "_blank");
    expect(original).toHaveAttribute("rel", "noopener");
  });

  it("shows a skeleton until the picture has loaded, then the picture", async () => {
    await openViewer();
    expect(screen.getByRole("status")).toHaveTextContent("Loading the image");
    expect(picture()).toHaveClass("opacity-0");

    Object.defineProperty(picture(), "naturalWidth", { value: 3000 });
    Object.defineProperty(picture(), "naturalHeight", { value: 4000 });
    fireEvent.load(picture());

    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(picture()).toHaveClass("opacity-100");
    expect(picture()).toHaveAccessibleName("till-slip.jpg");
  });

  it("says when the browser cannot show a picture, and offers it to download", async () => {
    await openViewer(
      <Harness
        items={[
          {
            id: "heic",
            src: "/api/attachments/heic/download",
            name: "IMG_0042.HEIC",
            contentType: "image/heic",
          },
        ]}
      />,
    );
    fireEvent.error(picture());

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("This image can’t be shown here.");
    const links = screen.getAllByRole("link", { name: "Download" });
    // The fallback's own, and the top bar's.
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link).toHaveAttribute("href", "/api/attachments/heic/download");
    }
  });

  it("draws no counter, thumbnails or arrows for a single picture", async () => {
    await openViewer(<Harness items={[ITEMS[0]]} />);
    expect(screen.queryByText("1 of 1")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("navigation", { name: "Images" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Next image" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("dialog")).toHaveAccessibleDescription(
      "Zoom with + and −, fit to the screen with 0, close with Escape.",
    );
  });

  it("draws the details it is given, once", async () => {
    await openViewer(<Harness details={<p>Dinner at Rosa’s · €84.00</p>} />);
    const region = screen.getByRole("region", { name: "Details" });
    expect(region).toHaveTextContent("Dinner at Rosa’s · €84.00");
    expect(screen.getAllByText("Dinner at Rosa’s · €84.00")).toHaveLength(1);
  });
});

describe("Back and the viewer", () => {
  it("pushes one history entry when it opens, at the same address", async () => {
    const before = window.location.href;
    const push = vi.spyOn(window.history, "pushState");
    await openViewer();
    expect(push).toHaveBeenCalledTimes(1);
    expect(
      (window.history.state as Record<string, unknown>)[HISTORY_KEY],
    ).toBeTruthy();
    expect(window.location.href).toBe(before);
  });

  it("pushes only one under strict mode's double effects", async () => {
    const push = vi.spyOn(window.history, "pushState");
    const back = vi.spyOn(window.history, "back");
    await openViewer(
      <StrictMode>
        <Harness />
      </StrictMode>,
    );
    // Let any cleanup the double run scheduled have its turn.
    await act(async () => {
      await Promise.resolve();
    });
    expect(push).toHaveBeenCalledTimes(1);
    // Nor did the first run's cleanup take the entry back off.
    expect(back).not.toHaveBeenCalled();
    expect(
      (window.history.state as Record<string, unknown>)[HISTORY_KEY],
    ).toBeTruthy();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("closes on Back without leaving the page", async () => {
    const { opener } = await openViewer();
    const back = vi.spyOn(window.history, "back");

    await act(async () => {
      window.history.back();
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    // The one Back the reader pressed, and none of the viewer's own on top.
    await act(async () => {
      await Promise.resolve();
    });
    expect(back).toHaveBeenCalledTimes(1);
    expect(opener).toHaveFocus();
  });

  it("takes its entry back once when closed another way", async () => {
    const { user } = await openViewer(
      <StrictMode>
        <Harness />
      </StrictMode>,
    );
    const back = vi.spyOn(window.history, "back");

    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(back).toHaveBeenCalledTimes(1));
    // And going back over it does not reopen or re-close anything.
    await waitFor(() =>
      expect(
        (window.history.state as Record<string, unknown> | null)?.[HISTORY_KEY],
      ).toBeUndefined(),
    );
    expect(back).toHaveBeenCalledTimes(1);
  });
});

describe("gestures on the stage", () => {
  const touch = { pointerType: "touch", isPrimary: true };

  function drag(
    from: { x: number; y: number },
    to: { x: number; y: number },
    pointerType = "touch",
    pointerId = 1,
  ) {
    const init = { pointerType, pointerId, button: 0 };
    fireEvent.pointerDown(stage(), {
      ...init,
      clientX: from.x,
      clientY: from.y,
    });
    fireEvent.pointerMove(stage(), {
      ...init,
      clientX: (from.x + to.x) / 2,
      clientY: (from.y + to.y) / 2,
    });
    fireEvent.pointerMove(stage(), { ...init, clientX: to.x, clientY: to.y });
    fireEvent.pointerUp(stage(), { ...init, clientX: to.x, clientY: to.y });
  }

  it("carries touch-action: none, so the browser leaves the gestures to it", async () => {
    await openViewer();
    expect(stage()).toHaveClass("touch-none");
  });

  it("swipes to the next picture at fit", async () => {
    await openViewer();
    drag({ x: 300, y: 400 }, { x: 60, y: 405 });
    expect(screen.getByRole("dialog")).toHaveAccessibleName("taxi.png");
  });

  it("does not swipe while zoomed: the drag pans", async () => {
    const { user } = await openViewer();
    await user.keyboard("+");
    drag({ x: 300, y: 400 }, { x: 60, y: 405 });
    expect(screen.getByRole("dialog")).toHaveAccessibleName("till-slip.jpg");
    expect(stage()).toHaveAttribute("data-zoomed");
  });

  it("does not close on a pull down while zoomed", async () => {
    const { user } = await openViewer();
    await user.keyboard("+");
    drag({ x: 200, y: 100 }, { x: 205, y: 700 });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("closes on a pull down at fit", async () => {
    const { opener } = await openViewer();
    drag({ x: 200, y: 100 }, { x: 205, y: 700 });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(opener).toHaveFocus();
  });

  it("never turns the end of a pinch into a pull down", async () => {
    await openViewer();
    const one = { ...touch, pointerId: 1 };
    const two = { ...touch, pointerId: 2 };
    fireEvent.pointerDown(stage(), { ...one, clientX: 150, clientY: 300 });
    fireEvent.pointerDown(stage(), { ...two, clientX: 250, clientY: 300 });
    fireEvent.pointerMove(stage(), { ...two, clientX: 350, clientY: 300 });
    expect(stage()).toHaveAttribute("data-zoomed");
    // One finger lifts; the other drags all the way down the screen.
    fireEvent.pointerUp(stage(), { ...two, clientX: 350, clientY: 300 });
    fireEvent.pointerMove(stage(), { ...one, clientX: 150, clientY: 500 });
    fireEvent.pointerMove(stage(), { ...one, clientX: 150, clientY: 900 });
    fireEvent.pointerUp(stage(), { ...one, clientX: 150, clientY: 900 });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toHaveAccessibleName("till-slip.jpg");
  });

  it("does not swipe with a mouse", async () => {
    await openViewer();
    drag({ x: 300, y: 400 }, { x: 60, y: 405 }, "mouse");
    expect(screen.getByRole("dialog")).toHaveAccessibleName("till-slip.jpg");
  });

  it("zooms on a double tap and back to fit on another", async () => {
    await openViewer();
    const tap = (x: number) => {
      fireEvent.pointerDown(stage(), {
        ...touch,
        pointerId: 1,
        clientX: x,
        clientY: 200,
      });
      fireEvent.pointerUp(stage(), {
        ...touch,
        pointerId: 1,
        clientX: x,
        clientY: 200,
      });
    };
    tap(100);
    tap(102);
    expect(stage()).toHaveAttribute("data-zoomed");
    expect(picture().style.transform).toContain("scale(2.5)");
    tap(100);
    tap(101);
    expect(stage()).not.toHaveAttribute("data-zoomed");
  });

  it("toggles its controls on a single tap, once it is sure it was not a double", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await openViewer();
    const viewer = screen.getByRole("dialog");
    expect(viewer).toHaveAttribute("data-chrome", "shown");

    fireEvent.pointerDown(stage(), {
      ...touch,
      pointerId: 1,
      clientX: 100,
      clientY: 200,
    });
    fireEvent.pointerUp(stage(), {
      ...touch,
      pointerId: 1,
      clientX: 100,
      clientY: 200,
    });
    // Not yet: a second tap could still make it a double.
    expect(viewer).toHaveAttribute("data-chrome", "shown");

    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    expect(viewer).toHaveAttribute("data-chrome", "hidden");
  });

  it("zooms on the wheel and never scrolls the page behind", async () => {
    await openViewer();
    const event = new WheelEvent("wheel", {
      deltaY: -200,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      stage().dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    expect(stage()).toHaveAttribute("data-zoomed");
  });
});

describe("the picture between the chrome", () => {
  /**
   * jsdom lays nothing out, so each piece of chrome is given the box it has
   * on a 390×844 phone: a 76px top bar and a 300px foot of thumbnails and
   * summary. The zoom pill is not drawn there, and has no box.
   */
  function layOut(boxes: Record<string, [number, number, number, number]>) {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      function (this: Element) {
        const slot = this.getAttribute("data-slot") ?? "";
        const [left, top, width, height] = boxes[slot] ?? [0, 0, 0, 0];
        return DOMRect.fromRect({ x: left, y: top, width, height });
      },
    );
  }

  const PHONE = {
    "image-viewer-column": [0, 0, 390, 844],
    "image-viewer-stage": [0, 0, 390, 844],
    "image-viewer-top": [0, 0, 390, 76],
    "image-viewer-foot": [0, 544, 390, 300],
  } as Record<string, [number, number, number, number]>;

  it("fits the picture below the top bar and above the foot", async () => {
    layOut(PHONE);
    await openViewer(<Harness details={<p>Dinner</p>} />);
    await waitFor(() => expect(picture().style.top).toBe("76px"));
    expect(picture().style.height).toBe("calc(100% - 376px)");
  });

  it("leaves the picture where it is when the chrome fades", async () => {
    layOut(PHONE);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await openViewer(<Harness details={<p>Dinner</p>} />);
    await waitFor(() => expect(picture().style.top).toBe("76px"));
    const before = picture().getAttribute("style");

    fireEvent.pointerDown(stage(), {
      pointerType: "touch",
      pointerId: 1,
      clientX: 100,
      clientY: 300,
    });
    fireEvent.pointerUp(stage(), {
      pointerType: "touch",
      pointerId: 1,
      clientX: 100,
      clientY: 300,
    });
    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    expect(screen.getByRole("dialog")).toHaveAttribute("data-chrome", "hidden");
    expect(picture().getAttribute("style")).toBe(before);
  });

  it("does not count a panel beside the stage, only the pill and strip over it", async () => {
    // A desk: the stage is the left 1100px, the panel the right 340.
    layOut({
      "image-viewer-column": [0, 0, 1100, 900],
      "image-viewer-stage": [0, 0, 1100, 900],
      "image-viewer-top": [0, 0, 1100, 76],
      "image-viewer-foot": [1100, 0, 340, 900],
      "image-viewer-zoom": [0, 804, 1100, 72],
      "image-viewer-thumbnails": [24, 812, 180, 64],
    });
    await openViewer(<Harness details={<p>Dinner</p>} />);
    await waitFor(() => expect(picture().style.top).toBe("76px"));
    // 900 − 804: the pill row, not the 900px panel standing beside it.
    expect(picture().style.height).toBe("calc(100% - 172px)");
  });
});
