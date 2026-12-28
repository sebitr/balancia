import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** One person's session ending without a sign-out, and the next one's start. */

const store = vi.hoisted(() => ({
  snapshots: [] as { groupId: string; userId?: string | null }[],
}));
vi.mock("./idb", () => ({
  SNAPSHOT_STORE: "group-snapshots",
  idbGetAll: async () => [...store.snapshots],
  idbDelete: async (_: string, key: string) => {
    store.snapshots = store.snapshots.filter((s) => s.groupId !== key);
  },
}));

const { handOver } = await import("./handover");

const deleteCache = vi.fn(async () => true);
let kept: Map<string, string>;

beforeEach(() => {
  kept = new Map();
  deleteCache.mockClear();
  store.snapshots = [
    { groupId: "adas", userId: "ada" },
    { groupId: "bens", userId: "ben" },
    { groupId: "a-guests", userId: null },
    { groupId: "from-before-owners" },
  ];
  vi.stubGlobal("caches", { delete: deleteCache });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => kept.set(key, value),
  });
});
afterEach(() => vi.unstubAllGlobals());

const groups = () => store.snapshots.map((s) => s.groupId);

describe("handOver", () => {
  it("clears the pages and the groups the last account left", async () => {
    await handOver("ada");
    deleteCache.mockClear();
    store.snapshots.push({ groupId: "adas-other", userId: "ada" });

    await handOver("ben");

    expect(deleteCache).toHaveBeenCalledExactlyOnceWith("balancia-pages");
    expect(groups()).toEqual([]);
  });

  it("keeps the arriving account's own groups", async () => {
    await handOver("ben");
    expect(groups()).toEqual(["bens"]);
  });

  it("leaves everything alone for the same person", async () => {
    await handOver("ada");
    deleteCache.mockClear();
    await handOver("ada");
    expect(deleteCache).not.toHaveBeenCalled();
    expect(groups()).toEqual(["adas"]);
  });

  it("gives a guest none of an account's", async () => {
    await handOver(null);
    expect(groups()).toEqual(["a-guests", "from-before-owners"]);
    await handOver("ada");
    expect(groups()).toEqual([]);
  });

  it("clears even where nothing can be written down", async () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("refused");
      },
      setItem: () => {
        throw new Error("refused");
      },
    });
    await handOver("ben");
    expect(deleteCache).toHaveBeenCalledOnce();
    expect(groups()).toEqual(["bens"]);
  });
});
