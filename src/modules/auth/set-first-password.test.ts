import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/lib/db/client";
import { setFirstPassword } from "./service";

const mocks = vi.hoisted(() => ({
  revokeOtherSessionsForUser: vi.fn(async () => 2),
  disconnectAll: vi.fn(async () => 1),
  sendSecurityNotice: vi.fn(async () => undefined),
  hashPassword: vi.fn(async () => "hashed"),
}));

vi.mock("./sessions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./sessions")>()),
  revokeOtherSessionsForUser: mocks.revokeOtherSessionsForUser,
}));

vi.mock("./passwords", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./passwords")>()),
  hashPassword: mocks.hashPassword,
}));

vi.mock("./security-notice", () => ({
  sendSecurityNotice: mocks.sendSecurityNotice,
}));

vi.mock("@/modules/agent-access/grants", () => ({
  disconnectAll: mocks.disconnectAll,
}));

/**
 * Giving a passkey-only account its first password (#469).
 *
 * "Set one" used to be a link to the reset page, which turns a signed-in
 * reader away to the dashboard. The account has no current password to
 * check, so what stands in for it is the session — and what keeps that from
 * being a quiet backdoor is that it ends everything else, as changing a
 * password does.
 */

/**
 * A database that answers the one read and records the one conditional write.
 * `written` is what the `UPDATE … WHERE password_hash IS NULL` reports back:
 * an empty list is the race lost.
 */
function fakeDb(options: { passwordHash: string | null; written?: number }) {
  const row = {
    passwordHash: options.passwordHash,
    email: "ada@example.com",
    name: "Ada",
  };
  const select = {
    from: () => select,
    where: () => select,
    limit: async () => [row],
  };
  const set = vi.fn();
  const update = {
    set: (values: unknown) => {
      set(values);
      return update;
    },
    where: () => update,
    returning: async () =>
      Array.from({ length: options.written ?? 1 }, () => ({ id: "user-1" })),
  };
  const db = {
    select: () => select,
    update: () => update,
  } as unknown as Database;
  return { db, set };
}

describe("setting a first password", () => {
  beforeEach(() => {
    mocks.revokeOtherSessionsForUser.mockClear();
    mocks.disconnectAll.mockClear();
    mocks.sendSecurityNotice.mockClear();
    mocks.hashPassword.mockClear();
  });

  it("stores a hash and ends the other sessions and every assistant", async () => {
    const { db, set } = fakeDb({ passwordHash: null });

    await setFirstPassword("user-1", "a-new-password-1", {
      db,
      currentSessionToken: "mine",
    });

    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({ passwordHash: "hashed" }),
    );
    expect(mocks.revokeOtherSessionsForUser).toHaveBeenCalledWith(
      "user-1",
      "mine",
      { db },
    );
    expect(mocks.disconnectAll).toHaveBeenCalledWith("user-1", { db });
    expect(mocks.sendSecurityNotice).toHaveBeenCalledWith(
      "user-1",
      "passwordSet",
      expect.objectContaining({ db }),
    );
  });

  it("refuses an account that already has a password, and changes nothing", async () => {
    const { db, set } = fakeDb({ passwordHash: "stored" });

    await expect(
      setFirstPassword("user-1", "a-new-password-1", { db }),
    ).rejects.toMatchObject({ code: "passwordAlreadySet" });

    // It would be a way to change a password without knowing it.
    expect(set).not.toHaveBeenCalled();
    expect(mocks.revokeOtherSessionsForUser).not.toHaveBeenCalled();
    expect(mocks.disconnectAll).not.toHaveBeenCalled();
    expect(mocks.sendSecurityNotice).not.toHaveBeenCalled();
  });

  it("refuses when another request set one in between, and ends nothing", async () => {
    const { db } = fakeDb({ passwordHash: null, written: 0 });

    await expect(
      setFirstPassword("user-1", "a-new-password-1", { db }),
    ).rejects.toMatchObject({ code: "passwordAlreadySet" });

    expect(mocks.revokeOtherSessionsForUser).not.toHaveBeenCalled();
    expect(mocks.disconnectAll).not.toHaveBeenCalled();
    expect(mocks.sendSecurityNotice).not.toHaveBeenCalled();
  });

  it("holds a first password to the same policy as every other", async () => {
    const { db, set } = fakeDb({ passwordHash: null });

    await expect(
      setFirstPassword("user-1", "password123", { db }),
    ).rejects.toBeDefined();

    expect(mocks.hashPassword).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });
});
