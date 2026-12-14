import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import en from "../../../messages/en.json";

/**
 * The password rules the server enforces, said under the field first.
 *
 * `assertPasswordPolicy` refuses a password everybody guesses and one made of
 * the name or the address. The form used to say only "at least 10 characters",
 * so both refusals arrived as a red banner after the round trip, from a rule
 * nobody had been told about.
 */

const registerAction = vi.fn();
const push = vi.fn();

vi.mock("@/modules/auth/actions", () => ({
  registerAction: (...args: unknown[]) => registerAction(...args),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, refresh: vi.fn() }),
}));
vi.mock("@/components/auth/use-proof-of-work", () => ({
  useProofOfWork: () => ({ solution: async () => null }),
}));

const { RegisterForm } = await import("./register-form");

beforeEach(() => {
  vi.clearAllMocks();
  registerAction.mockResolvedValue({ ok: true, data: {} });
});

async function fillIn(
  user: ReturnType<typeof userEvent.setup>,
  password: string,
) {
  await user.type(screen.getByLabelText("Name"), "Grace Hopper");
  await user.type(screen.getByLabelText("Email"), "grace@example.com");
  await user.type(screen.getByLabelText("Password", { exact: true }), password);
  await user.type(screen.getByLabelText("Confirm password"), password);
  await user.click(screen.getByRole("button", { name: "Create account" }));
}

describe("the password rules", () => {
  it("says the rules before anybody types", () => {
    renderWithIntl(<RegisterForm />);
    expect(screen.getByText(en.register.passwordHint)).toBeInTheDocument();
  });

  it("refuses a password everybody uses, under the field, before submit", async () => {
    const user = userEvent.setup();
    renderWithIntl(<RegisterForm />);

    await fillIn(user, "password1234");

    expect(
      screen.getByText(en.register.validation.passwordCommon),
    ).toBeInTheDocument();
    expect(registerAction).not.toHaveBeenCalled();
  });

  it("refuses a password made of the name or the address", async () => {
    const user = userEvent.setup();
    renderWithIntl(<RegisterForm />);

    await fillIn(user, "hopper-at-sea-99");

    expect(
      screen.getByText(en.register.validation.passwordPersonal),
    ).toBeInTheDocument();
    expect(registerAction).not.toHaveBeenCalled();
  });

  it("sends a password that clears every rule", async () => {
    const user = userEvent.setup();
    renderWithIntl(<RegisterForm />);

    await fillIn(user, "orchid-lantern-42");

    expect(registerAction).toHaveBeenCalledWith(
      expect.objectContaining({
        email: "grace@example.com",
        password: "orchid-lantern-42",
      }),
    );
  });
});

/**
 * A refusal is tied to the field it is about.
 *
 * Both password errors were a bare paragraph under their field: seen, but not
 * part of the field, so a screen reader returning to it heard the rule and not
 * what was wrong with this attempt at it — and the confirm field heard nothing.
 */
describe("the password errors", () => {
  it("describe the password field alongside its rule", async () => {
    const user = userEvent.setup();
    renderWithIntl(<RegisterForm />);

    await fillIn(user, "password1234");

    const field = screen.getByLabelText("Password", { exact: true });
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription(
      `${en.register.passwordHint} ${en.register.validation.passwordCommon}`,
    );
  });

  it("describe the confirm field when the two do not match", async () => {
    const user = userEvent.setup();
    renderWithIntl(<RegisterForm />);

    await user.type(screen.getByLabelText("Name"), "Grace Hopper");
    await user.type(screen.getByLabelText("Email"), "grace@example.com");
    await user.type(
      screen.getByLabelText("Password", { exact: true }),
      "orchid-lantern-42",
    );
    await user.type(
      screen.getByLabelText("Confirm password"),
      "orchid-lantern-43",
    );
    await user.click(screen.getByRole("button", { name: "Create account" }));

    const confirm = screen.getByLabelText("Confirm password");
    expect(confirm).toHaveAttribute("aria-invalid", "true");
    expect(confirm).toHaveAccessibleDescription(
      en.register.validation.mismatch,
    );
    expect(registerAction).not.toHaveBeenCalled();
  });
});

/**
 * Where the caret is after the server says no.
 *
 * The button is disabled while the account is being created, which lets go
 * of focus; a refusal used to leave a keyboard on the page body. The address
 * is the one thing here the server can refuse that typing can fix, so every
 * refusal puts the caret back in it, selected, and describes it with why.
 */
describe("after the server refuses", () => {
  it.each([
    ["a taken address", en.serverErrors.emailTaken],
    ["closed registration", en.serverErrors.registrationClosed],
  ])("puts the caret back in the address for %s", async (_case, error) => {
    registerAction.mockResolvedValue({ ok: false, error });
    const user = userEvent.setup();
    renderWithIntl(<RegisterForm />);

    await fillIn(user, "orchid-lantern-42");

    const email = screen.getByLabelText<HTMLInputElement>("Email");
    await waitFor(() => expect(email).toHaveFocus());
    expect(screen.getByRole("alert")).toHaveTextContent(error);
    expect(email).toHaveAccessibleDescription(error);
    // Kept, every field of it.
    expect(email).toHaveValue("grace@example.com");
    expect(screen.getByLabelText("Password", { exact: true })).toHaveValue(
      "orchid-lantern-42",
    );
  });
});

/**
 * Board B4: on an instance that confirms the address first, the guest seats
 * this browser holds wait for the first sign-in on it, and the form says so.
 */
describe("after registering on a device holding guest seats", () => {
  const waiting = [
    { name: "Flat", seatName: "Ben" },
    { name: "Ski trip", seatName: "Ben M." },
  ];

  it("lists the groups that wait on this device until the address is confirmed", async () => {
    registerAction.mockResolvedValue({
      ok: true,
      data: { verificationRequired: true },
    });
    const user = userEvent.setup();
    renderWithIntl(<RegisterForm waitingGroups={waiting} />);

    await fillIn(user, "orchid-lantern-42");

    expect(
      await screen.findByText("Your 2 groups wait on this device"),
    ).toBeInTheDocument();
    expect(screen.getByText("Flat")).toBeInTheDocument();
    expect(screen.getByText("as Ben M.")).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
  });

  it("goes Home, where the checklist waits, once signed in at once", async () => {
    registerAction.mockResolvedValue({
      ok: true,
      data: { verificationRequired: false },
    });
    const user = userEvent.setup();
    renderWithIntl(<RegisterForm waitingGroups={waiting} />);

    await fillIn(user, "orchid-lantern-42");

    await waitFor(() => expect(push).toHaveBeenCalledWith("/dashboard"));
  });
});
