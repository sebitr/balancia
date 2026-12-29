import {
  inputModality,
  shouldAnimate,
} from "@/components/motion/input-modality";
import {
  advanceSprings,
  createSpring,
  isAtRest,
  settleSpring,
  type Spring,
} from "./spring";
import { drawTide } from "./tide-shape";

/**
 * The movement of the desktop menu: the page's colour flowing into the menu
 * around the place the reader is at, the edge that folds, and the names a
 * folded menu pours out.
 *
 * Carried over from the owner's webapp-framework (`lib/tide-motion.ts`), with
 * six things this app needs of it. The widths come from the stylesheet, where
 * everything else that starts at the menu's edge reads them. The current place
 * is read off the document, since the rows are slots the server fills and
 * streams, and a place is gone to when it is pressed, since its page is fetched
 * after that. What is pinned to the window inside the page is held there while
 * the page slides. A poured name travels with its pour, the rows here being
 * taller than one. And a menu picks up where the one a navigation replaced had
 * got to.
 */

/** How far the open menu's shoreline leans towards the pointer. */
const SWELL_PX = 5;
/** Entries this close to the pointer shift a little with it. */
const LIFT_RANGE_PX = 90;
/** What a poured name adds around its text. */
const NAME_PADDING_PX = 26;
const NAME_HALF_HEIGHT_PX = 17;
const RING_INSET_PX = 10;
/** A menu replaced longer ago than this was left, not navigated within. */
const CARRY_ON_MS = 1000;
/** Length of the fade where a long list continues; `.tide-list` keeps the focus clear of it. */
const LIST_FADE_PX = 28;

/**
 * The elements the controller draws on. Entries are matched by `data-tide-row`,
 * `data-tide-ink` and `data-tide-name`, which carry the same key for the same
 * place.
 */
export type TideElements = {
  root: HTMLElement;
  /** The coloured panel: the real, interactive menu. */
  menu: HTMLElement;
  /** Its scrolling list of entries. */
  list: HTMLElement;
  /** The page's colour inside the menu, holding the entries drawn in ink. */
  water: HTMLElement;
  inkList: HTMLElement;
  /** The menu's colour past its own edge. */
  overflow: HTMLElement;
  /** The names a folded menu pours out. */
  names: HTMLElement;
  nameList: HTMLElement;
  ring: HTMLElement;
  /** The screen beside the menu. */
  getPage: () => HTMLElement | null;
  /** The picture on the fold button, which goes with the menu's edge. */
  getTogglePicture: () => HTMLElement | null;
};

/** Where the last menu had got to when it was taken away; see `CARRY_ON_MS`. */
let left: {
  at: number;
  top: Spring;
  bottom: Spring;
  depth: Spring;
  scrollTop: number;
  /** The lean under a pointer that a navigation does not move. */
  swellY: Spring;
  swell: Spring;
  lifts: Map<string, Spring>;
} | null = null;

type Row = {
  key: string;
  button: HTMLElement;
  painted: HTMLElement[];
  /** What leans towards the pointer: the pictures, and the words. */
  icons: HTMLElement[];
  words: HTMLElement[];
  /** The lean they were last drawn with. */
  drawnLift: string;
  name: HTMLElement | null;
  center: number;
  height: number;
  lift: Spring;
};

/**
 * Drives the Tide menu: measures it, follows the pointer and the keyboard, and
 * paints one frame at a time until everything is at rest.
 *
 * React owns the entries and the state; this owns everything that moves. The
 * springs are steered, never restarted, so changing your mind mid-move simply
 * turns them round.
 */
