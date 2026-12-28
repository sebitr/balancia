import { expect, test, type Page } from "@playwright/test";
import { createGroup, openAddDrawer, registerAndSignIn } from "./helpers";

/**
 * What scrolls on a desktop window, with a scrollbar that takes up room.
 *
 * Playwright hides scrollbars, which is what a Mac with a trackpad looks like
 * and is not what Windows, most of Linux or a Mac with a mouse do. There the
 * bar takes about 15px from the page when it appears, and everything centred
 * beside the sidebar moves by half of that. A file of its own, because this
 * can only be said for the whole browser and not for one test.
 */
test.use({
  launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] },
  viewport: { width: 1600, height: 900 },
});

const SHORT = ["", "/expenses", "/members", "/settings"] as const;

/** A window in which Settings is longer than the window and People is not. */
const LOW = { width: 1600, height: 640 };

/** Where the centred column and the tabs start, and what the page scrolls. */
async function measure(page: Page) {
  return page.evaluate(() => {
    const left = (selector: string) =>
      document.querySelector(selector)?.getBoundingClientRect().left;
    const root = document.documentElement;
    const screen = document.querySelector('[data-slot="screen"]');
    return {
      overflow: root.scrollHeight - root.clientHeight,
      screenBottom: screen?.getBoundingClientRect().bottom,
      column: left('[data-slot="screen"]'),
      tabs: left('[data-slot="app-group-tabs"] ul'),
    };
  });
}

test("a group screen with little in it does not scroll on a desktop window", async ({
  page,
}) => {
  await registerAndSignIn(page);
  const groupId = await createGroup(page, { name: "Short" });

  for (const path of SHORT) {
    await page.goto(`/groups/${groupId}${path}`);
    await expect(
      page.locator('[data-slot="screen"] > [role="status"]'),
    ).toHaveCount(0);
    const { overflow, screenBottom } = await measure(page);
    expect(overflow, `/groups/<id>${path}`).toBe(0);
    // And still reaches the bottom of the window, because the picture the
    // view transition takes of it has to cover everything under the header.
    expect(screenBottom, `/groups/<id>${path}`).toBe(900);
  }

  // In a low window Settings is longer than the window, and ends where its
  // content does rather than a header's height later.
  await page.setViewportSize(LOW);
  await page.goto(`/groups/${groupId}/settings`);
  await expect(
    page.locator('[data-slot="screen"] > [role="status"]'),
  ).toHaveCount(0);
  expect((await measure(page)).overflow).toBeGreaterThan(0);
  const tail = await page.evaluate(() => {
    const screen = document.querySelector('[data-slot="screen"]')!;
    const end = Math.max(
      ...[...screen.children].map(
        (child) => child.getBoundingClientRect().bottom,
      ),
    );
    const box = screen.getBoundingClientRect();
    return (
      box.bottom - parseFloat(getComputedStyle(screen).paddingBottom) - end
    );
  });
  expect(Math.abs(tail)).toBeLessThan(1);
});

test("a scrollbar coming and going moves nothing sideways", async ({
  page,
}) => {
  await registerAndSignIn(page);
  const groupId = await createGroup(page, { name: "Still column" });
  await page.setViewportSize(LOW);
  await page.goto(`/groups/${groupId}/members`);
  const start = await measure(page);
  expect(start.overflow).toBe(0);

  const tabs = page.locator('[data-slot="app-group-tabs"]');
  const scrolls = new Set<boolean>();
  for (const [name, path] of [
    ["Settings", "/settings"],
    ["Activity", "/activity"],
    ["Statistics", "/stats"],
    ["People", "/members"],
    ["Transactions", "/expenses"],
    ["Overview", ""],
  ] as const) {
    await tabs.getByRole("link", { name }).click();
    await expect(page).toHaveURL(new RegExp(`/groups/${groupId}${path}$`));
    await expect(
      page.locator('[data-slot="screen"] > [role="status"]'),
    ).toHaveCount(0);
    const now = await measure(page);
    scrolls.add(now.overflow > 0);
    expect(now.tabs, `tabs on ${name}`).toBe(start.tabs);
    expect(now.column, `column on ${name}`).toBe(start.column);
  }
  // Or the bar never came and went, and the above proves nothing.
  expect(scrolls.size, "some tabs scroll and some do not").toBe(2);

  // The drawer locks the page behind it, which takes the bar away. The page
  // makes up for that whether there was a bar to take or only the room for
  // one, and the backdrop covers the window to its very edge.
  for (const path of ["/members", "/settings"]) {
    await page.goto(`/groups/${groupId}${path}`);
    await openAddDrawer(page);
    await expect(
      page.getByRole("dialog", { name: "Add expense" }),
    ).toBeVisible();
    await expect(page.locator("body")).toHaveCSS("overflow-y", "hidden");
    const under = await measure(page);
    expect(under.tabs, `tabs under the drawer, ${path}`).toBe(start.tabs);
    expect(under.column, `column under the drawer, ${path}`).toBe(start.column);
    const backdrop = await page
      .locator('[data-slot="sheet-overlay"]')
      .boundingBox();
    expect(backdrop?.width).toBe(1600);
  }
});
