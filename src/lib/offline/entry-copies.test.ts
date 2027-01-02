import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EntryCopy } from "./entry-copies";

/**
 * The expenses this device can open an edit form for with no network.
 */

const rows = vi.hoisted(() => new Map<string, Record<string, unknown>>());

vi.mock("./idb", () => ({
  ENTRY_COPY_STORE: "entry-copies",
  idbGet: async (_: string, key: string) => rows.get(key) ?? null,
  idbGetAll: async () => [...rows.values()],
  idbPut: async (_: string, row: { expenseId: string }) => {
    rows.set(row.expenseId, row);
  },
  idbDelete: async (_: string, key: string) => {
    rows.delete(key);
  },
}));

const { COPY_LIMIT, listCopies, loadCopy, saveCopy } =
  await import("./entry-copies");

function copy(
  expenseId: string,
  version: string,
  capturedAt: number,
): EntryCopy {
  return {
    expenseId,
    groupId: "g1",
    groupName: "Lisbon",
    userId: "ada",
    selfId: "p1",
    members: [],
    currencyMode: "separate",
    baseCurrency: null,
    timezone: "UTC",
    entry: { version } as EntryCopy["entry"],
    capturedAt,
  };
}

beforeEach(() => rows.clear());

describe("saveCopy", () => {
  it("does not put an older reading of an entry over a newer one", async () => {
    // A detail page served from the page cache, opened offline, is the entry
    // as it was; it must not undo what a later visit recorded.
    await saveCopy(copy("x1", "2026-08-30 10:00:00.000002+00", 2));
    await saveCopy(copy("x1", "2026-08-30 10:00:00.000001+00", 3));

    expect((await loadCopy("x1"))!.entry.version).toBe(
      "2026-08-30 10:00:00.000002+00",
    );
  });

  it("takes a newer one", async () => {
    await saveCopy(copy("x1", "2026-08-30 10:00:00.000001+00", 1));
    await saveCopy(copy("x1", "2026-08-30 11:00:00.000001+00", 2));

    expect((await loadCopy("x1"))!.capturedAt).toBe(2);
  });

  it("keeps only the most recently opened ones", async () => {
    for (let index = 0; index <= COPY_LIMIT; index += 1) {
      await saveCopy(copy(`x${index}`, "v", index));
    }

    const kept = await listCopies();
    expect(kept).toHaveLength(COPY_LIMIT);
    expect(kept[0]!.expenseId).toBe(`x${COPY_LIMIT}`);
    expect(await loadCopy("x0")).toBeNull();
  });
});
