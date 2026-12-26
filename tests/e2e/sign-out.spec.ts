import { expect, test } from "@playwright/test";
import {
  createGroup,
  openSettings,
  registerAndSignIn,
  signOut,
} from "./helpers";

/**
 * Signing out deletes what the device holds, unsent expenses included. So it
 * must not start on that until the server has ended the session.
 */
test("a sign-out with no connection keeps the session and the unsent expense", async ({
  page,
  context,
}) => {
  await registerAndSignIn(page);
  const groupId = await createGroup(page, { name: "No signal" });

  // Both screens are open before the network goes.
  const form = await context.newPage();
  await form.goto(`/groups/${groupId}/expenses/new`);
  await openSettings(page);
  await context.setOffline(true);

  await form.getByLabel("Description").fill("Mountain hut");
  await form.getByLabel("Amount").fill("24.00");
  await form.getByRole("button", { name: "Add expense" }).click();

  await page
    .getByRole("navigation", { name: "Settings", exact: true })
    .getByRole("button", { name: "Sign out" })
    .click();
  const sheet = page.getByRole("alertdialog");
  await expect(sheet.getByText(/1 entry on this device/)).toBeVisible();
  await sheet.getByRole("button", { name: "Sign out" }).click();
  await expect(sheet.getByText(/you are still signed in/)).toBeVisible();
  await sheet.getByRole("button", { name: "Stay signed in" }).click();

  // Back online: still signed in, and the expense is sent.
  await form.close();
  await context.setOffline(false);
  await page.goto(`/groups/${groupId}/expenses`);
  await expect(
    page
      .getByRole("table", { name: "Transactions" })
      .getByRole("link", { name: "Mountain hut", exact: true }),
  ).toBeVisible({ timeout: 20_000 });

  // And with a server to answer, signing out works.
  await signOut(page);
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/sign-in/);
});
