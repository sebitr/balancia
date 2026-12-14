/**
 * Records the takes the film is cut from.
 *
 *   BASE=http://localhost:3004 node docs/film/record.mjs [take …]
 *
 * Each take drives the real application on a phone viewport and saves what the
 * browser painted — Chromium's own screencast, so sheets, drawers and counters
 * move as they do under a thumb — as numbered JPEG frames in
 * `build/takes/<take>/`, beside a `take.json` holding each frame's time and
 * every tap and keystroke with where and when it happened. The timeline draws
 * the touch marks and places the interface sounds from that list, which is why
 * neither can drift from the picture.
 *
 * It expects the instance to hold what `pnpm db:seed` creates and nothing
 * else; the takes run in the order of the story and each leaves the database
 * as the next one needs it. See README.md in this directory.
 */
import { chromium } from "@playwright/test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { connect, createApiKey } from "./assistant.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BUILD = process.env.FILM_BUILD ?? path.join(HERE, "build");
const BASE = process.env.BASE ?? "http://localhost:3004";
const EMAIL = process.env.FILM_EMAIL ?? "ada@example.com";
const PASSWORD = process.env.FILM_PASSWORD ?? "balancia-dev-password";

export const PHONE = { width: 390, height: 844 };
const SCALE = 2;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** One recording: a page, its screencast, and the list of what was done. */
class Take {
  constructor(name, page, cdp) {
    this.name = name;
    this.page = page;
    this.cdp = cdp;
    this.dir = path.join(BUILD, "takes", name);
    this.frames = [];
    this.events = [];
    this.writes = [];
    this.start = 0;
  }

  now() {
    return Date.now() / 1000 - this.start;
  }

  async begin() {
    await rm(this.dir, { recursive: true, force: true });
    await mkdir(this.dir, { recursive: true });
    this.cdp.on("Page.screencastFrame", (frame) => {
      // Acknowledge first: Chromium sends the next frame only once this one
      // has been taken, so a slow disk must not be what sets the frame rate.
      void this.cdp
        .send("Page.screencastFrameAck", { sessionId: frame.sessionId })
        .catch(() => {});
      if (!this.start) return;
      const index = this.frames.length;
      const file = `${String(index).padStart(5, "0")}.jpg`;
      this.frames.push({ t: frame.metadata.timestamp - this.start, file });
      this.writes.push(
        writeFile(path.join(this.dir, file), Buffer.from(frame.data, "base64")),
      );
    });
    await this.cdp.send("Page.startScreencast", {
      format: "jpeg",
      quality: 95,
      maxWidth: PHONE.width * SCALE,
      maxHeight: PHONE.height * SCALE,
      everyNthFrame: 1,
    });
    this.start = Date.now() / 1000;
  }

  async end() {
    await this.cdp.send("Page.stopScreencast");
    await Promise.all(this.writes);
    const frames = this.frames.filter((frame) => frame.t >= 0);
    await writeFile(
      path.join(this.dir, "take.json"),
      JSON.stringify(
        {
          name: this.name,
          size: PHONE,
          duration: this.now(),
          frames,
          events: this.events,
        },
        null,
        1,
      ),
    );
    const fps = frames.length / Math.max(0.001, this.now());
    console.log(
      `${this.name}: ${frames.length} frames over ${this.now().toFixed(1)} s (${fps.toFixed(0)} fps)`,
    );
  }

  mark(label) {
    this.events.push({ t: this.now(), kind: "mark", label });
  }

  async wait(ms) {
    await sleep(ms);
  }

  /** Tap the middle of a locator, as a thumb would, and note where. */
  async tap(locator, label) {
    await locator.waitFor({ state: "visible", timeout: 15_000 });
    await locator.scrollIntoViewIfNeeded();
    const box = await locator.boundingBox();
    if (!box) throw new Error(`Nothing to tap for ${label}`);
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    this.events.push({ t: this.now(), kind: "tap", x, y, label });
    // The mark is drawn before the app answers, as a finger arrives before
    // the screen does.
    await sleep(140);
    await this.page.touchscreen.tap(x, y);
  }

  /** Type into whatever has focus, one key at a time. */
  async type(text, { delay = 70 } = {}) {
    for (const character of text) {
      this.events.push({ t: this.now(), kind: "key", character });
      await this.page.keyboard.type(character);
      await sleep(delay * (0.7 + Math.random() * 0.6));
    }
  }

  /** Scroll the page smoothly by `dy` CSS pixels over `ms`. */
  async scroll(dy, ms = 700) {
    this.events.push({ t: this.now(), kind: "scroll", dy });
    await this.page.evaluate(
      ([distance, duration]) =>
        new Promise((resolve) => {
          const scroller = document.scrollingElement;
          const from = scroller.scrollTop;
          const begun = performance.now();
          const step = (time) => {
            const p = Math.min(1, (time - begun) / duration);
            const eased = p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2;
            scroller.scrollTop = from + distance * eased;
            if (p < 1) requestAnimationFrame(step);
            else resolve();
          };
          requestAnimationFrame(step);
        }),
      [dy, ms],
    );
  }
}

async function signIn(context) {
  const page = await context.newPage();
  await page.goto(`${BASE}/sign-in`);
  await page.fill('input[name="email"]', EMAIL);
  await page.fill('input[name="password"]', PASSWORD);
  await page.click('button:has-text("Sign in")');
  await page.waitForURL((url) => !url.pathname.includes("sign-in"));
  await page.close();
}

async function tripUrl(page) {
  await page.goto(`${BASE}/dashboard`);
  const href = await page
    .getByRole("link", { name: /Lisbon trip/ })
    .first()
    .getAttribute("href");
  return `${BASE}${href}`;
}

