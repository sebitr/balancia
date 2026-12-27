import { createRequire } from "node:module";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { REVEAL_AT_ONCE } from "./reveal-at-once";

// Required, since none of the three comes with types where it is taken from.
const load = createRequire(import.meta.url);

interface Page {
  readonly window: Window & typeof globalThis;
}
const { JSDOM } = load("jsdom") as {
  JSDOM: new (html: string, options: object) => Page;
};
// The copies Next renders the app with, which are not the ones in package.json.
const { createElement, Suspense, use } = load(
  "next/dist/compiled/react",
) as typeof import("react");
const { renderToPipeableStream } = load(
  "next/dist/compiled/react-dom/server.node",
) as typeof import("react-dom/server");

/*
 * React's own page, run in a browser's stead: a placeholder goes out first,
 * and what it stands for follows a moment later. If React renames what the
 * script reaches for, nothing breaks for anybody except the first of these.
 */
async function msHeldBack(head: string): Promise<number> {
  let answer = (_: string) => {};
  const data = new Promise<string>((resolve) => (answer = resolve));
  const Late = () => createElement("p", { id: "late" }, use(data));

  const dom = new JSDOM(`<!doctype html><head>${head}</head><body></body>`, {
    runScripts: "dangerously",
    pretendToBeVisual: true,
  });
  open.push(dom);
  const { document } = dom.window;

  // Written as it arrives. A script set through innerHTML never runs, so each
  // is made again by hand, which is what the parser would have done.
  let arrived = 0;
  const out = new PassThrough();
  out.on("data", (chunk: Buffer) => {
    const html = chunk.toString();
    if (html.includes('id="late"')) arrived = performance.now();
    const holder = document.createElement("div");
    holder.innerHTML = html;
    const scripts = [...holder.querySelectorAll("script")].map((script) => {
      script.remove();
      return script.textContent;
    });
    document.body.append(...holder.childNodes);
    for (const code of scripts) {
      const script = document.createElement("script");
      script.textContent = code;
      document.body.append(script);
    }
    // Only once the placeholder has been painted, which is what React times.
    if (html.includes('id="skeleton"')) {
      dom.window.requestAnimationFrame(() =>
        dom.window.requestAnimationFrame(() => answer("balances")),
      );
    }
  });

  renderToPipeableStream(
    createElement(
      "main",
      null,
      createElement(
        Suspense,
        { fallback: createElement("p", { id: "skeleton" }, "…") },
        createElement(Late),
      ),
    ),
  ).pipe(out);

  while (!document.querySelector("main #late")) {
    if (arrived && performance.now() - arrived > 2000) {
      throw new Error(`never revealed: ${document.body.innerHTML}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return performance.now() - arrived;
}

const open: Page[] = [];
afterEach(() => {
  for (const dom of open.splice(0)) dom.window.close();
});

describe("content that has arrived", () => {
  it("is shown at once, not when React's wait is over", async () => {
    expect(await msHeldBack(`<script>${REVEAL_AT_ONCE}</script>`)).toBeLessThan(
      150,
    );
  });

  it("is what React holds back without the script", async () => {
    // Not a wish: the day this fails, the script has nothing left to do.
    expect(await msHeldBack("")).toBeGreaterThan(200);
  });
});
