/**
 * Renders the picture: one screenshot of timeline.html per frame.
 *
 *   node docs/film/render.mjs                    every frame, into build/frames/
 *   node docs/film/render.mjs --from 20 --to 32  a stretch of it
 *   node docs/film/render.mjs --stills 3,9.5,25  single frames, into build/stills/
 *
 * The page is served from this directory by a few lines of HTTP, with one
 * addition: `/fonts.css` and `/media/*` hand over the application's own
 * fonts out of the production build (`.next/static`), so the film is set in
 * the faces the product is and none of them is copied into the repository.
 *
 * Frames are independent of one another — timeline.js draws from the time
 * alone — so they are shared out between several pages and can be re-rendered
 * a stretch at a time.
 */
import { chromium } from "@playwright/test";
import { createServer } from "node:http";
import { mkdir, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DURATION, FPS, HEIGHT, WIDTH } from "./film.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const STATIC = path.join(ROOT, ".next/static");
const BUILD = path.join(HERE, "build");
const WORKERS = Number(process.env.FILM_WORKERS ?? 4);

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".woff2": "font/woff2",
};

/** The build's @font-face rules, pointed at `/media/`. */
async function fontsCss() {
  const chunks = path.join(STATIC, "chunks");
  let css = "";
  for (const file of await readdir(chunks)) {
    if (!file.endsWith(".css")) continue;
    const text = await readFile(path.join(chunks, file), "utf8");
    for (const rule of text.match(/@font-face\{[^}]*\}/g) ?? []) {
      css += `${rule.replaceAll("../media/", "/media/")}\n`;
    }
  }
  if (!css) {
    throw new Error("No fonts found in .next/static — run `pnpm build` first.");
  }
  return css;
}

async function serve() {
  const fonts = await fontsCss();
  const server = createServer(async (request, response) => {
    try {
      const { pathname } = new URL(request.url, "http://film");
      if (pathname === "/fonts.css") {
        response.writeHead(200, { "content-type": TYPES[".css"] });
        response.end(fonts);
        return;
      }
      const base = pathname.startsWith("/media/") ? STATIC : HERE;
      const file = path.join(
        base,
        path.normalize(decodeURIComponent(pathname)),
      );
      if (!file.startsWith(base)) throw new Error("outside");
      const body = await readFile(file);
      response.writeHead(200, {
        "content-type": TYPES[path.extname(file)] ?? "application/octet-stream",
      });
      response.end(body);
    } catch {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}

function argument(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

async function openStage(browser, origin) {
  const page = await browser.newPage({
    viewport: { width: WIDTH, height: HEIGHT },
    deviceScaleFactor: 1,
  });
  page.on("pageerror", (error) => console.error("page:", error.message));
  await page.goto(`${origin}/timeline.html`);
  await page.evaluate(() => window.film.ready);
  return page;
}

async function main() {
  const { server, origin } = await serve();
  const browser = await chromium.launch({ channel: "chromium" });

  const stills = argument("stills");
  if (stills) {
    const out = path.join(BUILD, "stills");
    await mkdir(out, { recursive: true });
    const page = await openStage(browser, origin);
    for (const value of stills.split(",")) {
      const t = Number(value);
      await page.evaluate((time) => window.film.draw(time), t);
      await page.screenshot({ path: path.join(out, `${t.toFixed(2)}.png`) });
    }
  } else {
    const out = path.join(BUILD, "frames");
    await mkdir(out, { recursive: true });
    const first = Math.round(Number(argument("from") ?? 0) * FPS);
    const last = Math.round(Number(argument("to") ?? DURATION) * FPS);
    let next = first;
    let done = 0;
    const started = Date.now();
    await Promise.all(
      Array.from({ length: WORKERS }, async () => {
        const page = await openStage(browser, origin);
        while (next < last) {
          const frame = next;
          next += 1;
          await page.evaluate((time) => window.film.draw(time), frame / FPS);
          await page.screenshot({
            path: path.join(out, `${String(frame).padStart(5, "0")}.png`),
          });
          done += 1;
          if (done % 300 === 0) {
            const rate = done / ((Date.now() - started) / 1000);
            console.log(
              `${done}/${last - first} frames (${rate.toFixed(1)}/s)`,
            );
          }
        }
      }),
    );
    console.log(
      `${done} frames in ${((Date.now() - started) / 1000).toFixed(0)} s`,
    );
  }

  await browser.close();
  server.close();
}

await main();
