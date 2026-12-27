import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import en from "../../../messages/en.json";

const registerPasskey = vi.fn<() => Promise<void>>();
const toastError = vi.fn();
const toastSuccess = vi.fn();

vi.mock("sonner", () => ({
  toast: {
    error: (...args: unknown[]) => toastError(...args),
    success: toastSuccess,
  },
}));
vi.mock("@/components/auth/use-passkey-support", () => ({
  usePasskeySupport: () => true,
}));
vi.mock("@/modules/auth/passkey-client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  registerPasskey: () => registerPasskey(),
}));

const { ChecklistScreen } = await import("./checklist-screen");

const checklist = en.onboarding.checklist;

const named = (name: string, message: string): Error => {
  const error = new Error(message);
  error.name = name;
  return error;
};

/** The passkey row is offered to a code sign-in on a browser that can. */
const renderChecklist = () =>
  renderWithIntl(
    <ChecklistScreen
      group={null}
      credential="code"
      email="ada@example.test"
      name="Ada"
      onLeave={() => {}}
    />,
  );

const passkeyRow = () =>
  screen.getByRole("button", { name: new RegExp(checklist.passkeyLabel) });

beforeEach(() => {
  vi.clearAllMocks();
  registerPasskey.mockResolvedValue(undefined);
});

describe("adding a passkey from the checklist", () => {
  it("shows the server's sentence as it was written", async () => {
    const user = userEvent.setup();
    registerPasskey.mockRejectedValue(
      new Error("A passkey is already registered on this account."),
    );
    renderChecklist();

    await user.click(passkeyRow());

    expect(toastError).toHaveBeenCalledWith(
      "A passkey is already registered on this account.",
    );
  });

  it("shows the generic text for a failure the browser raised", async () => {
    const user = userEvent.setup();
    registerPasskey.mockRejectedValue(named("TypeError", "Failed to fetch"));
    renderChecklist();

    await user.click(passkeyRow());

    expect(toastError).toHaveBeenCalledWith(checklist.passkeyFailed);
  });

  it("says nothing when the reader dismisses the browser's sheet", async () => {
    const user = userEvent.setup();
    registerPasskey.mockRejectedValue(
      named("NotAllowedError", "The operation was not allowed."),
    );
    renderChecklist();

    await user.click(passkeyRow());

    expect(toastError).not.toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();
  });
});
