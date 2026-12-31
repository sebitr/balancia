import { afterEach, describe, expect, it, vi } from "vitest";
import {
  answerSavedCopyQuestion,
  savedCopyPlugin,
  wasSavedCopy,
} from "./saved-copy";

/**
 * How a page learns that the service worker drew it from its own cache.
 *
 * The two halves are run against each other: what the worker's plugin noted,
 * asked for by the page over the channel the worker answers on.
 */

const navigation = (clientId: string) =>
  ({
    type: "fetch",
    resultingClientId: clientId,
  }) as unknown as ExtendableEvent;

/** The worker starts on a navigation, then the cache is consulted, or not. */
async function served(clientId: string, copy: Response | undefined) {
  const event = navigation(clientId);
  await savedCopyPlugin.handlerWillStart!({ event } as never);
  if (copy === undefined) return;
  const given = await savedCopyPlugin.cachedResponseWillBeUsed!({
    event,
    cachedResponse: copy,
  } as never);
  // It watches; it changes nothing about what is served.
  expect(given).toBe(copy);
}

/** A page with that client id, asking the worker above. */
function pageAs(clientId: string) {
  vi.stubGlobal("navigator", {
    serviceWorker: {
      controller: {
        postMessage: (data: unknown, ports: MessagePort[]) =>
          answerSavedCopyQuestion({
            data,
            ports,
            source: { id: clientId },
          } as unknown as ExtendableMessageEvent),
      },
    },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a page asking whether it is a saved copy", () => {
  it("is told so when the cache answered for the network", async () => {
    await served("late", new Response("old"));
    pageAs("late");
    expect(await wasSavedCopy()).toBe(true);
  });

  it("is told no when the server answered", async () => {
    await served("live", undefined);
    pageAs("live");
    expect(await wasSavedCopy()).toBe(false);
  });

  it("is told about itself, not about another tab", async () => {
    await served("other-tab", new Response("old"));
    pageAs("this-tab");
    expect(await wasSavedCopy()).toBe(false);
  });

  it("is told once: a screen reached from it by a link is not that copy", async () => {
    await served("once", new Response("old"));
    pageAs("once");
    expect(await wasSavedCopy()).toBe(true);
    expect(await wasSavedCopy()).toBe(false);
  });

  it("is told no when a saved redirect led to a page the server answered", async () => {
    await served("moved", new Response(null, { status: 200 }));
    await served("moved", undefined);
    pageAs("moved");
    expect(await wasSavedCopy()).toBe(false);
  });

  it("takes no worker, and a worker that says nothing, for a no", async () => {
    vi.stubGlobal("navigator", {});
    expect(await wasSavedCopy()).toBe(false);

    // The worker of an earlier version, which does not know the question.
    vi.useFakeTimers();
    vi.stubGlobal("navigator", {
      serviceWorker: { controller: { postMessage: () => {} } },
    });
    const answer = wasSavedCopy();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await answer).toBe(false);
  });

  it("answers nothing else sent to the worker", () => {
    expect(
      answerSavedCopyQuestion({
        data: { type: "SKIP_WAITING" },
        ports: [],
        source: { id: "x" },
      } as unknown as ExtendableMessageEvent),
    ).toBe(false);
  });
});
