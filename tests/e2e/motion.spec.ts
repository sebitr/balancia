import { expect, test, type Page } from "@playwright/test";
import {
  addParticipant,
  createGroup,
  openAddDrawer,
  registerAndSignIn,
} from "./helpers";

/**
 * What moves when you navigate, and what does not.
 *
 * The screen animates between screens and holds still under a drawer. Neither
 * is visible to an assertion about the DOM, so this watches the two mechanisms
 * that produce the motion: the view transition the router starts, and the
 * remount of `[data-slot="screen"]` that gives its enter and exit animations
 * something to animate.
 */

/** Starts watching, from whatever the page is showing now. */
async function watchScreen(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    w.__transitions = 0;
    w.__anims = [] as string[];
    w.__screen = document.querySelector('[data-slot="screen"]');

    // Patched once per watch, and always over the previous patch, so a second
    // call does not stack another counter on top of the first.
    const doc = document as unknown as {
      startViewTransition?: (cb: () => void) => { ready?: Promise<void> };
      __originalStartViewTransition?: (cb: () => void) => {
        ready?: Promise<void>;
      };
    };
    doc.__originalStartViewTransition ??= doc.startViewTransition?.bind(
      document,
    ) as typeof doc.startViewTransition;
    const original = doc.__originalStartViewTransition;
    if (!original) return;

    doc.startViewTransition = (callback: () => void) => {
      w.__transitions = (w.__transitions as number) + 1;
      const transition = original(callback);
      // The pseudo-elements only exist once the transition is ready; that is
      // also the only moment their animations are listed.
      void transition.ready?.then(() => {
        (w.__anims as string[]).push(
          ...document
            .getAnimations()
            .map((a) => (a.effect as KeyframeEffect)?.pseudoElement ?? "")
            .filter((name) => name.startsWith("::view-transition-old")),
        );
      });
      return transition;
    };
  });
}

async function readScreen(
  page: Page,
): Promise<{ transitions: number; remounted: boolean; animated: number }> {
  return page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    return {
      transitions: w.__transitions as number,
      remounted: w.__screen !== document.querySelector('[data-slot="screen"]'),
      animated: (w.__anims as string[]).length,
    };
  });
}

/** Opens the drawer, closes it again, and reports what the screen did. */
async function openAndCloseDrawer(page: Page): Promise<{
  opening: Awaited<ReturnType<typeof readScreen>>;
  closing: Awaited<ReturnType<typeof readScreen>>;
}> {
  const drawer = page.getByRole("dialog", { name: "Add expense" });

  await watchScreen(page);
  await openAddDrawer(page);
  await expect(drawer).toBeVisible();
  await page.waitForTimeout(600);
  const opening = await readScreen(page);

  await watchScreen(page);
  await page.getByRole("button", { name: "Close" }).click();
  await expect(drawer).toBeHidden();
  await page.waitForTimeout(900);
  const closing = await readScreen(page);

  return { opening, closing };
}

const STILL = { transitions: 0, remounted: false, animated: 0 };

/**
 * The bottom bar is on every screen in the group, so the drawer opens over
 * whichever one you were reading — and every one of them has to hold still.
 * The overview alone passed while the transactions list underneath still slid,
 * because the screen it was keyed to was the group's own path rather than the
 * path it was actually on.
 */
test("every group screen holds still under the add-entry drawer", async ({
  page,
}) => {
  await registerAndSignIn(page);
  const groupId = await createGroup(page, { name: "Motion" });
  await addParticipant(page, groupId, "Blaise");

  // `/settle` rather than `/balances`: the screen was renamed with the
  // repayment drawer, and the old path now 404s — which has no bottom bar, so
  // the drawer this is about could not even be opened over it.
  for (const path of ["", "/expenses", "/settle", "/members"]) {
    await page.goto(`/groups/${groupId}${path}`);
    const { opening, closing } = await openAndCloseDrawer(page);

    expect(opening, `opening over /groups/<id>${path}`).toEqual(STILL);
    expect(closing, `closing over /groups/<id>${path}`).toEqual(STILL);
    await expect(page).toHaveURL(new RegExp(`/groups/${groupId}${path}$`));
  }
});

