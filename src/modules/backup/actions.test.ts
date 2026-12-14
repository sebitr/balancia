import { generateHybridIdentity, identityToRecipient } from "age-encryption";
import { beforeEach, describe, expect, it, vi } from "vitest";
import messages from "../../../messages/en.json";

/**
 * The action in front of `saveBackupKey`, and the length it lets through.
 *
 * It refused anything over 500 characters, which was every recipient anybody
 * had seen until age 1.4 made a post-quantum pair the default for
 * `age-keygen`: its public half is 1,959 characters. An owner who followed the
 * docs and brought their own key was told only that it could not be saved.
 */

const mocks = vi.hoisted(() => ({
  user: null as null | { kind: "user"; userId: string },
  saveBackupKey: vi.fn(),
}));

vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: keyof typeof messages) => {
    const entries = messages[namespace] as Record<string, string>;
    const translate = (key: string) => entries[key] ?? key;
    return Object.assign(translate, { has: (key: string) => key in entries });
  },
}));
vi.mock("@/lib/security/actor", () => ({
  getCurrentUser: async () => mocks.user,
}));
vi.mock("@/app/api/backup/oauth/cookie", () => ({
  setPendingConnection: vi.fn(),
}));
vi.mock("./service", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  saveBackupKey: mocks.saveBackupKey,
}));

const { saveRecoveryKeyAction } = await import("./actions");
const { MAX_RECIPIENT_LENGTH } = await import("./age");

beforeEach(() => {
  mocks.user = { kind: "user", userId: "user-1" };
  mocks.saveBackupKey.mockReset();
  mocks.saveBackupKey.mockResolvedValue({
    fingerprint: "9f3a1c2e",
    createdAt: new Date(),
  });
});

describe("saveRecoveryKeyAction", () => {
  it("passes a post-quantum recipient from age-keygen to the service whole", async () => {
    const recipient = await identityToRecipient(await generateHybridIdentity());
    expect(recipient.length).toBeGreaterThan(500);

    const result = await saveRecoveryKeyAction(recipient);

    expect(result).toMatchObject({ ok: true, data: { ok: true } });
    expect(mocks.saveBackupKey).toHaveBeenCalledExactlyOnceWith(
      "user-1",
      recipient,
    );
  });

  it("still refuses a body longer than any recipient, before the service sees it", async () => {
    const result = await saveRecoveryKeyAction(
      `age1${"q".repeat(MAX_RECIPIENT_LENGTH)}`,
    );

    expect(result).toMatchObject({ ok: false });
    expect(mocks.saveBackupKey).not.toHaveBeenCalled();
  });
});
