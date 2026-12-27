// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetFailures, listenToGroup } from "./listen";

/**
 * When a page holds a stream and when it lets go, against a stand-in for the
 * browser's `EventSource`, with the clock faked.
 */

class FakeSource {
  static all: FakeSource[] = [];
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  readonly named = new Map<string, (event: { data: string }) => void>();
  addEventListener(name: string, hear: (event: { data: string }) => void) {
    this.named.set(name, hear);
  }
  constructor(readonly url: string) {
    FakeSource.all.push(this);
  }
  close() {
    this.closed = true;
  }
}

const open = () => FakeSource.all.filter((source) => !source.closed);
const last = () => FakeSource.all.at(-1)!;

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

function setOnline(online: boolean) {
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    get: () => online,
  });
  window.dispatchEvent(new Event(online ? "online" : "offline"));
}

const MINUTE = 60_000;
const onCount = vi.fn();
let stop: () => void = () => {};
const listen = (mark = "10.2.all") => {
  stop = listenToGroup({ groupId: "g1", mark, onCount });
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("EventSource", FakeSource);
  FakeSource.all = [];
  onCount.mockReset();
  forgetFailures();
  setOnline(true);
  setVisibility("visible");
});

afterEach(() => {
  stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("listening to a group", () => {
  it("opens one stream a moment after the page, with the page's mark", () => {
    listen();
    // Tapping through three screens is not three connections.
    expect(open()).toHaveLength(0);
    vi.advanceTimersByTime(2_000);
    expect(open()).toHaveLength(1);
    expect(last().url).toBe("/api/groups/g1/live?since=10.2.all");

    last().onmessage?.({ data: "3" });
    expect(onCount).toHaveBeenLastCalledWith(3);
  });

  it("holds nothing while the page is out of sight, and asks again on return", () => {
    listen();
    vi.advanceTimersByTime(2_000);
    setVisibility("hidden");
    expect(open()).toHaveLength(0);
    vi.advanceTimersByTime(60 * MINUTE);
    expect(open()).toHaveLength(0);

    setVisibility("visible");
    vi.advanceTimersByTime(2_000);
    expect(open()).toHaveLength(1);
    // The same mark, so whatever happened meanwhile is in the first answer.
    expect(last().url).toContain("10.2.all");
  });

  it("holds nothing offline", () => {
    setOnline(false);
    listen();
    vi.advanceTimersByTime(10 * MINUTE);
    expect(FakeSource.all).toHaveLength(0);
    setOnline(true);
    vi.advanceTimersByTime(2_000);
    expect(open()).toHaveLength(1);
    setOnline(false);
    expect(open()).toHaveLength(0);
  });

  it("lets go when it is stopped", () => {
    listen();
    vi.advanceTimersByTime(2_000);
    stop();
    expect(open()).toHaveLength(0);
    vi.advanceTimersByTime(60 * MINUTE);
    setVisibility("visible");
    vi.advanceTimersByTime(60 * MINUTE);
    expect(FakeSource.all).toHaveLength(1);
  });

  it("asks less and less often where the stream cannot be had", () => {
    listen();
    for (let second = 0; second < 60 * 60; second += 1) {
      vi.advanceTimersByTime(1_000);
      for (const source of open()) source.onerror?.();
    }
    // An hour of refusals: a handful at first, then one every few minutes.
    expect(FakeSource.all.length).toBeGreaterThan(8);
    expect(FakeSource.all.length).toBeLessThan(35);
    expect(onCount).not.toHaveBeenCalled();
  });

  it("does not start from scratch on the next screen", () => {
    listen();
    for (let second = 0; second < 10 * 60; second += 1) {
      vi.advanceTimersByTime(1_000);
      for (const source of open()) source.onerror?.();
    }
    const before = FakeSource.all.length;
    stop();
    listen("20.0.money");
    vi.advanceTimersByTime(3_000);
    expect(FakeSource.all.length - before).toBeLessThanOrEqual(1);
    for (const source of open()) source.onerror?.();
    vi.advanceTimersByTime(30_000);
    expect(FakeSource.all.length - before).toBeLessThanOrEqual(1);
  });

  it("is not fooled by a stream that answers once and hangs up", () => {
    listen();
    for (let second = 0; second < 60 * 60; second += 1) {
      vi.advanceTimersByTime(1_000);
      for (const source of open()) {
        source.onmessage?.({ data: "0" });
        source.onerror?.();
      }
    }
    expect(FakeSource.all.length).toBeLessThan(35);
  });

  it("comes back within seconds of a stream that had run its time", () => {
    listen();
    vi.advanceTimersByTime(2_000);
    for (let beat = 0; beat < 30; beat += 1) {
      last().onmessage?.({ data: "0" });
      vi.advanceTimersByTime(25_000);
    }
    last().onerror?.();
    expect(open()).toHaveLength(0);
    vi.advanceTimersByTime(6_000);
    expect(open()).toHaveLength(1);
  });

  it("gives up on a stream that has gone quiet", () => {
    // A proxy that holds everything back, or a network that went away
    // without saying so: open, and nothing on it.
    listen();
    vi.advanceTimersByTime(2_000);
    const silent = last();
    vi.advanceTimersByTime(30_000);
    expect(silent.closed).toBe(true);

    vi.advanceTimersByTime(MINUTE);
    const second = open()[0] ?? last();
    second.onmessage?.({ data: "0" });
    vi.advanceTimersByTime(2 * MINUTE);
    expect(second.closed).toBe(true);
  });

  it("waits longer each time for one that says a word and goes silent", () => {
    // Held back after the first words by something in between: open for more
    // than a minute each time, and of no use for any of it.
    listen();
    const opened: number[] = [];
    let seen = 0;
    for (let second = 0; second < 60 * 60; second += 1) {
      vi.advanceTimersByTime(1_000);
      if (FakeSource.all.length === seen) continue;
      seen = FakeSource.all.length;
      opened.push(second);
      last().onmessage?.({ data: "0" });
    }
    const between = opened.slice(1).map((at, index) => at - opened[index]!);
    expect(between.at(-1)).toBeGreaterThan(4 * 60);
    expect(opened.length).toBeLessThan(20);
    // From the fourth on, each doubling outweighs the spread.
    for (const [index, gap] of between.slice(4, 8).entries()) {
      expect(gap).toBeGreaterThan(between[index + 3]!);
    }
  });

  it("gives a page rendered anew its own chance, soon and not at once", () => {
    // What was refused may have been the old page's mark and nothing else:
    // somebody else is signed in now, and the new page is theirs.
    listen();
    for (let second = 0; second < 60 * 60; second += 1) {
      vi.advanceTimersByTime(1_000);
      for (const source of open()) source.onerror?.();
    }
    // Just refused once more, so minutes away from the next try.
    const tries = FakeSource.all.length;
    while (FakeSource.all.length === tries) vi.advanceTimersByTime(1_000);
    last().onerror?.();
    stop();
    const before = FakeSource.all.length;
    listen("20.0.all");
    vi.advanceTimersByTime(5_000);
    expect(FakeSource.all.length - before).toBeLessThanOrEqual(1);
    vi.advanceTimersByTime(30_000);
    expect(FakeSource.all.length - before).toBe(1);
    // And one chance is all it is.
    last().onerror?.();
    vi.advanceTimersByTime(3 * MINUTE);
    expect(FakeSource.all.length - before).toBe(1);
  });

  it("passes on nothing that is not a count", () => {
    listen();
    vi.advanceTimersByTime(2_000);
    for (const data of ["", "-1", "1.5", "<html>", "1e9"]) {
      last().onmessage?.({ data });
    }
    expect(onCount).not.toHaveBeenCalled();
  });

  it("passes on who is adding what, and nothing that is not that", () => {
    const onEntries = vi.fn();
    stop = listenToGroup({ groupId: "g1", mark: null, onEntries });
    vi.advanceTimersByTime(2_000);
    expect(last().url).toBe("/api/groups/g1/live");
    const say = (data: string) => last().named.get("entries")!({ data });
    const entry = {
      id: "e1",
      state: "adding",
      who: { id: "p1", name: "Grace" },
      ttl: 60,
    };
    say(JSON.stringify([entry]));
    expect(onEntries).toHaveBeenLastCalledWith([entry]);
    say("[]");
    expect(onEntries).toHaveBeenLastCalledWith([]);
    onEntries.mockClear();
    for (const data of ["", "{", "4", "null", "<html>"]) say(data);
    expect(onEntries).not.toHaveBeenCalled();
    say(JSON.stringify([null, 3, { id: "e2" }, entry]));
    expect(onEntries).toHaveBeenLastCalledWith([entry]);
  });

  it("takes a beat for a sign of life", () => {
    stop = listenToGroup({ groupId: "g1", mark: null });
    vi.advanceTimersByTime(2_000);
    for (let minute = 0; minute < 5; minute += 1) {
      last().named.get("beat")!({ data: "-" });
      vi.advanceTimersByTime(50_000);
    }
    expect(FakeSource.all).toHaveLength(1);
  });

  it("does nothing in a browser without the means", () => {
    vi.stubGlobal("EventSource", undefined);
    listen();
    vi.advanceTimersByTime(MINUTE);
    expect(onCount).not.toHaveBeenCalled();
  });
});
