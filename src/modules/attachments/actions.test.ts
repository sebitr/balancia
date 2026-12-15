import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Taking a receipt off an entry, as the action that the screen calls.
 *
 * The service is the other half and has its own integration tests against a
 * database; what is held here is the funnel around it — which group access is
 * asked for, what is revalidated, and that a malformed id is a refusal rather
 * than a query that makes PostgreSQL throw.
 */

const mocks = vi.hoisted(() => ({
  requireGroupAccess: vi.fn(),
  removeExpenseReceipt: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("next-intl/server", () => ({
  getTranslations: async () =>
    Object.assign((key: string) => key, { has: () => false }),
}));
vi.mock("@/lib/actions", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  requireGroupAccess: mocks.requireGroupAccess,
}));
vi.mock("./service", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  removeExpenseReceipt: mocks.removeExpenseReceipt,
}));

const { removeReceiptAction } = await import("./actions");
const { AuthorizationError } = await import("@/lib/security/authorization");

const GROUP = "11111111-1111-4111-8111-111111111111";
const EXPENSE = "22222222-2222-4222-8222-222222222222";
const RECEIPT = "33333333-3333-4333-8333-333333333333";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireGroupAccess.mockResolvedValue({ groupId: GROUP });
  mocks.removeExpenseReceipt.mockResolvedValue(undefined);
});

describe("removeReceiptAction", () => {
  it("asks for an active group, removes the receipt under its expense, and revalidates the screen", async () => {
    const result = await removeReceiptAction(GROUP, EXPENSE, RECEIPT);

    expect(result.ok).toBe(true);
    // Archived groups are read-only, as for every other write.
    expect(mocks.requireGroupAccess).toHaveBeenCalledWith(GROUP, {
      requireActive: true,
    });
    expect(mocks.removeExpenseReceipt).toHaveBeenCalledWith(
      { groupId: GROUP },
      EXPENSE,
      RECEIPT,
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      `/groups/${GROUP}/expenses/${EXPENSE}`,
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      `/groups/${GROUP}/activity`,
    );
  });

  it("refuses ids that are not UUIDs without touching the database", async () => {
    const result = await removeReceiptAction(GROUP, "not-a-uuid", RECEIPT);

    expect(result.ok).toBe(false);
    expect(mocks.removeExpenseReceipt).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("reports a refusal from the service, and revalidates nothing", async () => {
    mocks.removeExpenseReceipt.mockRejectedValue(
      new AuthorizationError("You cannot do that.", "noPermission"),
    );

    const result = await removeReceiptAction(GROUP, EXPENSE, RECEIPT);

    expect(result.ok).toBe(false);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("reports a group the person has no access to", async () => {
    mocks.requireGroupAccess.mockRejectedValue(
      new AuthorizationError("Not your group.", "notInGroup"),
    );

    const result = await removeReceiptAction(GROUP, EXPENSE, RECEIPT);

    expect(result.ok).toBe(false);
    expect(mocks.removeExpenseReceipt).not.toHaveBeenCalled();
  });
});
