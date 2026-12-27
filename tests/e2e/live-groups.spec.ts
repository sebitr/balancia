import { expect, test, type Browser } from "@playwright/test";
import {
  addParticipant,
  createGroup,
  createInviteLink,
  registerAndSignIn,
} from "./helpers";

/** An account and a guest, each in a browser of their own, in one group. */
async function ownerAndGrace(browser: Browser) {
  const ownerContext = await browser.newContext();
  const ownerPage = await ownerContext.newPage();
  await registerAndSignIn(ownerPage);
  const groupId = await createGroup(ownerPage, { name: "Live group" });
  await addParticipant(ownerPage, groupId, "Grace");
  const inviteUrl = await createInviteLink(ownerPage, groupId, "Grace");

  const guestContext = await browser.newContext();
  const guestPage = await guestContext.newPage();
  await guestPage.goto(inviteUrl);
  await guestPage.getByRole("button", { name: /Continue as a guest/ }).click();
  await guestPage.getByRole("button", { name: "Join as a guest" }).click();
  await expect(guestPage).toHaveURL(new RegExp(`/groups/${groupId}$`));
  return { ownerContext, ownerPage, guestContext, guestPage, groupId };
}

/**
 * Two people in one group: what one adds is offered to the other, who sees it
 * when they ask for it and not before.
 */
test("a change by somebody else is offered on an open page", async ({
  browser,
}) => {
  const { ownerContext, ownerPage, guestContext, guestPage, groupId } =
    await ownerAndGrace(browser);

  // Open, and left alone from here on.
  await ownerPage.goto(`/groups/${groupId}/expenses`);
  await expect(ownerPage.getByText("Nothing recorded yet")).toBeVisible();
  const offer = ownerPage.getByRole("button", { name: /changes?\. Show/ });
  await expect(offer).toHaveCount(0);

  await guestPage.goto(`/groups/${groupId}/expenses/new`);
  await guestPage.getByLabel("Description").fill("Guest lunch");
  await guestPage.getByLabel("Amount").fill("24.00");
  await guestPage.getByRole("button", { name: "Add expense" }).click();
  await expect(guestPage).toHaveURL(new RegExp(`/groups/${groupId}`));

  // Told, and nothing on the page has moved.
  await expect(offer).toHaveText("1 change. Show it", { timeout: 15_000 });
  await expect(ownerPage.getByText("Nothing recorded yet")).toBeVisible();

  await offer.click();
  await expect(
    ownerPage
      .getByRole("table", { name: "Transactions" })
      .getByRole("link", { name: "Guest lunch", exact: true }),
  ).toBeVisible();
  await expect(offer).toHaveCount(0);

  // Whoever made the change is not told of it.
  await guestPage.goto(`/groups/${groupId}/expenses`);
  await expect(
    guestPage
      .getByRole("table", { name: "Transactions" })
      .getByRole("link", { name: "Guest lunch", exact: true }),
  ).toBeVisible();
  await expect(
    guestPage.getByRole("button", { name: /changes?\. Show/ }),
  ).toHaveCount(0);

  await ownerContext.close();
  await guestContext.close();
});

/**
 * And what is not saved yet: who is adding something and what it is, once they
 * have typed it, and which entry somebody has open to change it.
 */
test("an entry somebody is writing is seen while they write it", async ({
  browser,
}) => {
  const { ownerContext, ownerPage, guestContext, guestPage, groupId } =
    await ownerAndGrace(browser);
  await ownerPage.goto(`/groups/${groupId}/expenses`);
  const pill = ownerPage.getByRole("button", { name: /^Grace/ });

  await guestPage.goto(`/groups/${groupId}/expenses/new`);
  await expect(pill).toHaveText(/Grace is adding an expense/, {
    timeout: 15_000,
  });
  await guestPage.getByLabel("Description").fill("Dinner at Ramiro");
  await guestPage.getByLabel("Amount").fill("64.00");
  await expect(pill).toContainText("Dinner at Ramiro · €64.00");

  await pill.click();
  const sheet = ownerPage.getByRole("dialog", { name: "Grace is adding this" });
  await expect(sheet).toContainText("Not saved yet");
  await ownerPage.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);

  // The same thing, typed here too: said in the form, and in nobody's way.
  await ownerPage.goto(`/groups/${groupId}/expenses/new`);
  await ownerPage.getByLabel("Description").fill("Dinner");
  await ownerPage.getByLabel("Amount").fill("64.00");
  await expect(ownerPage.getByText("Grace is adding this too")).toBeVisible();
  await guestPage.getByRole("button", { name: "Add expense" }).click();
  await expect(ownerPage.getByText("Grace just added this")).toBeVisible();
  await ownerPage.getByRole("link", { name: "View", exact: true }).click();
  await expect(ownerPage).toHaveURL(
    new RegExp(`/groups/${groupId}/expenses/[0-9a-f-]{36}`),
  );
  const entry = new URL(ownerPage.url()).pathname;

  // Named on the entry and in the list, and gone when the form is.
  await guestPage.goto(`${entry}/edit`);
  await expect(
    ownerPage.getByText("Grace is editing this").locator("visible=true"),
  ).toBeVisible();
  await ownerPage.goto(`/groups/${groupId}/expenses`);
  const editing = ownerPage
    .getByRole("table", { name: "Transactions" })
    .getByText("Grace is editing")
    .locator("visible=true");
  await expect(editing).toBeVisible();
  await guestPage.goto(`/groups/${groupId}`);
  await expect(editing).toHaveCount(0);

  await ownerContext.close();
  await guestContext.close();
});
