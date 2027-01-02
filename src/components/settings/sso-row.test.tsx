import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { FallbacksCard } from "./fallbacks-card";

/** The single sign-on row of the security page. */

const { unlinkOidcAction, refresh } = vi.hoisted(() => ({
  unlinkOidcAction: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("@/modules/auth/actions", () => ({
  changePasswordAction: vi.fn(),
  setFirstPasswordAction: vi.fn(),
  unlinkAppleAction: vi.fn(),
  unlinkOidcAction,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const card = (props: { ssoName?: string | null; ssoLinked?: boolean }) => (
  <FallbacksCard
    hasPassword
    appleEnabled={false}
    appleLinked={false}
    {...props}
  />
);

beforeEach(() => {
  unlinkOidcAction.mockReset().mockResolvedValue({ ok: true });
  refresh.mockReset();
});

describe("single sign-on on the security page", () => {
  it("is not there on an instance without it", () => {
    renderWithIntl(card({ ssoName: null }));
    expect(screen.queryByText(/Sign in with/)).toBeNull();
  });

  it("is linked by a plain navigation to the start route", () => {
    renderWithIntl(card({ ssoName: "Authentik", ssoLinked: false }));

    expect(screen.getByText("Sign in with Authentik")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Link" })).toHaveAttribute(
      "href",
      "/api/auth/oidc/start",
    );
  });

  it("asks before unlinking", async () => {
    const user = userEvent.setup();
    renderWithIntl(card({ ssoName: "Authentik", ssoLinked: true }));

    await user.click(screen.getByRole("button", { name: "Unlink" }));
    expect(unlinkOidcAction).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Unlink" }));

    expect(unlinkOidcAction).toHaveBeenCalledOnce();
    expect(refresh).toHaveBeenCalled();
  });
});
