import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { FallbacksCard } from "./fallbacks-card";

/**
 * The password row, for an account that has one and for one that does not.
 *
 * "Set one" was a link to `/forgot-password`, which sends a signed-in reader to
 * the dashboard (#469). It is a pill now, and what it opens asks for the new
 * password alone, because there is no current one to ask for.
 */

const { changePasswordAction, setFirstPasswordAction, refresh } = vi.hoisted(
  () => ({
    changePasswordAction: vi.fn(),
    setFirstPasswordAction: vi.fn(),
    refresh: vi.fn(),
  }),
);

vi.mock("@/modules/auth/actions", () => ({
  changePasswordAction,
  setFirstPasswordAction,
  unlinkAppleAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

describe("an account with no password", () => {
  beforeEach(() => {
    changePasswordAction.mockReset();
    setFirstPasswordAction.mockReset();
    refresh.mockReset();
  });

  it("offers Set one as a button, not a link away from the screen", () => {
    renderWithIntl(
      <FallbacksCard
        hasPassword={false}
        appleEnabled={false}
        appleLinked={false}
      />,
    );

    expect(screen.getByRole("button", { name: "Set one" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Set one" })).toBeNull();
  });

  it("asks for the new password alone, and sets it", async () => {
    const user = userEvent.setup();
    setFirstPasswordAction.mockResolvedValue({ ok: true });
    renderWithIntl(
      <FallbacksCard
        hasPassword={false}
        appleEnabled={false}
        appleLinked={false}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Set one" }));

    expect(screen.queryByLabelText("Current password")).toBeNull();
    await user.type(
      screen.getByLabelText("New password"),
      "a-brand-new-password",
    );
    await user.click(screen.getByRole("button", { name: "Set password" }));

    expect(setFirstPasswordAction).toHaveBeenCalledWith({
      newPassword: "a-brand-new-password",
    });
    expect(changePasswordAction).not.toHaveBeenCalled();
    // The row reads from the server, so it has to be asked again.
    expect(refresh).toHaveBeenCalled();
  });

  it("keeps Set password disabled until the password is long enough", async () => {
    const user = userEvent.setup();
    renderWithIntl(
      <FallbacksCard
        hasPassword={false}
        appleEnabled={false}
        appleLinked={false}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Set one" }));
    await user.type(screen.getByLabelText("New password"), "too short");

    expect(screen.getByRole("button", { name: "Set password" })).toBeDisabled();
  });
});

describe("an account that has a password", () => {
  it("still asks for the current one before changing it", async () => {
    const user = userEvent.setup();
    changePasswordAction.mockResolvedValue({ ok: true });
    renderWithIntl(
      <FallbacksCard hasPassword appleEnabled={false} appleLinked={false} />,
    );

    await user.click(screen.getByRole("button", { name: "Change" }));
    await user.type(screen.getByLabelText("Current password"), "the-old-one-1");
    await user.type(screen.getByLabelText("New password"), "a-brand-new-one");
    await user.click(screen.getByRole("button", { name: "Change password" }));

    expect(changePasswordAction).toHaveBeenCalledWith({
      currentPassword: "the-old-one-1",
      newPassword: "a-brand-new-one",
    });
    expect(setFirstPasswordAction).not.toHaveBeenCalled();
  });
});
