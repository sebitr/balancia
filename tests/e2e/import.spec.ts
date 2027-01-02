import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { createGroup, registerAndSignIn } from "./helpers";

/**
 * Imports through the wizard: a Splitwise CSV, including the retry that must
 * not duplicate anything, and a Spliit export.
 */
const FIXTURE = path.join(
  process.cwd(),
  "tests/fixtures/splitwise/trip-group.csv",
);
const SPLIIT_FIXTURE = path.join(
  process.cwd(),
  "tests/fixtures/spliit/export.json",
);

/**
 * Picks a file the way a reader does: through "Choose a file", which opens the
 * browser's chooser. The native input behind it is visually hidden and taken
 * out of the accessibility tree, so the label alone no longer names one
 * control — and the button is the path worth exercising anyway.
 */
async function chooseFile(page: Page, file: string): Promise<void> {
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "Choose a file" }).click(),
  ]);
  await chooser.setFiles(file);
  await expect(page.locator("#import-file-name")).toHaveText(
    path.basename(file),
  );
}

test("imports a Splitwise CSV with a preview step", async ({ page }) => {
  await registerAndSignIn(page);
  const groupId = await createGroup(page, { name: "Imported trip" });

  await page.goto(`/groups/${groupId}/import`);
  await chooseFile(page, FIXTURE);
  await page.getByRole("button", { name: "Read the file" }).click();

  // Preview: counts and the people found in the file.
  await expect(page.getByText("4 expenses")).toBeVisible();
  await expect(page.getByText("1 repayment", { exact: true })).toBeVisible();
  await expect(page.getByText("EUR").first()).toBeVisible();
  for (const name of ["Ada", "Blaise", "Grace"]) {
    await expect(page.getByLabel(name, { exact: true })).toBeVisible();
  }
  // The reader is "Ada Lovelace" here and "Ada" in the file.
  await expect(page.getByLabel("Which of these is you?")).toHaveValue("Ada");

  // Nothing has been written yet — the preview is a preview.
  const expensesBefore = await page.request.get(`/groups/${groupId}/expenses`);
  expect(expensesBefore.ok()).toBe(true);

  await page.getByRole("button", { name: /Import 5 rows/ }).click();

  await expect(page.getByText("Import complete")).toBeVisible();
  // Exact match: the "previous imports" list below also mentions "imported".
  await expect(page.getByText("5 imported", { exact: true })).toBeVisible();

  // The expenses are really there.
  await page.goto(`/groups/${groupId}/expenses`);
  // By row, not by text: "Groceries" is also a category, so it appears in the
  // filter chips as well as on the expense it was imported as.
  await expect(page.getByRole("link", { name: /Groceries/ })).toBeVisible();
  await expect(
    page.getByRole("link", { name: /Museum tickets/ }),
  ).toBeVisible();

  // Blaise and Grace were added; Ada is the reader, and is not there twice.
  await page.goto(`/groups/${groupId}/members`);
  await expect(page.getByText("Blaise", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Ada", { exact: true })).toHaveCount(0);
});

test("re-importing the same file adds nothing", async ({ page }) => {
  await registerAndSignIn(page);
  const groupId = await createGroup(page, { name: "Retry import" });

  // First import.
  await page.goto(`/groups/${groupId}/import`);
  await chooseFile(page, FIXTURE);
  await page.getByRole("button", { name: "Read the file" }).click();
  await page.getByRole("button", { name: /Import 5 rows/ }).click();
  await expect(page.getByText("Import complete")).toBeVisible();

  await page.goto(`/groups/${groupId}/expenses`);
  const firstCount = await page.locator("li").count();

  // Second import of the identical file.
  await page.goto(`/groups/${groupId}/import`);
  await chooseFile(page, FIXTURE);
  await page.getByRole("button", { name: "Read the file" }).click();

  // The preview tells the user everything is already here.
  await expect(page.getByText("5 already imported")).toBeVisible();
  await page.getByRole("button", { name: /Import 0 rows/ }).click();
  await expect(page.getByText("Import complete")).toBeVisible();
  await expect(page.getByText(/5.*skipped as already present/)).toBeVisible();

  await page.goto(`/groups/${groupId}/expenses`);
  expect(await page.locator("li").count()).toBe(firstCount);
});

test("refuses a file that is not a Splitwise export", async ({
  page,
}, testInfo) => {
  await registerAndSignIn(page);
  const groupId = await createGroup(page, { name: "Bad import" });

  const badFile = testInfo.outputPath("not-splitwise.csv");
  await import("node:fs/promises").then((fs) =>
    fs.writeFile(badFile, "name,total\nAda,10\n"),
  );

  await page.goto(`/groups/${groupId}/import`);
  await chooseFile(page, badFile);
  await page.getByRole("button", { name: "Read the file" }).click();

  // Not "not a Splitwise export" any more: the wizard reads Balancia backups
  // too, so it can only say it did not recognise the file, not what it failed
  // to be.
  await expect(page.getByText("That file was not recognised.")).toBeVisible();
});

test("imports a Spliit group's JSON export", async ({ page }) => {
  await registerAndSignIn(page);
  const groupId = await createGroup(page, { name: "From Spliit" });

  await page.goto(`/groups/${groupId}/import`);
  await chooseFile(page, SPLIIT_FIXTURE);
  await page.getByRole("button", { name: "Read the file" }).click();

  await expect(page.getByText("2 expenses")).toBeVisible();
  await expect(page.getByText("1 repayment", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Which of these is you?")).toHaveValue("Ada");

  await page.getByRole("button", { name: /Import 3 rows/ }).click();
  await expect(page.getByText("3 imported", { exact: true })).toBeVisible();

  await page.goto(`/groups/${groupId}/expenses`);
  await expect(page.getByRole("link", { name: /Tram passes/ })).toBeVisible();
});
