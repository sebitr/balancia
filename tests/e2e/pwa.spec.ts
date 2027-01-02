import { expect, test, type Page } from "@playwright/test";
import { palette } from "@/modules/auth/emails/tokens";
import {
  addParticipant,
  createGroup,
  expectToast,
  registerAndSignIn,
} from "./helpers";

/**
 * PWA installability: the manifest, its icons, and the offline shell.
 */
test("serves a valid, installable web app manifest", async ({ request }) => {
  const response = await request.get("/manifest.webmanifest");
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toContain("manifest+json");

  const manifest = (await response.json()) as {
    name: string;
    short_name: string;
    start_url: string;
    display: string;
    theme_color: string;
    background_color: string;
    icons: { src: string; sizes: string; purpose?: string }[];
  };

  // The minimum an installable PWA needs.
  expect(manifest.name).toContain("Balancia");
  expect(manifest.short_name).toBe("Balancia");
  expect(manifest.start_url).toBeTruthy();
  expect(manifest.display).toBe("standalone");
  expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
  expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/i);

  // 192 and 512 are what browsers require for the install prompt, plus a
  // maskable icon so Android does not letterbox it.
  const sizes = manifest.icons.map((icon) => icon.sizes);
  expect(sizes).toContain("192x192");
  expect(sizes).toContain("512x512");
  expect(
    manifest.icons.some((icon) => icon.purpose?.includes("maskable")),
  ).toBe(true);
});

test("every manifest icon actually resolves", async ({ request }) => {
  const manifest = (await (
    await request.get("/manifest.webmanifest")
  ).json()) as {
    icons: { src: string; type: string }[];
  };

  for (const icon of manifest.icons) {
    const response = await request.get(icon.src);
    expect(response.status(), `${icon.src} should exist`).toBe(200);
    expect(response.headers()["content-type"]).toContain("image/");
  }
});

test("links the manifest from the document head", async ({ page }) => {
  await page.goto("/");
  const manifestHref = await page
    .locator('link[rel="manifest"]')
    .getAttribute("href");
  expect(manifestHref).toBe("/manifest.webmanifest");

  const themeColor = await page
    .locator('meta[name="theme-color"]')
    .first()
    .getAttribute("content");
  expect(themeColor).toBeTruthy();
});

for (const [device, chosen] of [
  ["dark", "light"],
  ["light", "dark"],
] as const) {
  test(`the browser's bar follows a ${chosen} theme on a ${device} device`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: device });
    await page.addInitScript(
      (theme) => localStorage.setItem("balancia-theme", theme),
      chosen,
    );
    await page.goto("/sign-in");

    // The first tag that applies is the one a browser listens to. Painted on a
    // canvas, both colours come out as the same bytes whatever notation they
    // were written in.
    const bar = () =>
      page.evaluate(() => {
        const bytes = (colour: string) => {
          const context = document.createElement("canvas").getContext("2d")!;
          context.fillStyle = colour;
          context.fillRect(0, 0, 1, 1);
          return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
        };
        const applies = [
          ...document.querySelectorAll<HTMLMetaElement>(
            'meta[name="theme-color"]',
          ),
        ].find((meta) => !meta.media || matchMedia(meta.media).matches)!;
        const tag = bytes(applies.content);
        const ground = bytes(getComputedStyle(document.body).backgroundColor);
        return Math.max(...tag.map((byte, i) => Math.abs(byte - ground[i]!)));
      });
    // A rounding step between the two notations, and nothing the eye can see.
    await expect.poll(bar).toBeLessThanOrEqual(2);
  });
}

test("links a real Balancia favicon, not the framework default", async ({
  page,
  request,
}) => {
  await page.goto("/");

  // All three matter, and to different clients: the .ico is what Safari and
  // anything fetching /favicon.ico blind will take, the SVG is what modern
  // tabs prefer, and the apple-touch-icon is what iOS puts on the home screen.
  const hrefs = await page
    .locator('link[rel="icon"], link[rel="apple-touch-icon"]')
    .evaluateAll((links) =>
      links.map((link) => (link as HTMLLinkElement).getAttribute("href") ?? ""),
    );
  expect(hrefs.some((href) => href.startsWith("/favicon.ico"))).toBe(true);
  expect(hrefs.some((href) => href.startsWith("/icon.svg"))).toBe(true);
  expect(hrefs.some((href) => href.startsWith("/apple-icon.png"))).toBe(true);

  for (const href of hrefs) {
    const response = await request.get(href);
    expect(response.status(), `${href} should exist`).toBe(200);
    expect(response.headers()["content-type"]).toContain("image/");
  }

  // The scaffold favicon shipped here unnoticed once. It is a single 48px
  // Next.js logo; ours is the Balancia mark at three tab sizes, and the
  // directory count is the cheapest way to tell them apart.
  const ico = await (await request.get("/favicon.ico")).body();
  expect(ico.readUInt16LE(0)).toBe(0); // reserved
  expect(ico.readUInt16LE(2)).toBe(1); // type: icon
  expect(ico.readUInt16LE(4)).toBe(3); // 16, 32 and 48px entries

  const svg = (await (await request.get("/icon.svg")).text()).toLowerCase();
  // The plum ground and coral dot are the mark; the Next.js logo has neither.
  // Read from the palette `scripts/generate-icons.ts` draws them from, and
  // folded to one case: the file is generated, so neither the spelling of a
  // hex nor a retuned token is a promise this test should be holding anyone
  // to. Transcribed, it went stale the day the icons were regenerated.
  expect(svg).toContain(palette.ink.toLowerCase());
  expect(svg).toContain(palette.primary.toLowerCase());
});

