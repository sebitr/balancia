import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { createTranslator } from "use-intl/core";
import en from "../../../../../messages/en.json";
import { renderWithIntl } from "../../../../../tests/helpers/intl";
import ImportPage from "./page";

/** The import screen names the group its rows are about to land in. */

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: "importPage") =>
    createTranslator({ locale: "en", messages: en, namespace }),
}));
vi.mock("@/i18n/preferences", () => ({
  getDateFormatter: async () => ({ at: () => "" }),
}));
vi.mock("@/lib/actions", () => ({
  requireGroupAccess: async () => ({
    groupId: "g1",
    permissions: { importData: true },
    group: { name: "Lisbon trip", timezone: "UTC" },
  }),
}));
vi.mock("@/modules/imports/service", () => ({
  listImportRuns: async () => [],
}));
vi.mock("@/components/imports/import-wizard", () => ({
  ImportWizard: () => null,
}));

describe("the import page", () => {
  it("says which group the file goes into", async () => {
    renderWithIntl(
      (await ImportPage({
        params: Promise.resolve({ groupId: "g1" }),
        searchParams: Promise.resolve({}),
      })) as ReactElement,
    );
    expect(
      screen.getByRole("heading", { name: "Import into Lisbon trip" }),
    ).toBeInTheDocument();
  });
});
