import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { FreshnessNotice } from "./freshness-notice";

/**
 * A balance that is not current says so, and becomes current by itself.
 */

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
const wasSavedCopy = vi.hoisted(() => vi.fn<() => Promise<boolean>>());
vi.mock("@/lib/pwa/saved-copy", () => ({ wasSavedCopy }));

const NOW = new Date(2026, 9, 20, 16, 30);
const EARLIER_TODAY = new Date(2026, 9, 20, 14, 5).toISOString();
const YESTERDAY = new Date(2026, 9, 19, 14, 5).toISOString();

const health = vi.fn<() => Promise<Response>>();
const up = () => Promise.resolve(Response.json({ status: "ok" }));
const down = () => Promise.reject(new TypeError("Failed to fetch"));

function setOnline(online: boolean) {
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    get: () => online,
  });
  window.dispatchEvent(new Event(online ? "online" : "offline"));
}

const settle = () => act(() => vi.advanceTimersByTimeAsync(0));

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ now: NOW });
  vi.stubGlobal("fetch", health);
  health.mockImplementation(up);
  wasSavedCopy.mockResolvedValue(false);
  setOnline(true);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("FreshnessNotice", () => {
  it("says nothing about a screen the server just drew", async () => {
    renderWithIntl(<FreshnessNotice drawnAt={EARLIER_TODAY} />);
    await settle();
    expect(screen.queryByRole("status")).toBeNull();
    expect(health).not.toHaveBeenCalled();
  });

  it("dates a saved copy, and asks for the screen once the server answers", async () => {
    wasSavedCopy.mockResolvedValue(true);
    health.mockImplementation(down);
    const view = renderWithIntl(<FreshnessNotice drawnAt={EARLIER_TODAY} />);
    await settle();
    expect(screen.getByRole("status")).toHaveTextContent(/saved copy.*2:05/i);
    // Not while there is no server: a refresh that fails reloads the page,
    // and the worker would serve the same copy again, round and round.
    expect(refresh).not.toHaveBeenCalled();

    health.mockImplementation(up);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(refresh).toHaveBeenCalledTimes(1);

    // Still the old numbers until the new ones are drawn.
    expect(screen.getByRole("status")).toBeInTheDocument();
    view.rerender(<FreshnessNotice drawnAt={NOW.toISOString()} />);
    expect(screen.queryByRole("status")).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("gives the day as well when it was not today", async () => {
    wasSavedCopy.mockResolvedValue(true);
    renderWithIntl(<FreshnessNotice drawnAt={YESTERDAY} />);
    await settle();
    expect(screen.getByRole("status")).toHaveTextContent(/19.*2:05/);
  });

  it("does not take a login page answering for the server as the server", async () => {
    wasSavedCopy.mockResolvedValue(true);
    health.mockImplementation(async () => new Response("<html>Wi-Fi</html>"));
    renderWithIntl(<FreshnessNotice drawnAt={EARLIER_TODAY} />);
    await settle();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("tries again at once when the network comes back", async () => {
    wasSavedCopy.mockResolvedValue(true);
    health.mockImplementation(down);
    renderWithIntl(<FreshnessNotice drawnAt={EARLIER_TODAY} />);
    await settle();
    health.mockImplementation(up);
    act(() => setOnline(true));
    await settle();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("says when there is no network under a screen that was current", async () => {
    renderWithIntl(<FreshnessNotice drawnAt={EARLIER_TODAY} />);
    await settle();
    act(() => setOnline(false));
    expect(screen.getByRole("status")).toHaveTextContent(/You are offline/);
    act(() => setOnline(true));
    expect(screen.queryByRole("status")).toBeNull();
  });
});