/**
 * The same URL, reached from outside the group, is not a drawer at all.
 *
 * `(.)` only intercepts within the group, so the dashboard's picker lands on
 * the standalone page — a screen in its own right, which must not be pinned to
 * the dashboard the way the drawer is pinned to the group behind it.
 *
 * Only the remount is asserted. This navigation crosses from the `(app)` shell
 * into the group's, so `<Screen>` is torn down with its layout and no view
 * transition runs at all — which is true either side of this change, and not
 * this test's business.
 */
test("reaching the same form from the dashboard is a screen of its own", async ({
  page,
}) => {
  await registerAndSignIn(page);
  const groupId = await createGroup(page, { name: "Motion outside" });
  await page.goto("/dashboard");

  await page.getByRole("button", { name: "Add expense" }).click();
  const picker = page.getByRole("dialog", { name: "Add to which group?" });
  await expect(picker).toBeVisible();

  await watchScreen(page);
  await picker.getByRole("link", { name: /Motion outside/ }).click();
  await expect(page).toHaveURL(new RegExp(`/groups/${groupId}/expenses/new$`));
  await page.waitForTimeout(600);

  const arrived = await readScreen(page);
  expect(arrived.remounted).toBe(true);
});

/**
 * The other half of the same rule: a move between two real screens still
 * animates. Keying every path to the same screen would silence the drawer and
 * the bottom bar alike, and pass the test above for the wrong reason.
 */
