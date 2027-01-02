import { describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { SsoSignInButton } from "./sso-sign-in-button";

describe("the single sign-on button", () => {
  it("names the provider and goes to the start route", () => {
    renderWithIntl(<SsoSignInButton providerName="Authentik" />);
    expect(
      screen.getByRole("link", { name: "Sign in with Authentik" }),
    ).toHaveAttribute("href", "/api/auth/oidc/start");
  });

  it("carries where to go afterwards", () => {
    renderWithIntl(
      <SsoSignInButton providerName="SSO" next="/sign-in/app?state=x" />,
    );
    expect(screen.getByRole("link")).toHaveAttribute(
      "href",
      "/api/auth/oidc/start?next=%2Fsign-in%2Fapp%3Fstate%3Dx",
    );
  });

  it("says sign up where an account is being made", () => {
    renderWithIntl(
      <SsoSignInButton providerName="Authentik" intent="signUp" />,
    );
    expect(
      screen.getByRole("link", { name: "Sign up with Authentik" }),
    ).toBeInTheDocument();
  });
});