export function createTide(elements: TideElements, onOpen: () => void) {
  const { root, menu, list, water, inkList, overflow, names, nameList, ring } =
    elements;

  let open = true;
  let activeKey: string | null = null;
  let started = false;
  let rows: Row[] = [];
  let width = 0;
  let height = 0;
  /** Where the fold button stands, and how far it goes for each pixel of the edge. */
  let toggleLeft: number | null = null;
  let toggleRide = 1;
  let listTop = 0;
  let listBottom = 0;
  let frame = 0;
  let pointerInside = false;
  /** The entry just pressed keeps its name in until the pointer visits another one. */
  let hushedKey: string | null = null;
  let hovered: Row | undefined;
  /** The entry whose name the pour carries. */
  let poured: Row | undefined;
  /** The page, while it slides. */
  let sliding: HTMLElement | null = null;
  /** What in it is pinned to the window, and how far down that was held. */
  let pins: HTMLElement[] = [];
  let heldAt: number | null = null;

  // Damped so that it never runs past: the whole page rides on it, and a pixel
  // too far and back is every line of text on it shivering.
  const edge = createSpring(0, 300, 36);
  const bayTop = createSpring(0, 300, 27);
  const bayBottom = createSpring(0, 300, 27);
  const bayDepth = createSpring(0, 300, 30);
  const swellY = createSpring(0, 420, 34);
  const swell = createSpring(0, 230, 21);
  const nameY = createSpring(0, 420, 41);
  const nameReach = createSpring(0, 330, 27);
  const shared = [
    edge,
    bayTop,
    bayBottom,
    bayDepth,
    swellY,
    swell,
    nameY,
    nameReach,
  ];

  const findRow = (key: string | null | undefined) =>
    rows.find((row) => row.key === key);
  const rowOf = (target: EventTarget | null) =>
    target instanceof Element
      ? findRow(target.closest<HTMLElement>("[data-tide-row]")?.dataset.tideRow)
      : undefined;

  function measure() {
    const frameRect = root.getBoundingClientRect();
    width = frameRect.width;
    height = frameRect.height;
    const toggle = elements.getTogglePicture()?.offsetParent;
    toggleLeft = toggle instanceof HTMLElement ? toggle.offsetLeft : null;
    const listRect = list.getBoundingClientRect();
    listTop = listRect.top - frameRect.top;
    listBottom = listTop + listRect.height;
    // The drawn copies lie exactly over the list, whatever stands above and
    // below it — which is more for a guest than for an account.
    for (const copy of [inkList, nameList]) {
      copy.style.top = `${listTop}px`;
      copy.style.height = `${listRect.height}px`;
    }
    const byKey = (attribute: string) =>
      new Map(
        Array.from(
          root.querySelectorAll<HTMLElement>(`[${attribute}]`),
          (element) => [element.getAttribute(attribute) ?? "", element],
        ),
      );
    // A press counts from the moment it is made, not from when its page
    // arrives; if it leads nowhere, the mark goes and the bay comes back.
    const place =
      list
        .querySelector("[data-tide-underway]")
        ?.closest<HTMLElement>("[data-tide-row]") ??
      list.querySelector<HTMLElement>("[data-tide-row][aria-current]");
    activeKey = place?.dataset.tideRow ?? null;
    const ink = byKey("data-tide-ink");
    const spoken = byKey("data-tide-name");
    rows = Array.from(byKey("data-tide-row"), ([key, button]) => {
      const rect = button.getBoundingClientRect();
      const twin = ink.get(key);
      const name = spoken.get(key) ?? null;
      const painted = twin ? [button, twin] : [button];
      const within = (selector: string) =>
        painted.flatMap((element) =>
          Array.from(element.querySelectorAll<HTMLElement>(selector)),
        );
      const center = rect.top - frameRect.top + rect.height / 2;
      if (name) name.style.top = `${center - listTop + list.scrollTop}px`;
      return {
        key,
        button,
        painted,
        icons: within(".tide-icon"),
        words: within(".tide-name"),
        drawnLift: "",
        name,
        center,
        height: rect.height,
        lift: findRow(key)?.lift ?? createSpring(0, 1500, 120),
      };
    });
    poured = findRow(poured?.key);
  }

  function aimBay() {
    const row = findRow(activeKey);
    if (!row) {
      bayDepth.to = 0;
      return;
    }
    const top = row.center - row.height / 2;
    const bottom = row.center + row.height / 2;
    if (bayDepth.x < 0.02) {
      // There is no bay to move: it opens where it is needed.
      bayTop.to = top;
      bayBottom.to = bottom;
      settleSpring(bayTop);
      settleSpring(bayBottom);
    } else if (top !== bayTop.to) {
      // The side in front is the stiffer one: the bay stretches, then gathers.
      const [leading, trailing] =
        top > bayTop.to ? [bayBottom, bayTop] : [bayTop, bayBottom];
      Object.assign(leading, { stiffness: 340, damping: 29 });
      Object.assign(trailing, { stiffness: 190, damping: 25 });
    }
    bayTop.to = top;
    bayBottom.to = bottom;
    bayDepth.to = 1;
  }

  /** Draws the poured name back in, out of the way before the bay arrives. */
  function hideName() {
    Object.assign(nameReach, { to: 0, stiffness: 4200, damping: 130 });
    if (!shouldAnimate()) settleSpring(nameReach);
  }

  function calmPointer() {
    swell.to = 0;
    for (const row of rows) row.lift.to = 0;
  }

  /** Folded, the menu reaches into the page to say what an entry is called. */
  function pourName(row: Row | undefined) {
    if (row?.key !== hushedKey) hushedKey = null;
    // The current page is already named in the header, and its bay is in the way.
    if (open || !row?.name || hushedKey || row.key === activeKey) {
      hideName();
      return;
    }
    const active = findRow(activeKey);
    const crossesBay =
      active !== undefined &&
      (nameY.x - active.center) * (row.center - active.center) < 0;
    if (poured !== row) {
      poured?.name?.removeAttribute("data-poured");
      row.name.setAttribute("data-poured", "");
      poured = row;
    }
    nameY.to = row.center;
    // It glides between neighbours, but never across the bay: past it, it pours afresh.
    if (nameReach.x < 2 || crossesBay) {
      settleSpring(nameY);
      nameReach.x = 0;
      nameReach.v = 0;
    }
    Object.assign(nameReach, {
      to: row.name.offsetWidth + NAME_PADDING_PX,
      stiffness: 300,
      damping: 35,
    });
    if (!shouldAnimate()) {
      settleSpring(nameY);
      settleSpring(nameReach);
    }
  }

  /** The water is painted over the buttons, so keyboard focus is drawn on top of both. */
  function placeRing() {
    const row = rows.find(({ button }) => button.matches(":focus-visible"));
    ring.dataset.visible = String(Boolean(row));
    if (!row) return;
    ring.dataset.onWater = String(row.key === activeKey);
    ring.style.height = `${row.height - 4}px`;
    ring.style.width = `${edge.to - RING_INSET_PX * 2}px`;
    ring.style.translate = `${RING_INSET_PX}px ${row.center - row.height / 2 + 2}px`;
  }

  /**
   * The page is laid out once, at the width it will have, and slides there:
   * laying it out again for every frame is what makes a fold stutter. On a
   * layer of its own, which the browser moves without painting it again.
   *
   * That makes the page what everything `fixed` in it hangs from, instead of
   * the window. So whatever is (`data-pinned`) is given the difference for as
   * long as the page moves, and at rest nothing is left on either.
   */
  function slidePage(behind: number) {
    const page = elements.getPage();
    if (!page || !behind) {
      releasePage();
      return;
    }
    if (page !== sliding) {
      releasePage();
      sliding = page;
      pins = Array.from(page.querySelectorAll<HTMLElement>("[data-pinned]"));
      page.style.willChange = "translate";
    }
    if (pins.length > 0 && heldAt !== window.scrollY) {
      heldAt = window.scrollY;
      const { top, bottom } = page.getBoundingClientRect();
      const below = bottom - document.documentElement.clientHeight;
      for (const pin of pins) {
        pin.style.left = "0px";
        pin.style.marginTop = `${-top}px`;
        pin.style.marginBottom = `${below}px`;
      }
    }
    page.style.translate = `${behind}px`;
  }

  function releasePage() {
    if (!sliding) return;
    sliding.style.translate = "";
    sliding.style.willChange = "";
    for (const pin of pins) {
      pin.style.left = "";
      pin.style.marginTop = "";
      pin.style.marginBottom = "";
    }
    sliding = null;
    pins = [];
    heldAt = null;
  }

  function paint() {
    // In whole pixels of the screen, for the text on the page to stay sharp.
    // First, because it may have to measure, and what follows only writes.
    const pixels = window.devicePixelRatio || 1;
    const behind = Math.round((edge.x - edge.to) * pixels) / pixels;
    slidePage(behind);

    const speed = bayTop.v + bayBottom.v;
    // A long menu scrolls: the bay stops where the list does, as its entry does.
    const within = (y: number) => Math.max(listTop, Math.min(listBottom, y));
    const top = within(Math.min(bayTop.x, bayBottom.x));
    const bottom = within(Math.max(bayTop.x, bayBottom.x));
    const outline = drawTide({
      height,
      edge: edge.x,
      lag: Math.max(-10, Math.min(10, edge.v * 0.009)),
      swellY: swellY.x,
      swell: swell.x,
      bay: { top, bottom, depth: bayDepth.x, pull: Math.abs(speed) * 0.028 },
      name: {
        y: nameY.x,
        halfHeight: NAME_HALF_HEIGHT_PX,
        rowHalfHeight: (poured?.height ?? 0) / 2,
        reach: nameReach.x,
      },
    });
    water.style.clipPath = outline.water;
    overflow.style.clipPath = outline.overflow;
    names.style.clipPath = outline.name;
    // The words ride in the pour, so that it is never seen without them.
    if (poured?.name) {
      const away = (nameY.x - poured.center).toFixed(1);
      poured.name.style.translate = `0px calc(-50% + ${Number(away)}px)`;
    }

    const edgeWidth = `${edge.x.toFixed(1)}px`;
    menu.style.width = edgeWidth;
    inkList.style.width = edgeWidth;

    // The button is at its new place at once and only its picture slides there
    // with the edge, so nobody has to press a moving target. It stands a little
    // further from the edge when the menu is folded, hence a pace of its own.
    const picture = elements.getTogglePicture();
    if (picture)
      picture.style.translate = behind ? `${behind * toggleRide}px` : "";

    for (const row of rows) {
      const lift = row.lift.x.toFixed(2);
      if (lift === row.drawnLift) continue;
      row.drawnLift = lift;
      // On the two things that lean, and not as a variable on the row, which
      // had the browser work out the style of everything in it every frame.
      const by = Number(lift);
      for (const icon of row.icons)
        icon.style.transform = by
          ? `translateX(${by}px) scale(${1 + by * 0.05})`
          : "";
      for (const words of row.words)
        words.style.transform = by ? `translateX(${by * 3}px)` : "";
    }
  }

  function run() {
    // Not on screen at all below `lg`: there is nothing to move.
    if (frame || width === 0) return;
    let last = performance.now();
    const tick = (now: number) => {
      const springs = [...shared, ...rows.map((row) => row.lift)];
      advanceSprings(springs, Math.max(0.001, (now - last) / 1000));
      last = now;
      const resting = springs.every(isAtRest);
      if (resting) springs.forEach(settleSpring);
      paint();
      frame = resting ? 0 : requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  }

  function settleAll() {
    shared.forEach(settleSpring);
    for (const row of rows) settleSpring(row.lift);
    paint();
  }

  /** Measures again, keeping any movement in progress on course. */
  function follow() {
    const before = findRow(activeKey)?.center;
    measure();
    const row = findRow(activeKey);
    if (row && before !== undefined) {
      const moved = row.center - before;
      for (const spring of [bayTop, bayBottom]) {
        spring.x += moved;
        spring.to += moved;
      }
    }
    placeRing();
    paint();
  }

  /** The row under the pointer, whose icon wiggles — in both of its copies. */
  function hover(row: Row | undefined) {
    if (row?.key === hovered?.key) return;
    for (const element of hovered?.painted ?? [])
      element.removeAttribute("data-tide-hover");
    for (const element of row?.painted ?? [])
      element.setAttribute("data-tide-hover", "");
    hovered = row;
  }

  /** Keeps the drawn copies level with the list, and fades the ends that hide entries. */
  function syncScroll() {
    inkList.scrollTop = list.scrollTop;
    nameList.scrollTop = list.scrollTop;
    const hiddenBelow = list.scrollHeight - list.clientHeight - list.scrollTop;
    const fade = (hidden: number) =>
      `${Math.min(Math.max(hidden, 0), LIST_FADE_PX)}px`;
    root.style.setProperty("--tide-fade-top", fade(list.scrollTop));
    root.style.setProperty("--tide-fade-bottom", fade(hiddenBelow));
  }

  const handleScroll = () => {
    syncScroll();
    hideName();
    follow();
    run();
  };

  const handlePointerMove = (event: PointerEvent) => {
    // A finger has no hover: a name or a swell left behind would read as a selection.
    if (event.pointerType !== "mouse") return;
    const row = rowOf(event.target);
    hover(row);
    pourName(row);
    const y = event.clientY - root.getBoundingClientRect().top;
    if (shouldAnimate() && open) {
      if (!pointerInside) {
        swellY.x = y;
        swellY.v = 0;
      }
      swellY.to = y;
      swell.to = SWELL_PX;
      for (const row of rows) {
        row.lift.to =
          Math.max(0, 1 - Math.abs(y - row.center) / LIFT_RANGE_PX) ** 1.5;
      }
    }
    pointerInside = true;
    run();
  };

  const handlePointerLeave = () => {
    pointerInside = false;
    hushedKey = null;
    hover(undefined);
    calmPointer();
    hideName();
    run();
  };

  const handleFocusIn = (event: FocusEvent) => {
    placeRing();
    const row = rowOf(event.target);
    if (row?.button.matches(":focus-visible")) {
      pourName(row);
      run();
    }
  };

  const handleFocusOut = () => {
    ring.dataset.visible = "false";
    if (inputModality() === "keyboard") {
      hideName();
      run();
    }
  };

  const handleClick = (event: MouseEvent) => {
    const row = rowOf(event.target);
    if (row) {
      // The press answers the question the name was answering.
      hushedKey = row.key;
      hideName();
      run();
    } else if (
      !open &&
      !(event.target instanceof Element && event.target.closest("a, button"))
    ) {
      // Between its controls the folded menu has nothing to press, so all of
      // it opens the menu.
      onOpen();
    }
  };

  list.addEventListener("scroll", handleScroll, { passive: true });
  menu.addEventListener("pointermove", handlePointerMove);
  menu.addEventListener("pointerleave", handlePointerLeave);
  menu.addEventListener("focusin", handleFocusIn);
  menu.addEventListener("focusout", handleFocusOut);
  menu.addEventListener("click", handleClick);
  const resize = new ResizeObserver(() => {
    const before = { width, height };
    measure();
    syncScroll();
    aimBay();
    if (width === before.width && height === before.height) {
      // The rows changed, not the window: a balance took a second line, the
      // font arrived. The bay goes along with its row.
      paint();
      run();
    } else {
      edge.to = width;
      settleAll();
    }
    placeRing();
  });
  resize.observe(root);
  if (list.firstElementChild) resize.observe(list.firstElementChild);

  /** Reads the document again and goes to what it says. */
  function look(next: { open: boolean }) {
    const wasKey = activeKey;
    const changedWidth = next.open !== open;
    const was = { width, toggleLeft };
    open = next.open;

    const carried =
      !started && left && performance.now() - left.at < CARRY_ON_MS
        ? left
        : null;
    if (!started) left = null;
    if (carried) {
      Object.assign(bayTop, carried.top);
      Object.assign(bayBottom, carried.bottom);
      Object.assign(bayDepth, carried.depth);
      Object.assign(swellY, carried.swellY);
      Object.assign(swell, carried.swell);
      list.scrollTop = carried.scrollTop;
    }
    measure();
    if (carried) {
      for (const row of rows)
        Object.assign(row.lift, carried.lifts.get(row.key));
      pointerInside = menu.matches(":hover");
      if (!pointerInside) calmPointer();
    }
    const changedPlace = activeKey !== wasKey;
    if (
      changedWidth &&
      width !== was.width &&
      toggleLeft !== null &&
      was.toggleLeft !== null
    )
      toggleRide = (toggleLeft - was.toggleLeft) / (width - was.width);

    const row = findRow(activeKey);
    if (row && (changedPlace || !started)) {
      // Reached from the search or a link, the entry may be scrolled out of sight.
      const above = listTop + LIST_FADE_PX - (row.center - row.height / 2);
      const below = row.center + row.height / 2 - (listBottom - LIST_FADE_PX);
      if (above > 0) list.scrollTop -= above;
      else if (below > 0) list.scrollTop += below;
      measure();
    }
    syncScroll();
    if (changedWidth) {
      hushedKey = null;
      calmPointer();
    }
    if (changedWidth || changedPlace) hideName();
    edge.to = width;
    if (!started) settleSpring(edge);
    aimBay();
    const lands = changedWidth || changedPlace;
    if ((!started && !carried) || (lands && !shouldAnimate())) settleAll();
    else paint();
    started = true;
    placeRing();
    run();
  }

  return {
    /** The menu was folded or opened, or is being drawn for the first time. */
    update: look,
    /** The rows changed: another place is current, or the list arrived. */
    refresh: () => look({ open }),
    destroy() {
      cancelAnimationFrame(frame);
      resize.disconnect();
      list.removeEventListener("scroll", handleScroll);
      menu.removeEventListener("pointermove", handlePointerMove);
      menu.removeEventListener("pointerleave", handlePointerLeave);
      menu.removeEventListener("focusin", handleFocusIn);
      menu.removeEventListener("focusout", handleFocusOut);
      menu.removeEventListener("click", handleClick);
      releasePage();
      elements.getTogglePicture()?.style.removeProperty("translate");
      if (started && width > 0) {
        left = {
          at: performance.now(),
          top: { ...bayTop },
          bottom: { ...bayBottom },
          depth: { ...bayDepth },
          scrollTop: list.scrollTop,
          swellY: { ...swellY },
          swell: { ...swell },
          lifts: new Map(rows.map((row) => [row.key, { ...row.lift }])),
        };
      }
    },
  };
}
