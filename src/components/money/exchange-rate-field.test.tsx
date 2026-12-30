import { useState } from "react";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { ExchangeRateField } from "./exchange-rate-field";

function Field() {
  const [rate, setRate] = useState("");
  return (
    <ExchangeRateField
      id="rate"
      from="USD"
      to="EUR"
      on="2026-08-12"
      value={rate}
      onChange={setRate}
      hint=""
    />
  );
}

describe("typing a rate", () => {
  beforeEach(() => {
    // No provider, which is how an instance arrives.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ rate: null })),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /**
   * An iPhone set to most European regions offers a comma on its decimal
   * keypad and no point at all, so a field that refuses one cannot be filled.
   */
  it("takes a comma for the decimal separator", async () => {
    const user = userEvent.setup();
    renderWithIntl(<Field />);

    await user.type(screen.getByRole("textbox"), "0,92");

    expect(screen.getByRole("textbox")).toHaveValue("0.92");
  });

  /** Two marks could be thousands. Left for the form to refuse, not guessed. */
  it("does not turn a grouped figure into a different rate", async () => {
    const user = userEvent.setup();
    renderWithIntl(<Field />);

    await user.click(screen.getByRole("textbox"));
    await user.paste("1,234.56");

    expect(screen.getByRole("textbox")).toHaveValue("1.234.56");
  });
});
