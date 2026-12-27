// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { shareEntry, type Speech } from "./share-entry";

/** When an open form speaks, and what its last word is. */

const fetched = vi.fn<typeof fetch>();
let answer = 204;
const said = () =>
  fetched.mock.calls.map(
    ([, init]) => JSON.parse(String(init!.body)) as Record<string, unknown>,
  );
const states = () => said().map((word) => word.state);

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

const nothingYet: Speech = { state: "adding", details: null };
const dinner = (amount: string): Speech => ({
  state: "adding",
  details: {
    type: "expense",
    description: "Dinner",
    amount,
    currency: "EUR",
    category: "",
    payerIds: [],
    toId: null,
    splitMethod: "equal",
    includedIds: [],
  },
});

let share: ReturnType<typeof shareEntry>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetched);
  fetched.mockReset();
  answer = 204;
  fetched.mockImplementation(
    async () => new Response(null, { status: answer }),
  );
  setVisibility("visible");
  share = shareEntry("g1");
});

afterEach(() => {
  share.end();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("an open form", () => {
  it("says nothing when it is closed as soon as it is opened", () => {
    share.tell(nothingYet);
    vi.advanceTimersByTime(500);
    share.end();
    expect(fetched).not.toHaveBeenCalled();
  });

  it("speaks once the typing pauses, and not for each key", () => {
    share.tell(nothingYet);
    vi.advanceTimersByTime(1_300);
    for (const amount of ["6", "64", "640", "6400"]) {
      share.tell(dinner(amount));
      vi.advanceTimersByTime(300);
    }
    vi.advanceTimersByTime(1_300);
    expect(said().map((word) => word.details)).toEqual([
      null,
      expect.objectContaining({ amount: "6400" }),
    ]);
    const [first, second] = said();
    expect(second!.id).toBe(first!.id);
    expect(Number(second!.seq)).toBeGreaterThan(Number(first!.seq));
    expect(fetched.mock.calls[0]).toMatchObject([
      "/api/groups/g1/live/entries",
      { method: "PUT", keepalive: true },
    ]);
  });

  it("repeats itself, which is what keeps it believed", () => {
    share.tell(dinner("6400"));
    vi.advanceTimersByTime(62_000);
    expect(states()).toEqual(["adding", "adding", "adding", "adding"]);
  });

  it("takes itself back after two minutes without a key, and returns", () => {
    share.tell(dinner("6400"));
    vi.advanceTimersByTime(5 * 60_000);
    expect(states().at(-1)).toBe("ended");
    const before = fetched.mock.calls.length;
    vi.advanceTimersByTime(5 * 60_000);
    expect(fetched).toHaveBeenCalledTimes(before);
    share.tell(dinner("6500"));
    vi.advanceTimersByTime(1_300);
    expect(states().at(-1)).toBe("adding");
  });

  it("falls silent out of sight, and speaks again on return", () => {
    share.tell(dinner("6400"));
    vi.advanceTimersByTime(1_300);
    setVisibility("hidden");
    vi.advanceTimersByTime(90_000);
    expect(fetched).toHaveBeenCalledTimes(1);
    setVisibility("visible");
    expect(fetched).toHaveBeenCalledTimes(2);
  });

  it("takes itself back when the page goes away", () => {
    share.tell(dinner("6400"));
    vi.advanceTimersByTime(1_300);
    window.dispatchEvent(new Event("pagehide"));
    expect(states()).toEqual(["adding", "ended"]);
  });

  it("ends with its last word, whatever is typed or ticks afterwards", () => {
    share.tell(dinner("6400"));
    vi.advanceTimersByTime(1_300);
    share.end({ entity: "expense", entityId: "x1" });
    share.tell(dinner("1"));
    share.end();
    vi.advanceTimersByTime(60_000);
    expect(said().slice(1)).toEqual([
      expect.objectContaining({
        state: "saved",
        entity: "expense",
        entityId: "x1",
      }),
    ]);
  });

  it("tells of a save that came before the first pause", async () => {
    share.tell(dinner("6400"));
    share.end({ entity: "expense", entityId: "x1" });
    await vi.advanceTimersByTimeAsync(0);
    expect(states()).toEqual(["adding", "saved"]);
  });

  it("stops asking a server that will not have it", async () => {
    answer = 404;
    share.tell(dinner("6400"));
    await vi.advanceTimersByTimeAsync(1_300);
    share.tell(dinner("6500"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  it("does not mind a network that is not there", async () => {
    fetched.mockRejectedValue(new TypeError("Failed to fetch"));
    share.tell(dinner("6400"));
    await vi.advanceTimersByTimeAsync(25_000);
    expect(fetched).toHaveBeenCalledTimes(2);
  });
});
