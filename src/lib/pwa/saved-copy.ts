import type { SerwistPlugin } from "serwist";

/**
 * Whether a page was drawn from the service worker's copy of it.
 *
 * The worker answers a page load from `balancia-pages` when the server fails
 * or takes over five seconds (`src/app/sw.ts`), and the page it hands over is
 * the one from last time, balances included, with nothing on it to say so. The
 * page cannot tell by itself: a response's headers are not shown to it, and
 * the time printed in the page is the server's clock against the device's. So
 * the worker notes whom it gave a copy to, and the page asks.
 *
 * The first half of this file runs in the worker and the second in the page.
 */

const QUESTION = "balancia:saved-copy?";

/** Longer than a worker needs to wake, shorter than anybody waits for. */
const ANSWER_WITHIN_MS = 2_000;

/** The pages given a copy and not yet told, by the id the browser gives each. */
const given = new Set<string>();

function pageOf(event: ExtendableEvent): string {
  return (event as FetchEvent).resultingClientId ?? "";
}

/** Goes on the page cache's strategy. It watches, and changes no response. */
export const savedCopyPlugin: SerwistPlugin = {
  // A saved redirect and the page it leads to are one page's two requests, and
  // it is the last of them that is on the screen.
  handlerWillStart: async ({ event }) => {
    given.delete(pageOf(event));
  },
  cachedResponseWillBeUsed: async ({ event, cachedResponse }) => {
    const page = pageOf(event);
    if (cachedResponse && page) given.add(page);
    return cachedResponse;
  },
};

/** Answers a page's question; false for a message that is not it. */
export function answerSavedCopyQuestion(
  event: Pick<ExtendableMessageEvent, "data" | "ports" | "source">,
): boolean {
  if (event.data !== QUESTION) return false;
  const page = event.source && "id" in event.source ? event.source.id : "";
  // Told once. The page's next screens come from the server, by a link rather
  // than a page load, under the same id.
  event.ports[0]?.postMessage(given.delete(page));
  return true;
}

/** Asked by the page. No worker, or one that does not answer, is a no. */
export function wasSavedCopy(): Promise<boolean> {
  const worker =
    "serviceWorker" in navigator ? navigator.serviceWorker.controller : null;
  if (!worker) return Promise.resolve(false);

  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    const finish = (saved: boolean) => {
      clearTimeout(timer);
      port1.close();
      resolve(saved);
    };
    const timer = setTimeout(() => finish(false), ANSWER_WITHIN_MS);
    port1.onmessage = (event) => finish(event.data === true);
    worker.postMessage(QUESTION, [port2]);
  });
}
