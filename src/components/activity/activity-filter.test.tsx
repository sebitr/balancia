import { describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { createTranslator } from "use-intl/core";
import en from "../../../messages/en.json";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { ActivityFilter, activityFilterFrom } from "./activity-filter";

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: "activity") =>
    createTranslator({ locale: "en", messages: en, namespace }),
}));

describe("the history's filter", () => {
  it("is two links, and says which one the reader is on", async () => {
    renderWithIntl(await ActivityFilter({ groupId: "g1", filter: "all" }));

    expect(screen.getByRole("navigation", { name: "Show" })).toBeVisible();
    const all = screen.getByRole("link", { name: "All" });
    const assistant = screen.getByRole("link", { name: "AI assistant" });
    expect(all).toHaveAttribute("href", "/groups/g1/activity");
    expect(all).toHaveAttribute("aria-current", "page");
    expect(assistant).toHaveAttribute(
      "href",
      "/groups/g1/activity?via=assistant",
    );
    expect(assistant).not.toHaveAttribute("aria-current");
  });

  it("moves the mark with the filter", async () => {
    renderWithIntl(
      await ActivityFilter({ groupId: "g1", filter: "assistant" }),
    );

    expect(screen.getByRole("link", { name: "AI assistant" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByRole("link", { name: "All" })).not.toHaveAttribute(
      "aria-current",
    );
  });

  it("reads anything it does not know as the whole history", () => {
    expect(activityFilterFrom("assistant")).toBe("assistant");
    expect(activityFilterFrom(undefined)).toBe("all");
    expect(activityFilterFrom("somebody")).toBe("all");
    expect(activityFilterFrom(["assistant", "assistant"])).toBe("all");
  });
});
