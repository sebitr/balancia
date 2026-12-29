import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTide, type TideElements } from "./tide-motion";

/**
 * What the menu does to the page beside it, and what it carries over when a
 * navigation replaces it. How it is drawn is checked in `tide-shape.test.ts`
 * and in a browser.
 */
const OPEN = 256;
const FOLDED = 72;
const ROW = 40;

let frames: FrameRequestCallback[] = [];
let now = 0;

function nextFrame() {
  now += 16;
  const due = frames;
  frames = [];
  for (const callback of due) callback(now);
}

function rest() {
  while (frames.length > 0) nextFrame();
}

function box(element: HTMLElement, rect: () => Partial<DOMRect>) {
  element.getBoundingClientRect = () =>
    ({ top: 0, left: 0, width: 0, height: 0, ...rect() }) as DOMRect;
}

/** A menu of three places, 40px each, the given one being where we are. */
function setUp(current: string | null = null) {
  const element = (parent: HTMLElement = document.body) =>
    parent.appendChild(document.createElement("div"));
  const size = { width: OPEN };
  const root = element();
  box(root, () => ({ width: size.width, height: 800 }));
  const list = element(root);
  box(list, () => ({ height: 700 }));
  const rows = ["home", "lisbon", "flat"].map((key, index) => {
    const row = list.appendChild(document.createElement("a"));
    row.dataset.tideRow = key;
    box(row, () => ({ top: index * ROW, height: ROW }));
    return row;
  });
  const go = (key: string | null) => {
    for (const row of rows) {
      if (row.dataset.tideRow === key) row.setAttribute("aria-current", "page");
      else row.removeAttribute("aria-current");
    }
  };
  go(current);
  const nameList = element(root);
  const names = rows.map((row) => {
    const name = nameList.appendChild(document.createElement("span"));
    name.dataset.tideName = row.dataset.tideRow;
    Object.defineProperty(name, "offsetWidth", { value: 100 });
    return name;
  });
  const page = element();
  const picture = element(root);
  const elements: TideElements = {
    root,
    list,
    menu: element(root),
    water: element(root),
    inkList: element(root),
    overflow: element(root),
    names: element(root),
    nameList,
    ring: element(root),
    getPage: () => page,
    getTogglePicture: () => picture,
  };
  const onOpen = vi.fn();
  const tide = createTide(elements, onOpen);
  const fold = (open: boolean) => {
    size.width = open ? OPEN : FOLDED;
    tide.update({ open });
  };
  /** The top of the bay, read back from the outline: its mouth's first bend. */
  const bay = () =>
    Number(elements.water.style.clipPath.match(/Q[\d.-]+ ([\d.-]+)/)?.[1]);
  return {
    ...elements,
    page,
    picture,
    rows,
    poured: names,
    tide,
    fold,
    go,
    onOpen,
    bay,
  };
}

beforeEach(() => {
  frames = [];
  now += 100_000;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
    frames.push(callback),
  );
  vi.stubGlobal("cancelAnimationFrame", () => (frames = []));
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.spyOn(performance, "now").mockImplementation(() => now);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.replaceChildren();
  delete document.documentElement.dataset.input;
});