/* ── The takes ─────────────────────────────────────────────────────────── */

const TAKES = {
  /** Scenes 2 and 3: add the dinner, look at every way to split it, save. */
  async add(take, { trip }) {
    const { page } = take;
    await page.goto(trip);
    await page.waitForTimeout(1500);
    await take.begin();
    await take.wait(900);
    take.mark("overview");
    await take.tap(page.getByRole("link", { name: "Add", exact: true }), "add");
    await take.wait(900);
    take.mark("sheet");
    await take.tap(page.getByLabel("Amount"), "amount");
    await take.wait(250);
    await take.type("48.60", { delay: 110 });
    await take.wait(350);
    await take.tap(page.locator("#entry-description"), "description");
    await take.wait(200);
    await take.type("Dinner at Time Out Market", { delay: 42 });
    take.mark("typed");
    // The category arrives by itself, suggested on the instance.
    await page
      .getByRole("button", { name: /Category Restaurants/ })
      .waitFor({ timeout: 10_000 });
    take.mark("category");
    await take.wait(1100);
    await take.tap(page.getByRole("button", { name: /PAID BY/i }), "split");
    await take.wait(1300);
    take.mark("split");
    await take.tap(
      page.getByRole("button", { name: "Shares", exact: true }),
      "shares",
    );
    await take.wait(650);
    await take.tap(
      page.getByRole("button", { name: "One more share for you" }),
      "plus",
    );
    await take.wait(900);
    take.mark("shares");
    await take.tap(
      page.getByRole("button", { name: "Exact", exact: true }),
      "exact",
    );
    await take.wait(1000);
    take.mark("exact");
    await take.tap(
      page.getByRole("button", { name: "Percent", exact: true }),
      "percent",
    );
    await take.wait(1000);
    take.mark("percent");
    await take.tap(
      page.getByRole("button", { name: "Equally", exact: true }),
      "equally",
    );
    await take.wait(900);
    take.mark("equally");
    await take.tap(
      page.getByRole("button", { name: "Done", exact: true }),
      "done",
    );
    await take.wait(1000);
    take.mark("back");
    await take.tap(
      page.getByRole("button", { name: "Add expense", exact: true }),
      "save",
    );
    take.mark("saved");
    await take.wait(3500);
    await take.end();
  },

  /**
   * Scene 4: the assistant records the pastries and reads the balances back,
   * through `/mcp`, while the phone sits on the group. The person then opens
   * Transactions and finds the entry there.
   */
  async assistant(take, { trip, context }) {
    const { page } = take;
    const key = await createApiKey(context, BASE);
    const client = connect(BASE, key);
    await client.initialize();
    await page.goto(trip);
    await page.waitForTimeout(1500);
    await take.begin();
    await take.wait(1500);
    take.mark("asked");
    const added = await client.call("balancia_add_expense", {
      group: "Lisbon trip",
      description: "Pastéis de Belém",
      amount: "14.40",
      paidBy: "Blaise",
    });
    take.mark("added");
    await take.wait(700);
    await take.tap(
      page.getByRole("link", { name: "Transactions", exact: true }),
      "transactions",
    );
    await take.wait(2400);
    take.mark("listed");
    const group = await client.call("balancia_get_group", {
      group: "Lisbon trip",
    });
    await take.tap(
      page.getByRole("link", { name: /Pastéis de Belém/ }).first(),
      "entry",
    );
    await take.wait(3200);
    take.mark("entry");
    await take.end();
    await writeFile(
      path.join(BUILD, "assistant.json"),
      JSON.stringify(
        {
          added: added.structuredContent ?? added,
          group: group.structuredContent ?? group,
        },
        null,
        1,
      ),
    );
  },

  /** Scene 5: record both repayments; the group comes to rest at zero. */
  async settle(take, { trip }) {
    const { page } = take;
    await page.goto(trip);
    await page.waitForTimeout(1500);
    await take.begin();
    await take.wait(900);
    await take.tap(
      page.getByRole("link", { name: "Settle up" }).first(),
      "settle",
    );
    await take.wait(1700);
    take.mark("plan");
    for (const who of ["Grace", "Blaise"]) {
      await take.tap(
        page.getByRole("link", {
          name: new RegExp(`Record ${who}'s repayment`),
        }),
        `paid-${who}`,
      );
      await take.wait(1500);
      take.mark(`form-${who}`);
      await take.tap(
        page.getByRole("button", { name: /^(Record|Add) repayment$/ }),
        `record-${who}`,
      );
      await take.wait(2300);
      take.mark(`recorded-${who}`);
    }
    await take.wait(2500);
    take.mark("square");
    await take.end();
  },
};

/* ── Runner ────────────────────────────────────────────────────────────── */

async function main() {
  const wanted = process.argv.slice(2);
  const names = wanted.length > 0 ? wanted : Object.keys(TAKES);
  const browser = await chromium.launch({
    channel: "chromium",
    // The screencast is taken at the window's own scale, not the emulated
    // one, so the window itself is given two device pixels to the point.
    args: ["--force-device-scale-factor=2"],
  });
  const context = await browser.newContext({
    viewport: PHONE,
    deviceScaleFactor: SCALE,
    isMobile: true,
    hasTouch: true,
    locale: "en-GB",
    timezoneId: "Europe/Lisbon",
    reducedMotion: "no-preference",
  });
  await signIn(context);
  const scout = await context.newPage();
  const trip = await tripUrl(scout);
  await scout.close();

  for (const name of names) {
    const run = TAKES[name];
    if (!run) throw new Error(`No take called ${name}`);
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await run(new Take(name, page, cdp), { trip, context });
    await page.close();
  }
  await browser.close();
}

await main();
