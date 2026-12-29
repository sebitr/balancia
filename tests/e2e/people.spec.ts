import { expect, test, type Page } from "@playwright/test";
import {
  addParticipant,
  createGroup,
  expectToast,
  registerAndSignIn,
} from "./helpers";

/**
 * One person across two groups: found on Home, opened, repaid in one of the
 * two, and back where the reader was.
 *
 * What only a browser can say is the way round: the switch lives in the
 * address, the drawer opened from a person's page is a route outside the
 * group, and leaving it has to lead back to the person.
 */

/** The reader pays for everything, so whoever shares it owes them half. */
async function pay(page: Page, groupId: string, amount: string) {
  await page.goto(`/groups/${groupId}/expenses/new`);
  await page.getByLabel("Description").fill("Groceries");
  await page.getByLabel("Amount").fill(amount);
  await page.getByRole("button", { name: "Add expense" }).click();
  await expectToast(page, "Expense added");
}

test("adds up one person across two groups and comes back after a repayment", async ({
  page,
}) => {
  await registerAndSignIn(page, { name: "Ada" });
  const flat = await createGroup(page, { name: "Flat", baseCurrency: "CHF" });
  await addParticipant(page, flat, "Grace");
  const ski = await createGroup(page, { name: "Ski", baseCurrency: "CHF" });

  // Picked, not typed again: that is what makes the two one person.
  await page.goto(`/groups/${ski}/members`);
  await page.getByRole("button", { name: "Add someone" }).click();
  await page.getByRole("button", { name: /Grace.*in Flat/ }).click();
  await expect(page.getByText("Grace", { exact: true }).first()).toBeVisible();

  await pay(page, flat, "85.00");
  await pay(page, ski, "72.00");

  // Home opens on the groups, and the other side is one press away.
  await page.goto("/dashboard");
  await page.getByRole("tab", { name: "People" }).click();
  await expect(page).toHaveURL(/\/dashboard\?view=people$/);
  const row = page
    .getByRole("tabpanel", { name: "People" })
    .getByRole("link", { name: /Grace/ });
  await expect(row).toContainText("≈ CHF 79");
  await row.click();

  await expect(page).toHaveURL(/\/people\/[0-9a-f-]{36}$/);
  const person = page.url();
  await expect(page.getByText("CHF 78.50")).toBeVisible();
  await expect(page.getByText("Grace owes you")).toBeVisible();

  await page.getByRole("link", { name: "I was paid back, Flat" }).click();
  await expect(page).toHaveURL(new RegExp(`/groups/${flat}/expenses/new#`));
  await page.getByRole("button", { name: "Record repayment" }).click();

  await expect(page).toHaveURL(person);
  await expect(page.getByText("CHF 78.50")).toBeHidden();
  await expect(page.getByText("Nothing to settle between you")).toBeVisible();
  await expect(page.getByText("CHF 36.00").first()).toBeVisible();

  // Back leads to the people, not into the form that was just left.
  await page.getByRole("link", { name: "Back to your groups" }).click();
  await expect(page.getByRole("tab", { name: "People" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

test("says nothing about somebody the reader shares no group with", async ({
  page,
  browser,
}) => {
  await registerAndSignIn(page, { name: "Ada" });
  const flat = await createGroup(page, { name: "Flat" });
  await addParticipant(page, flat, "Grace");
  await page.goto("/dashboard?view=people");
  await page.getByRole("link", { name: /Grace/ }).click();
  await expect(page.getByRole("heading", { name: "Grace" })).toBeVisible();
  const person = page.url();

  const context = await browser.newContext();
  const stranger = await context.newPage();
  await registerAndSignIn(stranger, { name: "Mallory" });
  await stranger.goto(person);
  await expect(stranger.getByText("Grace")).toHaveCount(0);
  await expect(
    stranger.getByRole("heading", { name: /not found|does not exist/i }),
  ).toBeVisible();
  await context.close();
});
