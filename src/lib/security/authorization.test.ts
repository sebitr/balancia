// @vitest-environment node
import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { Actor } from "./authorization";
import {
  AuthenticationRequiredError,
  AuthorizationError,
  authorizeGroup,
} from "./authorization";

vi.mock("@/lib/db/client", () => ({ getDb: () => ({}) }));

/**
 * A stand-in for the database that finds nothing and remembers every query.
 * `select` is what a lookup by group id goes through, so a call to it is the
 * thing these tests are about.
 */
function emptyDb() {
  const chain: Record<string, unknown> = {};
  for (const method of ["from", "innerJoin", "where"]) {
    chain[method] = () => chain;
  }
  chain.limit = () => Promise.resolve([]);
  const select = vi.fn(() => chain);
  return { db: { select } as never, select };
}

const user: Actor = {
  kind: "user",
  userId: randomUUID(),
  email: "ada@example.test",
  name: "Ada",
};

const guest: Actor = {
  kind: "guest",
  groupId: randomUUID(),
  participantId: randomUUID(),
  displayName: "Grace",
  sessionId: randomUUID(),
};

const malformed = "not-a-uuid";

async function refusalOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected authorizeGroup to refuse");
}

describe("authorizeGroup with a malformed group id", () => {
  it("refuses a signed-in user without querying the database", async () => {
    const { db, select } = emptyDb();

    const error = await refusalOf(authorizeGroup(user, malformed, { db }));

    expect(error).toBeInstanceOf(AuthorizationError);
    expect(select).not.toHaveBeenCalled();
  });

  it("refuses a guest without querying the database", async () => {
    const { db, select } = emptyDb();

    const error = await refusalOf(
      authorizeGroup({ ...guest, groupId: malformed }, malformed, { db }),
    );

    expect(error).toBeInstanceOf(AuthorizationError);
    expect(select).not.toHaveBeenCalled();
  });

  it("refuses a group-pinned key without querying the database", async () => {
    const { db, select } = emptyDb();
    const pinned: Actor = { ...user, tokenGroupId: malformed };

    const error = await refusalOf(authorizeGroup(pinned, malformed, { db }));

    expect(error).toBeInstanceOf(AuthorizationError);
    expect(select).not.toHaveBeenCalled();
  });

  it("gives the same refusal as a well-formed id the person cannot see", async () => {
    const malformedDb = emptyDb();
    const unknownDb = emptyDb();
    const unseen = randomUUID();

    const fromMalformed = await refusalOf(
      authorizeGroup(user, malformed, { db: malformedDb.db }),
    );
    const fromUnseen = await refusalOf(
      authorizeGroup(user, unseen, { db: unknownDb.db }),
    );

    expect(unknownDb.select).toHaveBeenCalled();
    expect(fromMalformed).toBeInstanceOf(AuthorizationError);
    expect(fromUnseen).toBeInstanceOf(AuthorizationError);
    expect(fromMalformed).toMatchObject({
      name: "AuthorizationError",
      message: (fromUnseen as Error).message,
      code: (fromUnseen as AuthorizationError).code,
    });
  });

  it("still asks for sign-in first when nobody is signed in", async () => {
    const { db, select } = emptyDb();

    const error = await refusalOf(authorizeGroup(null, malformed, { db }));

    expect(error).toBeInstanceOf(AuthenticationRequiredError);
    expect(select).not.toHaveBeenCalled();
  });
});