describe("the page beside the menu", () => {
  it("slides with the menu's edge, and is let go once there", () => {
    const { page, picture, menu, fold } = setUp();
    fold(true);
    expect(page.style.translate).toBe("");
    expect(menu.style.width).toBe("256px");

    fold(false);
    // The layout is at its new width at once; the page starts where it was.
    expect(Number.parseFloat(page.style.translate)).toBe(OPEN - FOLDED);
    expect(Number.parseFloat(picture.style.translate)).toBe(OPEN - FOLDED);
    nextFrame();
    nextFrame();
    expect(Number.parseFloat(page.style.translate)).toBeLessThan(OPEN - FOLDED);

    rest();
    expect(page.style.translate).toBe("");
    expect(picture.style.translate).toBe("");
    expect(menu.style.width).toBe("72px");
  });

  /*
   * As a picture the browser already has. Moved by `left` it was painted again
   * from top to bottom for every frame, which is what made a fold stutter.
   */
  it("slides on a layer of its own, for as long as it moves and no longer", () => {
    const { page, fold } = setUp();
    fold(true);
    expect(page.style.willChange).toBe("");
    fold(false);
    expect(page.style.willChange).toBe("translate");
    expect(page.style.left).toBe("");
    rest();
    expect(page.style.willChange).toBe("");
  });

  /*
   * The fold button is 14px from the open menu's edge and 20px from the folded
   * one's, so it has further to go than the edge has.
   */
  it("carries the fold button's picture from where it stood", () => {
    const { picture, fold } = setUp();
    let place = 210;
    const button = document.createElement("button");
    Object.defineProperty(button, "offsetLeft", { get: () => place });
    Object.defineProperty(picture, "offsetParent", { value: button });
    fold(true);
    place = 20;
    fold(false);
    expect(Number.parseFloat(picture.style.translate)).toBe(190);
    rest();
    expect(picture.style.translate).toBe("");
    place = 210;
    fold(true);
    expect(Number.parseFloat(picture.style.translate)).toBe(-190);
  });

  /*
   * It used to run a pixel past and creep back for a third of a second, which
   * on a page of text is every line of it shivering. In whole pixels for the
   * same reason: a fraction is rounded by each thing on the page for itself.
   */
  it("goes straight there, in whole pixels, and never past", () => {
    const { page, menu, fold } = setUp();
    fold(true);
    fold(false);
    let before = OPEN;
    while (frames.length > 0) {
      nextFrame();
      const width = Number.parseFloat(menu.style.width);
      expect(width).toBeGreaterThanOrEqual(FOLDED);
      expect(width).toBeLessThanOrEqual(before);
      before = width;
      const behind = Number(page.style.translate.replace("px", ""));
      expect(Number.isInteger(behind)).toBe(true);
    }
  });

  /*
   * What is `fixed` inside a moving element hangs from that element and not
   * from the window: on a page scrolled down, out of sight.
   */
  describe("with something pinned to the window in it", () => {
    function pinned(scrolled: number) {
      const all = setUp();
      const strip = all.page.appendChild(document.createElement("div"));
      strip.dataset.pinned = "";
      const place = { top: 33 - scrolled, height: 2000 };
      box(all.page, () => ({
        ...place,
        bottom: place.top + place.height,
      }));
      vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(
        800,
      );
      all.fold(true);
      return { ...all, strip, place };
    }

    it("leaves it where it is, and hands it back at the end", () => {
      const { strip, fold } = pinned(500);
      expect(strip.getAttribute("style")).toBeNull();
      fold(false);
      // The page starts 467px above the window, and ends 733px below it.
      expect(strip.style.left).toBe("0px");
      expect(strip.style.marginTop).toBe("467px");
      expect(strip.style.marginBottom).toBe("733px");
      rest();
      expect(strip.style.left).toBe("");
      expect(strip.style.marginTop).toBe("");
      expect(strip.style.marginBottom).toBe("");
    });

    it("keeps it there when the page is scrolled meanwhile", () => {
      const { strip, place, fold } = pinned(500);
      fold(false);
      nextFrame();
      place.top -= 100;
      vi.stubGlobal("scrollY", 600);
      nextFrame();
      expect(strip.style.marginTop).toBe("567px");
      expect(strip.style.marginBottom).toBe("633px");
    });

    it("hands it back when the menu goes away in the middle of a slide", () => {
      const { strip, fold, tide } = pinned(500);
      fold(false);
      nextFrame();
      tide.destroy();
      expect(strip.style.left).toBe("");
      expect(strip.style.marginTop).toBe("");
    });
  });

  it("is let go when the menu goes away in the middle of a slide", () => {
    const { page, fold, tide } = setUp();
    fold(true);
    fold(false);
    nextFrame();
    tide.destroy();
    expect(page.style.translate).toBe("");
    expect(page.style.willChange).toBe("");
  });

  it("lands at once for a reader who asked for less motion", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const { page, menu, fold } = setUp();
    fold(true);
    fold(false);
    expect(page.style.translate).toBe("");
    expect(menu.style.width).toBe("72px");
  });
});

describe("the bay", () => {
  it("opens where the reader is, without travelling there", () => {
    const { fold, bay } = setUp("lisbon");
    fold(true);
    expect(bay()).toBe(ROW);
  });

  it("flows to the place the document says is current", () => {
    const { fold, go, tide, bay } = setUp("home");
    fold(true);
    go("flat");
    tide.refresh();
    nextFrame();
    nextFrame();
    expect(bay()).toBeGreaterThan(0);
    expect(bay()).toBeLessThan(2 * ROW);
    rest();
    expect(bay()).toBe(2 * ROW);
  });

  /*
   * The press is what asked for it. Waiting for the page to arrive first left
   * the menu standing still for as long as the server took.
   */
  it("sets off for the place a press is on its way to", () => {
    const { fold, go, rows, tide, bay } = setUp("home");
    fold(true);
    const underway = rows[2]!.appendChild(document.createElement("i"));
    underway.dataset.tideUnderway = "";
    tide.refresh();
    rest();
    expect(bay()).toBe(2 * ROW);

    // Arrived: the same place, and nothing left to move.
    go("flat");
    underway.remove();
    tide.refresh();
    expect(bay()).toBe(2 * ROW);
  });

  it("comes back when the press led nowhere", () => {
    const { fold, rows, tide, bay } = setUp("home");
    fold(true);
    const underway = rows[2]!.appendChild(document.createElement("i"));
    underway.dataset.tideUnderway = "";
    tide.refresh();
    rest();
    underway.remove();
    tide.refresh();
    rest();
    expect(bay()).toBe(0);
  });

  /*
   * Every group is its own layout, so going from one to another tears this
   * menu down and mounts the next. Without this the flow from place to place
   * — the point of the whole thing — would only ever be seen on Home.
   */
  it("carries on from the menu a navigation has just replaced", () => {
    const before = setUp("home");
    before.fold(true);
    before.tide.destroy();

    const after = setUp("flat");
    after.fold(true);
    expect(after.bay()).toBeLessThan(ROW);
    rest();
    expect(after.bay()).toBe(2 * ROW);
  });

  it("does not carry on from one left long ago", () => {
    const before = setUp("home");
    before.fold(true);
    before.tide.destroy();
    now += 5_000;

    const after = setUp("flat");
    after.fold(true);
    expect(after.bay()).toBe(2 * ROW);
  });

  it("closes on a screen the menu does not list", () => {
    const { fold, go, tide, water } = setUp("home");
    fold(true);
    go(null);
    tide.refresh();
    rest();
    expect(water.style.clipPath).not.toContain("Q");
  });
});

