import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import { AssistantStage } from "./AssistantStage";
import { MotionRoot } from "./MotionRoot";
import { Untangle } from "./Untangle";

/**
 * The server cannot know that a reader asked for less motion, so the first
 * client render must not act on it either (React #418).
 */

afterEach(() => {
  vi.unstubAllGlobals();
});

/** One media list for every query, so that a listener hears the change. */
function preference() {
  const listeners = new Set<(event: unknown) => void>();
  const media = {
    matches: false,
    addEventListener: (_: string, listener: (event: unknown) => void) => {
      listeners.add(listener);
    },
    removeEventListener: (_: string, listener: (event: unknown) => void) => {
      listeners.delete(listener);
    },
    addListener: () => {},
    removeListener: () => {},
  };
  vi.stubGlobal("matchMedia", () => media);
  return {
    reduce() {
      media.matches = true;
      listeners.forEach((listener) => listener(media));
    },
  };
}

describe("the homepage's moving parts, with reduced motion", () => {
  it("hydrate what the server sent, then drop the pause button", async () => {
    const reader = preference();
    const page = (
      <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
        <MotionRoot>
          <AssistantStage />
          <Untangle />
        </MotionRoot>
      </NextIntlClientProvider>
    );
    // The server's render, which knows of no preference.
    const container = document.createElement("div");
    container.innerHTML = renderToString(page);
    document.body.append(container);
    const pause = () =>
      container.querySelector(`[aria-label="${en.marketing.stage.pause}"]`);
    expect(pause()).not.toBeNull();

    reader.reduce();
    const onRecoverableError = vi.fn();
    const root = await act(async () =>
      hydrateRoot(container, page, { onRecoverableError }),
    );

    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(pause()).toBeNull();

    act(() => root.unmount());
    container.remove();
  });
});
