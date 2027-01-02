import { expect, test, type Page } from "@playwright/test";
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
  await expect(sheet.getByText(/1 change on this device/)).toBeVisible();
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

/** The groups this device could add to with no network. */
function groupsKept(page: Page): Promise<string[]> {
  return page.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const opening = indexedDB.open("balancia-offline");
        opening.onerror = () => reject(opening.error);
        opening.onsuccess = () => {
          const db = opening.result;
          const all = db
            .transaction("group-snapshots")
            .objectStore("group-snapshots")
            .getAll();
          all.onsuccess = () => {
            db.close();
            resolve(all.result.map((one) => one.groupName));
          };
        };
      }),
  );
}

/**
 * A session that expires, or is ended from another device, deletes nothing
 * here. The next account to sign in must not find the last one's screens.
 */
test("the next account finds nothing of one whose session ended by itself", async ({
  page,
  context,
}) => {
  // The page may hold a second copy that only a phone draws.
  const hers = page.getByText("Ada's secret trip");
  const seen = hers.filter({ visible: true }).first();
  await registerAndSignIn(page, { name: "Ada" });
  const groupId = await createGroup(page, { name: "Ada's secret trip" });
  // Read with the service worker in charge, so that it keeps the pages, and
  // with the form opened, so that the device can add to the group offline.
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => null));
  await page.goto(`/groups/${groupId}/expenses/new`);
  await expect(page.getByLabel("Description")).toBeVisible();
  await expect.poll(() => groupsKept(page)).toEqual(["Ada's secret trip"]);
  await page.goto(`/groups/${groupId}`);
  await expect(seen).toBeVisible();
  await context.setOffline(true);
  await page.goto(`/groups/${groupId}`);
  await expect(seen).toBeVisible();
  await context.setOffline(false);

  await context.clearCookies();
  await registerAndSignIn(page, { name: "Grace" });

  await expect.poll(() => groupsKept(page)).toEqual([]);
  await context.setOffline(true);
  await page.goto(`/groups/${groupId}`);
  await expect(
    page.getByRole("heading", { name: "You are offline" }),
  ).toBeVisible();
  await expect(hers).toHaveCount(0);
  await context.setOffline(false);
});
