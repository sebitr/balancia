import { expect, test } from "@playwright/test";
import { openAccountPanel, registerAndSignIn } from "./helpers";

/**
 * The account's panel: the theme, the colour and the language changed on the
 * screen they change, and still changed when it is opened again.
 */
for (const [width, viewport] of [
  ["a computer", { width: 1280, height: 800 }],
  ["a phone", { width: 390, height: 844 }],
] as const) {
  test(`the panel stays open while things are tried in it, on ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ colorScheme: "light" });
    await registerAndSignIn(page);
    const html = page.locator("html");

    const panel = await openAccountPanel(page);
    await panel.getByRole("radio", { name: "Dark" }).click();
    await expect(html).toHaveClass(/\bdark\b/);
    await expect(html).not.toHaveAttribute("data-theme-spread");
    await expect(panel).toBeVisible();

    const primary = () =>
      html.evaluate((root) => root.style.getPropertyValue("--primary"));
    const before = await primary();
    await panel.getByRole("radio", { name: "Ocean" }).click();
    await expect.poll(primary).not.toBe(before);
    await expect(panel).toBeVisible();

    await panel.getByRole("radio", { name: "Français" }).click();
    const compte = page.getByRole("dialog", { name: "Ton compte" });
    await expect(
      compte.getByRole("link", { name: "Paramètres" }),
    ).toBeVisible();
    await expect(html).toHaveAttribute("lang", "fr");

    const chosen = await primary();
    await page.reload();
    await expect(html).toHaveClass(/\bdark\b/);
    await expect(html).toHaveAttribute("lang", "fr");
    expect(await primary()).toBe(chosen);
  });
}

test("signing out from the panel asks first", async ({ page }) => {
  await registerAndSignIn(page);
  const panel = await openAccountPanel(page);
  await panel.getByRole("button", { name: "Sign out" }).click();
  await expect(panel).toBeHidden();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Sign out" })
    .click();
  await expect(page).toHaveURL("/");
});
