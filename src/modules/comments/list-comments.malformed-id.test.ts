// @vitest-environment node
import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { GroupAccess } from "@/lib/security/authorization";
import { listComments } from "./service";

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

const access = { groupId: randomUUID() } as unknown as GroupAccess;

describe("listComments with a malformed expense id", () => {
  it("refuses as an unknown expense does, without a query", async () => {
    const { db, select } = recordingDb();

    const unknown = await listComments(access, randomUUID(), { db }).then(
      () => null,
      (error: unknown) => error,
    );
    const malformed = await listComments(access, "not-a-uuid", { db }).then(
      () => null,
      (error: unknown) => error,
    );

    expect(unknown).toBeInstanceOf(Error);
    expect(malformed).toBeInstanceOf(Error);
    expect(malformed).toMatchObject({
      name: (unknown as Error).name,
      message: (unknown as Error).message,
    });
    // The well-formed call queries once (for the expense); the malformed one
    // must add nothing.
    expect(select).toHaveBeenCalledTimes(1);
  });
});
