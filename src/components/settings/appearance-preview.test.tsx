import { describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { AppearancePreview } from "./appearance-preview";

describe("AppearancePreview", () => {
  it("says settled as a phrase, never as a signed zero", () => {
    const { container } = renderWithIntl(
      <AppearancePreview currency="EUR" name="Seb" />,
    );

    expect(screen.getByText("Settled up")).toBeVisible();
    expect(screen.queryByText(/0\.00/)).not.toBeInTheDocument();
    // One arrow each for the two balances, and none for the settled phrase.
    expect(
      container.querySelectorAll("svg.lucide-arrow-up-right"),
    ).toHaveLength(1);
    expect(
      container.querySelectorAll("svg.lucide-arrow-down-left"),
    ).toHaveLength(1);
    expect(container.querySelector("svg.lucide-minus")).toBeNull();
  });

  /**
   * The face is the reader's initial. It was drawn from the translated word
   * "You", so every language showed its first letter: "Y", "T", "D".
   */
  it("draws the reader's initial from their name, not from the word You", () => {
    const { container } = renderWithIntl(
      <AppearancePreview currency="EUR" name="  seb" />,
    );

    const face = container.querySelector(
      "span[aria-hidden='true'].rounded-full",
    );
    expect(face).toHaveTextContent(/^S$/);
    expect(screen.getByText("You")).toBeVisible();
  });
});
