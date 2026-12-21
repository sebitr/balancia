import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { createTranslator } from "use-intl/core";
import en from "../../../messages/en.json";
import { createDateFormatter } from "@/i18n/format";

/**
 * Frame S4: the banner over a copy. Rendered on the server; here it is
 * awaited and its output mounted, with the real English catalogue.
 */

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: "earlierVersions.banner") =>
    createTranslator({ locale: "en", messages: en, namespace }),
}));

vi.mock("@/i18n/preferences", () => ({
  getDateFormatter: async () =>
    createDateFormatter({
      dateFormat: "auto",
      formatLocale: "en-GB",
      timeZone: "UTC",
    }),
}));

const { CopyBanner } = await import("./copy-banner");

describe("CopyBanner", () => {
  it("keeps the dot with the words before it, so a wrapped line never starts with it", async () => {
    render(
      await CopyBanner({
        origin: { name: "Lisbon trip", asOf: "2026-12-07", asked: 1 },
      }),
    );
    const note = screen.getByRole("note");
    expect(note).toHaveTextContent(
      "Copy of Lisbon trip as on 7 December 2026 · 1 person asked to join",
    );
    expect(note.textContent).toContain("2026 · 1 person");
  });

  it("says nothing about people when nobody was asked", async () => {
    render(
      await CopyBanner({
        origin: { name: "Lisbon trip", asOf: "2026-12-07", asked: 0 },
      }),
    );
    expect(screen.getByRole("note").textContent).not.toContain("·");
  });
});