/**
 * The worker is served from the root, and registered by the app, not by the
 * homepage.
 *
 * Installing it precaches a few megabytes of build chunks, which is the point
 * for somebody using the app and a strange thing to do to a visitor reading
 * the homepage — so only the app's own shells register it (see
 * `SerwistRegister`). Once registered it controls every page at the origin,
 * the homepage included, which is why the homepage is visited first: in the
 * test's fresh browser, before anything has had the chance.
 */
test("serves the service worker from the root, and registers it from the app rather than the homepage", async ({
  page,
  request,
}) => {
  const response = await request.get("/sw.js");
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toContain("javascript");

  const registeredScope = () =>
    page.evaluate(async () => {
      if (!("serviceWorker" in navigator)) return null;
      const registration = await navigator.serviceWorker.getRegistration("/");
      return registration?.scope ?? null;
    });

  // Waited on until the network is quiet: every chunk the homepage asked for
  // has arrived and run, so an effect that was going to register has had its
  // chance. The registration below is what shows this browser would have
  // noticed one.
  await page.goto("/", { waitUntil: "networkidle" });
  expect(await registeredScope()).toBeNull();

  await registerAndSignIn(page);

  // Registration is kicked off from an effect after hydration, so it is not
  // done by the time `goto` resolves. Poll rather than sample once: asserting
  // immediately tests how fast the page hydrates, not whether the worker
  // registers.
  await expect
    .poll(registeredScope, { timeout: 10_000 })
    .toBe(new URL("/", page.url()).href);
});

test("the service worker never caches authentication endpoints", async ({
  request,
}) => {
  const source = await (await request.get("/sw.js")).text();
  // The NetworkOnly rule for /api/auth must survive the build.
  expect(source).toContain("/api/auth");
});

test("shows an offline shell that says what will happen to an entry", async ({
  page,
}) => {
  await page.goto("/offline");
  await expect(
    page.getByRole("heading", { name: "You are offline" }),
  ).toBeVisible();
  /*
   * The assertion this replaces was the opposite promise — that nothing typed
   * here would be kept — and it was the honest one until #259 gave the shell an
   * outbox to put an entry in. What has to stay true is that the page says
   * which of the two it is, because somebody who reads it and closes the app is
   * owed an accurate answer either way.
   */
  await expect(
    page.getByText(/kept on this device and sent as soon as you are back/),
  ).toBeVisible();
});

/**
 * The worker answers a page load from its own copy when the server cannot, and
 * a balance on that copy is only as true as the moment it was drawn.
 */
test("a saved copy says so, and gives way to the real screen by itself", async ({
  page,
  context,
}) => {
  await registerAndSignIn(page);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  // Drawn once with the worker in charge, which is what keeps the copy.
  await page.reload();
  const copy = page.getByText(/This is a saved copy/);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(copy).toBeHidden();

  await context.setOffline(true);
  await page.reload();
  await expect(copy).toBeVisible();

  await context.setOffline(false);
  await expect(copy).toBeHidden({ timeout: 30_000 });
});

/**
 * What `docs/offline.md` promises somebody who opens the app with no signal.
 *
 * The heading above is in the prerendered HTML, so it is there whether or not
 * one script on the page is allowed to run, and for as long as it was the only
 * assertion nobody noticed that none was. The list and the form are drawn in
 * the browser, so they are what says the page is alive.
 */
test("cold-starting with no network lists a group and opens its form", async ({
  page,
  context,
}) => {
  await registerAndSignIn(page);
  const groupId = await createGroup(page, { name: "Lisbon trip" });

  // Opening the add screen is what puts the group on this device.
  await page.goto(`/groups/${groupId}/expenses/new`);
  await expect(page.getByLabel("Amount")).toBeVisible();
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });

  await context.setOffline(true);

  const refused: string[] = [];
  page.on("console", (message) => {
    if (/Content Security Policy/i.test(message.text())) {
      refused.push(message.text());
    }
  });

  // The page itself, and an address this device holds no copy of: the second
  // is how a cold start arrives, with the shell answering for another URL.
  for (const address of ["/offline", "/groups/new?never-visited"]) {
    await page.goto(address);
    await expect(
      page.getByRole("heading", { name: "You are offline" }),
    ).toBeVisible();
    const group = page.getByRole("button", { name: "Lisbon trip" });
    await expect(group).toBeVisible();
    await group.click();
    await expect(page.getByRole("dialog").getByLabel("Amount")).toBeVisible();
  }

  expect(refused).toEqual([]);
});