test("moving along the bottom bar still animates the screen", async ({
  page,
}) => {
  await registerAndSignIn(page);
  const groupId = await createGroup(page, { name: "Motion bar" });
  await page.goto(`/groups/${groupId}`);

  await watchScreen(page);
  await page.getByRole("link", { name: "Transactions", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/groups/${groupId}/expenses$`));
  await page.waitForTimeout(600);

  const moved = await readScreen(page);
  expect(moved.transitions).toBe(1);
  expect(moved.remounted).toBe(true);
  expect(moved.animated).toBeGreaterThan(0);
});

/**
 * The entry somebody just saved is marked beside its row, once.
 *
 * The form and the list never meet, so nothing short of the real app shows
 * that the mark survives the drawer closing and the server's answer arriving.
 */
test("a saved expense is marked in the list, and then it is not", async ({
  page,
}) => {
  await registerAndSignIn(page);
  const groupId = await createGroup(page, { name: "Motion saved" });
  await addParticipant(page, groupId, "Blaise");
  await page.goto(`/groups/${groupId}/expenses`);
  await openAddDrawer(page);
  await page.getByLabel("Description").fill("Dinner");
  await page.getByLabel("Amount").fill("30.00");
  await page.getByRole("button", { name: "Add expense" }).click();

  const marked = page.locator("[data-saved]");
  await expect(marked).toContainText("Dinner");
  await expect(marked).toHaveCount(0);
  await expect(page.getByText("Dinner").first()).toBeVisible();
});

/**
 * The keyboard animates nothing, and what it closes is really gone: Base UI
 * takes a closing surface away when its animation ends, so "no animation" that
 * never ends would leave it there for good.
 */
test("Escape closes a dialog at once, and takes it away", async ({ page }) => {
  await registerAndSignIn(page);
  const groupId = await createGroup(page, { name: "Motion keyboard" });
  await page.goto(`/groups/${groupId}/expenses`);
  await openAddDrawer(page);
  const drawer = page.getByRole("dialog", { name: "Add expense" });
  await expect(drawer).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(page.locator("html")).toHaveAttribute("data-input", "keyboard");
  await expect(drawer).toHaveCount(0);
  await expect(page.locator('[data-slot="sheet-overlay"]')).toHaveCount(0);
});

/**
 * The desktop menu, which the page flows into around the group being read.
 *
 * What is asserted is where the shapes come to rest, in a browser that lays
 * them out: the springs between are `spring.test.ts`'s, and a list whose three
 * copies had drifted apart would still pass every test without a layout.
 */
test("the page flows into the menu around the group being read", async ({
  page,
}) => {
  await registerAndSignIn(page);
  await createGroup(page, { name: "Lisbon" });
  const id = await createGroup(page, { name: "Flat 4B" });
  await page.goto(`/groups/${id}`);

  const menu = page.locator("[data-slot=app-sidebar]");
  /** The row under each edge of the bay, and how far its two copies are apart. */
  const bay = () =>
    menu.evaluate((side) => {
      const row = side.querySelector<HTMLElement>(
        "[data-tide-row][aria-current]",
      );
      const ink = side.querySelector<HTMLElement>(
        `[data-tide-ink="${row?.dataset.tideRow}"]`,
      );
      if (!row || !ink) return null;
      const box = row.getBoundingClientRect();
      const water = side.querySelector(".tide-shape")!;
      const shape = getComputedStyle(water).clipPath;
      return {
        apart: Math.round(
          Math.abs(box.top - ink.getBoundingClientRect().top) +
            Math.abs(box.left - ink.getBoundingClientRect().left),
        ),
        // Every number in the outline, to see the row's own edges among them.
        reaches: [box.top, box.bottom].every((edge) =>
          (shape.match(/-?\d+(\.\d+)?/g) ?? []).some(
            (n) => Math.abs(Number(n) - edge) < 1,
          ),
        ),
      };
    });

  await expect.poll(bay).toEqual({ apart: 0, reaches: true });

  // A group with nothing in it is settled, and folded away with the others.
  await menu.getByRole("button", { name: /^Settled up/ }).click();
  await menu.getByRole("link", { name: /^Lisbon/ }).click();
  await expect(menu.getByRole("link", { name: /^Lisbon/ })).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect.poll(bay).toEqual({ apart: 0, reaches: true });

  // Folded, the name of what is pointed at comes out past the menu's edge.
  await page.getByRole("button", { name: "Collapse the sidebar" }).click();
  await expect
    .poll(async () => Math.round((await menu.boundingBox())!.width))
    .toBe(72);
  await menu.getByRole("link", { name: "Home", exact: true }).hover();
  const poured = menu.locator(`[data-tide-name="/dashboard"]`);
  await expect
    .poll(() =>
      poured.evaluate((name) => {
        const layer = name.closest(".tide-shape")!;
        const right = name.getBoundingClientRect().right;
        const reach = (getComputedStyle(layer).clipPath.match(/[\d.]+/g) ?? [])
          .map(Number)
          .some((n) => n >= right);
        return reach && right > 72;
      }),
    )
    .toBe(true);
});

/**
 * The page slides on a layer of its own while the menu folds, and what is
 * `fixed` in it hangs from that layer instead of the window. On a page scrolled
 * down that is out of sight, for as long as it moves, unless it is held.
 */
test("what is pinned to the window stays there while the menu folds", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 420 });
  await registerAndSignIn(page);
  const groupId = await createGroup(page, { name: "Pinned" });
  await addParticipant(page, groupId, "Ada");
  await page.goto(`/groups/${groupId}/expenses/new`);
  await page.getByLabel("Description").fill("Dinner");
  await page.getByLabel("Amount").fill("80.00");
  await page.getByRole("button", { name: "Add expense" }).click();
  await expect(page).not.toHaveURL(/new$/);
  await page.goto(`/groups/${groupId}`);
  await expect(page.locator("[data-slot=position-strip]")).toBeAttached();
  await page.evaluate(() => window.scrollTo(0, 250));

  const seen = await page.evaluate(async () => {
    const main = document.querySelector<HTMLElement>("[data-slot=app-screen]")!;
    const fixed = [...main.querySelectorAll<HTMLElement>("*")].filter(
      (element) => {
        const { position, display } = getComputedStyle(element);
        return position === "fixed" && display !== "none";
      },
    );
    /** Where each stands in the window; and beside the menu, on the page. */
    const places = () =>
      fixed.map((element) => {
        const { top, left } = element.getBoundingClientRect();
        const { translate } = getComputedStyle(element);
        const drawn = Number.parseFloat(translate.split(" ")[1] ?? "0");
        return {
          top: Math.round(top - drawn),
          beside: Math.round(left - main.getBoundingClientRect().left),
        };
      });
    const before = places();
    const during: ReturnType<typeof places>[] = [];
    let slid = 0;
    // As a mouse, since nothing the keyboard does is animated.
    window.dispatchEvent(new PointerEvent("pointerdown"));
    document.querySelector<HTMLElement>("[data-tide-toggle]")!.click();
    for (let frame = 0; frame < 200; frame += 1) {
      await new Promise(requestAnimationFrame);
      if (!main.style.translate) break;
      slid += 1;
      during.push(places());
    }
    return {
      unmarked: fixed.filter((element) => !("pinned" in element.dataset))
        .length,
      count: fixed.length,
      scrolled: window.scrollY,
      slid,
      before,
      moved: during.filter(
        (each) => JSON.stringify(each) !== JSON.stringify(before),
      ),
      after: places(),
    };
  });

  // Or nothing slid, or was pinned, or scrolled, and the rest proves nothing.
  expect(seen.slid).toBeGreaterThan(2);
  expect(seen.count).toBeGreaterThan(1);
  expect(seen.scrolled).toBeGreaterThan(0);
  expect(seen.unmarked).toBe(0);
  expect(seen.moved).toEqual([]);
  expect(seen.after).toEqual(seen.before);
});

/**
 * In a browser, because that is what was wrong: the link around the logo is
 * grown over it to a finger's size, so a pointer never came over the logo.
 */
test("the logo in the menu splits the bill when it is pointed at", async ({
  page,
}) => {
  await registerAndSignIn(page);
  await page.goto("/dashboard");
  const home = page
    .locator("[data-slot=app-sidebar]")
    .getByRole("link", { name: "Balancia home" });
  await expect(home.locator("[data-splitting]")).toHaveCount(0);
  // Brought in again until it is noticed: a page that has only just loaded may
  // not be listening yet, and a pointer already there does not enter twice.
  await expect(async () => {
    await page.mouse.move(900, 600);
    await home.hover();
    await expect(home.locator("[data-splitting]")).toHaveCount(1, {
      timeout: 500,
    });
  }).toPass({ timeout: 10_000 });
  // Once, to the end, however long the pointer stays.
  await expect(home.locator("[data-splitting]")).toHaveCount(0);
});

/**
 * The tabs in a group's header are pressed one after another, so they have to
 * be where they were.
 *
 * The header used to take its width from the screen below it, and the
 * placeholder a screen shows while it loads is not a wide one: every press sent
 * the tabs sideways to the narrow column and back again, a hundred pixels at
 * 1250 and two hundred at 1600. A group with nothing in it is the harder case,
 * since its overview and its transactions are never wide at all.
 */
test("a group's tabs stay where they are while they are pressed", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await registerAndSignIn(page);
  const groupId = await createGroup(page, { name: "Still tabs" });
  await page.goto(`/groups/${groupId}`);

  // Held back, so the placeholder is on screen long enough to be seen.
  await page.route(`**/groups/${groupId}**`, async (route) => {
    const headers = route.request().headers();
    if (headers["rsc"] && !headers["next-router-prefetch"]) {
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    await route.continue();
  });

  await page.evaluate(() => {
    const seen = new Set<string>();
    let placeholders = 0;
    Object.assign(window, {
      __tabs: () => ({ places: [...seen], placeholders }),
    });
    const look = () => {
      const tabs = document.querySelector('[data-slot="app-group-tabs"] ul');
      const box = tabs?.getBoundingClientRect();
      seen.add(box ? `${box.left},${box.top}` : "gone");
      if (document.querySelector('[data-slot="screen"] > [role="status"]')) {
        placeholders += 1;
      }
      requestAnimationFrame(look);
    };
    look();
  });

  const tabs = page.locator('[data-slot="app-group-tabs"]');
  for (const [name, path] of [
    ["Transactions", "/expenses"],
    ["People", "/members"],
    ["Statistics", "/stats"],
    ["Activity", "/activity"],
    ["Settings", "/settings"],
    ["Overview", ""],
  ] as const) {
    await tabs.getByRole("link", { name }).click();
    await expect(page).toHaveURL(new RegExp(`/groups/${groupId}${path}$`));
    await expect(
      page.locator('[data-slot="screen"] > [role="status"]'),
    ).toHaveCount(0);
  }

  const { places, placeholders } = await page.evaluate(() =>
    (
      window as unknown as {
        __tabs: () => { places: string[]; placeholders: number };
      }
    ).__tabs(),
  );
  expect(placeholders, "a placeholder was shown").toBeGreaterThan(0);
  expect(places).toHaveLength(1);
});
