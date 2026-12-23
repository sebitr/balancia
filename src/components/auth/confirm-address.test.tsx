import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";

const readMailedLinkCookie = vi.hoisted(() => vi.fn());
const readAddressLink = vi.hoisted(() => vi.fn());
const redirect = vi.hoisted(() =>
  vi.fn((to: string) => {
    throw new Error(`redirected to ${to}`);
  }),
);

vi.mock("next-intl/server", () => ({
  getTranslations:
    async (namespace: "confirmAddress") =>
    (key: keyof (typeof en)["confirmAddress"]) =>
      en[namespace][key],
}));
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("@/modules/auth/cookies", () => ({ readMailedLinkCookie }));
vi.mock("@/modules/auth/service", () => ({ readAddressLink }));

const { ConfirmMove, ConfirmNewAccount } = await import("./confirm-address");
const verify = await import("@/app/(mailed-link)/verify-email/confirm/page");
const move = await import("@/app/(mailed-link)/confirm-email/confirm/page");

/**
 * What somebody reads before a mailed link does anything to their address.
 *
 * Both pages are server components around a plain HTML form, so the document
 * is the behaviour: what it says, which token it posts and where.
 */

const TOKEN = "Ky9nQ2p3TnZ4UjhmTDRhSDdiVzJlUzVtVDFjWDBkWmc";

beforeEach(() => {
  vi.clearAllMocks();
  readMailedLinkCookie.mockResolvedValue(TOKEN);
  readAddressLink.mockResolvedValue({
    userId: "0b6d8c52-3f2e-4a8e-9a3c-4f5b2d1e7c90",
    address: "grace@example.test",
    proved: false,
    credential: "which-password-it-is",
  });
});

const openVerify = (search: Record<string, string> = {}) =>
  verify.default({
    params: Promise.resolve({}),
    searchParams: Promise.resolve(search),
  });

// Each page hands everything to one async component, resolved here by hand.
const showVerify = async (search?: Record<string, string>) =>
  render(await ConfirmNewAccount((await openVerify(search)).props));
const showMove = async () =>
  render(await ConfirmMove((await move.default()).props));

function formOf(container: HTMLElement) {
  const form = container.querySelector("form")!;
  return {
    method: form.getAttribute("method"),
    action: form.getAttribute("action"),
    fields: [...new FormData(form).entries()],
  };
}

describe("the page behind a new account's link", () => {
  it("says which address, whose account, and how to leave", async () => {
    await showVerify();

    expect(readAddressLink).toHaveBeenCalledWith(TOKEN, "email_verification");
    expect(screen.getByText("grace@example.test")).toBeInTheDocument();
    expect(
      screen.getByText(/somebody set up a balancia account with your email/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/did not ask for this, close this page/i),
    ).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("asks for the password, and offers a reset to whoever does not know it", async () => {
    const { container } = await showVerify();

    expect(screen.getByLabelText("Password")).toBeRequired();
    expect(formOf(container)).toEqual({
      method: "post",
      action: "/verify-email",
      fields: [
        ["token", TOKEN],
        ["password", ""],
      ],
    });
    expect(screen.getByRole("link", { name: /forgot/i })).toHaveAttribute(
      "href",
      "/forgot-password",
    );
  });

  it("says why it is back, beside the field it is about", async () => {
    const { unmount } = await showVerify({ problem: "password" });
    expect(screen.getByRole("alert")).toHaveTextContent(
      /nothing was confirmed/i,
    );
    expect(screen.getByLabelText("Password")).toHaveAccessibleDescription(
      /nothing was confirmed/i,
    );
    unmount();

    await showVerify({ problem: "tooMany" });
    expect(screen.getByRole("alert")).toHaveTextContent(/too many attempts/i);
  });

  it("prints no problem but its own two", async () => {
    await showVerify({ problem: "call this number" });
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("the page behind a change of address's link", () => {
  it("says what one button does, and posts the token it was drawn for", async () => {
    const { container } = await showMove();

    expect(readAddressLink).toHaveBeenCalledWith(TOKEN, "email_change");
    expect(screen.getByText("grace@example.test")).toBeInTheDocument();
    expect(
      screen.getByText(/this address will belong to that account/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/did not ask for this, close this page/i),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(formOf(container)).toEqual({
      method: "post",
      action: "/confirm-email",
      fields: [["token", TOKEN]],
    });
  });
});

describe("both pages", () => {
  it("leave a link that is no good to the route that has the words for it", async () => {
    readMailedLinkCookie.mockResolvedValue(undefined);
    readAddressLink.mockResolvedValue(null);

    await expect(openVerify()).rejects.toThrow("redirected to /verify-email");
    await expect(move.default()).rejects.toThrow(
      "redirected to /confirm-email",
    );
  });

  it("are kept out of indexes, and send other sites no referrer", async () => {
    for (const page of [verify, move]) {
      expect(await page.generateMetadata()).toMatchObject({
        robots: { index: false, follow: false },
        referrer: "same-origin",
      });
    }
  });
});