describe("the pointer", () => {
  function move(target: Element, pointerType = "mouse") {
    const event = new MouseEvent("pointermove", { bubbles: true, clientY: 20 });
    Object.defineProperty(event, "pointerType", { value: pointerType });
    target.dispatchEvent(event);
  }

  function withRowsInMenu() {
    const all = setUp("home");
    all.menu.append(all.list);
    all.fold(true);
    return all;
  }

  it("marks the row under it, for its icon to wiggle, and one at a time", () => {
    const { rows } = withRowsInMenu();
    move(rows[1]!);
    expect(rows[1]).toHaveAttribute("data-tide-hover");
    move(rows[2]!);
    expect(rows[1]).not.toHaveAttribute("data-tide-hover");
    expect(rows[2]).toHaveAttribute("data-tide-hover");
  });

  /** The shore's x at the pointer's height, off the outline. */
  const shore = (water: HTMLElement) =>
    Number(water.style.clipPath.match(/L([\d.]+) 60/)?.[1]);

  it("keeps the shoreline leaning when a navigation replaces the menu", () => {
    const before = withRowsInMenu();
    move(before.rows[1]!);
    rest();
    const leaning = shore(before.water);
    expect(leaning).toBeLessThan(OPEN - 3);
    before.tide.destroy();

    const after = setUp("home");
    after.menu.append(after.list);
    vi.spyOn(after.menu, "matches").mockReturnValue(true);
    after.fold(true);
    expect(shore(after.water)).toBeCloseTo(leaning, 0);
    rest();
    expect(shore(after.water)).toBeCloseTo(leaning, 0);
  });

  it("lets it go when the pointer has left meanwhile", () => {
    const before = withRowsInMenu();
    move(before.rows[1]!);
    rest();
    before.tide.destroy();
    const after = withRowsInMenu();
    rest();
    expect(shore(after.water)).toBe(OPEN);
  });

  /*
   * The names stood each beside its own row and the pour slid past them, so
   * between two rows it was an empty slab.
   */
  it("carries one name, and carries it along between two rows", () => {
    const { rows, poured, fold } = withRowsInMenu();
    fold(false);
    rest();
    move(rows[1]!);
    rest();
    expect(poured[1]).toHaveAttribute("data-poured");
    expect(poured[1]!.style.translate).toBe("0px calc(-50% + 0px)");

    move(rows[2]!);
    nextFrame();
    nextFrame();
    expect(poured[1]).not.toHaveAttribute("data-poured");
    expect(poured[2]).toHaveAttribute("data-poured");
    // Still most of a row away, and the words with it.
    const away = Number(
      poured[2]!.style.translate.match(/\+ (-?[\d.]+)px/)?.[1],
    );
    expect(away).toBeLessThan(-ROW / 4);
    rest();
    expect(poured[2]!.style.translate).toBe("0px calc(-50% + 0px)");
  });

  /*
   * A balance in two currencies makes a row taller than one, and its name
   * stopped short of the bay beside it: a notch where they should be one line.
   */
  it("pours a tall row's name as far as the bay beside it", () => {
    const { rows, names, fold } = withRowsInMenu();
    const tall = 64;
    box(rows[1]!, () => ({ top: ROW, height: tall }));
    fold(false);
    rest();
    move(rows[1]!);
    rest();
    // 72 to the edge, 100 of name and 26 around it: the pour ends at 198.
    const tips = [...names.style.clipPath.matchAll(/Q198 ([\d.]+)/g)];
    expect(tips.map((tip) => Number(tip[1]))).toEqual([ROW, ROW + tall]);
  });

  it("marks nothing for a finger, which has no hover to leave", () => {
    const { rows } = withRowsInMenu();
    move(rows[1]!, "touch");
    expect(rows[1]).not.toHaveAttribute("data-tide-hover");
  });

  it("opens the folded menu from its empty part, and never from a control", () => {
    const { menu, rows, fold, onOpen } = withRowsInMenu();
    const search = menu.appendChild(document.createElement("button"));
    fold(false);
    search.click();
    rows[1]!.click();
    expect(onOpen).not.toHaveBeenCalled();
    menu.click();
    expect(onOpen).toHaveBeenCalledOnce();
    fold(true);
    menu.click();
    expect(onOpen).toHaveBeenCalledOnce();
  });
});
