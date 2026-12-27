import { describe, expect, it, vi, beforeEach } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import en from "../../../messages/en.json";

const registerPasskey = vi.fn<() => Promise<void>>();
const toastError = vi.fn();

vi.mock("sonner", () => ({
  toast: {
    error: (...args: unknown[]) => toastError(...args),
    success: vi.fn(),
  },
}));
vi.mock("@/components/auth/use-passkey-support", () => ({
  usePasskeySupport: () => true,
}));
vi.mock("@/modules/auth/passkey-client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchPasskeys: async () => [],
  registerPasskey: () => registerPasskey(),
}));

const { PasskeysCard } = await import("./passkeys-card");

const named = (name: string, message: string): Error => {
  const error = new Error(message);
  error.name = name;
  return error;
};

beforeEach(() => {
  vi.clearAllMocks();
});

const renderCard = () =>
  renderWithIntl(
    <QueryClientProvider client={new QueryClient()}>
      <PasskeysCard
        relyingPartyId="balancia.test"
        secureContext
        hasOtherWayIn
      />
    </QueryClientProvider>,
  );

describe("adding a passkey from settings", () => {
  it("shows the generic text for a failure the browser raised", async () => {
    const user = userEvent.setup();
    registerPasskey.mockRejectedValue(named("TypeError", "Failed to fetch"));
    renderCard();

    await user.click(
      screen.getByRole("button", { name: en.userSettings.addThisDevice }),
    );

    expect(toastError).toHaveBeenCalledWith(en.passkeys.registerFailed);
  });

  it("shows our server's sentence as it was written", async () => {
    const user = userEvent.setup();
    registerPasskey.mockRejectedValue(
      new Error("A passkey is already registered on this account."),
    );
    renderCard();

    await user.click(
      screen.getByRole("button", { name: en.userSettings.addThisDevice }),
    );

    expect(toastError).toHaveBeenCalledWith(
      "A passkey is already registered on this account.",
    );
  });
});
