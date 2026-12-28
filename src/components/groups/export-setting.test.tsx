import { describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { ExportSetting } from "./export-setting";

/**
 * The export's panel is also where somebody comes looking for the way back, so
 * what it must not do is offer an import to someone who cannot perform one.
 */
async function open(canImport: boolean) {
  const user = userEvent.setup();
  renderWithIntl(<ExportSetting groupId="g1" canImport={canImport} />);
  await user.click(
    screen.getByRole("button", {
      name: canImport ? "Export or import" : "Export",
    }),
  );
}

describe("ExportSetting", () => {
  it("offers all three formats as downloads from this group", async () => {
    await open(false);

    for (const [name, format] of [
      [/^CSV/, "csv"],
      [/^Excel/, "xlsx"],
      [/^JSON/, "json"],
    ] as const) {
      const link = screen.getByRole("link", { name });
      expect(link).toHaveAttribute(
        "href",
        `/api/groups/g1/export?format=${format}`,
      );
      expect(link).toHaveAttribute("download");
    }
    expect(screen.getByText(/Receipts are not in these files/)).toBeVisible();
  });

  it("points someone who can import at the import", async () => {
    await open(true);

    expect(screen.getByRole("link", { name: "Import data" })).toHaveAttribute(
      "href",
      "/groups/g1/import",
    );
  });

  it("says nothing about importing to someone who cannot", async () => {
    await open(false);

    expect(screen.queryByRole("link", { name: "Import data" })).toBeNull();
  });
});
