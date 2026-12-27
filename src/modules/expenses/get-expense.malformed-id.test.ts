// @vitest-environment node
import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { getExpense } from "./service";

vi.mock("@/lib/db/client", () => ({ getDb: () => ({}) }));

/** A database that finds nothing and records every query it is asked. */
function recordingDb() {
  const select = vi.fn();
  const chain: unknown = new Proxy(
    {},
    {
      get: (_target, prop) =>
        prop === "then"
          ? (resolve: (value: unknown[]) => unknown, reject: () => unknown) =>
              Promise.resolve([]).then(resolve, reject)
          : () => chain,
    },
  );
  select.mockImplementation(() => chain);
  return { db: { select } as never, select };
}

describe("getExpense with a malformed id", () => {
  it("answers null without a query, as an unknown id does", async () => {
    const { db, select } = recordingDb();

    const result = await getExpense(randomUUID(), "not-a-uuid", { db });

    expect(result).toBeNull();
    expect(select).not.toHaveBeenCalled();
  });

  it("still queries for a well-formed id", async () => {
    const { db, select } = recordingDb();

    const result = await getExpense(randomUUID(), randomUUID(), { db });

    expect(result).toBeNull();
    expect(select).toHaveBeenCalled();
  });
});