/**
 * An edit and a repayment made with no network, and what the server holds once
 * there is one again.
 */
test("an expense edited and a repayment recorded offline are sent on reconnect", async ({
  page,
  context,
}) => {
  await registerAndSignIn(page);
  const groupId = await createGroup(page, { name: "Lisbon trip" });
  await addParticipant(page, groupId, "Grace");
  const detail = await addExpense(page, groupId, "Dinner", "30.00");

  await context.setOffline(true);

  // The detail screen was opened with a server behind it, so the device holds
  // what the edit form needs.
  await page.getByRole("link", { name: "Edit" }).first().click();
  const form = page.getByRole("dialog");
  await expect(form.getByLabel("Description")).toHaveValue("Dinner");
  await form.getByLabel("Description").fill("Dinner by the river");
  await form.getByRole("button", { name: "Save changes" }).click();
  await expect(form).toBeHidden();
  await expect(
    page.getByRole("button", { name: /1 change waiting to sync/ }),
  ).toBeVisible();

  // The repayment, from the offline screen as a cold start reaches it.
  await page.goto("/offline");
  await page.getByRole("button", { name: "Lisbon trip" }).click();
  await form.getByRole("tab", { name: "Repayment" }).click();
  await expect(form.getByText(/Balances are not available/)).toBeVisible();
  await form
    .getByRole("radiogroup", { name: "From" })
    .getByRole("radio", { name: "Grace" })
    .click();
  await form
    .getByRole("radiogroup", { name: "To" })
    .getByRole("radio", { name: "Ada Lovelace" })
    .click();
  await form.getByLabel("Paying back").fill("15.00");
  await form.getByRole("button", { name: "Record repayment" }).click();
  await expect(form).toBeHidden();
  await expect(
    page.getByRole("button", { name: /2 changes waiting to sync/ }),
  ).toBeVisible();

  await context.setOffline(false);
  const written = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/api/groups/${groupId}/settlements`) &&
      response.request().method() === "POST",
  );
  await page.goto(`/groups/${groupId}`);
  expect((await written).status()).toBe(201);
  await expect(page.getByRole("button", { name: /to sync/ })).toBeHidden();

  await page.goto(detail);
  await expect(
    page.getByRole("heading", { name: "Dinner by the river" }),
  ).toBeVisible();
});

/**
 * The same expense saved by somebody else while this device was away. Neither
 * version is lost, and the person who typed the late one chooses.
 */
test("an offline edit of an expense changed meanwhile is held for the person", async ({
  page,
  context,
  browser,
}) => {
  await registerAndSignIn(page);
  const groupId = await createGroup(page, { name: "Porto" });
  await addParticipant(page, groupId, "Grace");
  const detail = await addExpense(page, groupId, "Taxi", "20.00");

  // A second device of the same account, which stays connected.
  const other = await browser.newContext({
    storageState: await context.storageState(),
  });
  const elsewhere = await other.newPage();

  await context.setOffline(true);
  await page.getByRole("link", { name: "Edit" }).first().click();
  const form = page.getByRole("dialog");
  await form.getByLabel("Description").fill("Taxi home");
  await form.getByRole("button", { name: "Save changes" }).click();
  await expect(form).toBeHidden();

  await elsewhere.goto(detail);
  await elsewhere.getByRole("link", { name: "Edit" }).first().click();
  const theirs = elsewhere.getByLabel("Description");
  await expect(theirs).toHaveValue("Taxi");
  await theirs.fill("Taxi to the airport");
  await elsewhere.getByRole("button", { name: "Save changes" }).click();
  await expect(theirs).toBeHidden();

  await context.setOffline(false);
  await page.goto(`/groups/${groupId}`);
  await page
    .getByRole("button", { name: /1 change could not be saved/ })
    .click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByText(/Somebody else changed/)).toBeVisible();
  await expect(sheet.getByText("Taxi to the airport")).toBeVisible();

  await sheet.getByRole("button", { name: "Use mine" }).click();
  await expect(page.getByRole("button", { name: /could not/ })).toBeHidden();
  await page.goto(detail);
  await expect(page.getByRole("heading", { name: "Taxi home" })).toBeVisible();

  await other.close();
});

/** Adds an expense online and leaves the page on its detail screen. */
async function addExpense(
  page: Page,
  groupId: string,
  description: string,
  amount: string,
): Promise<string> {
  await page.goto(`/groups/${groupId}/expenses/new`);
  await page.getByLabel("Description").fill(description);
  await page.getByLabel("Amount").fill(amount);
  await page.getByRole("button", { name: "Add expense" }).click();
  await expectToast(page, "Expense added");
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });

  await page.goto(`/groups/${groupId}/expenses`);
  await page
    .getByRole("table", { name: "Transactions" })
    .getByRole("link", { name: description, exact: true })
    .click();
  await expect(page.getByRole("heading", { name: description })).toBeVisible();
  return new URL(page.url()).pathname;
}
