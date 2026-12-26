import { expect, test } from "@playwright/test";
import {
  addParticipant,
  createGroup,
  createInviteLink,
  registerAndSignIn,
} from "./helpers";

/**
 * Two people in one group: what one adds is offered to the other, who sees it
 * when they ask for it and not before.
 */
test("a change by somebody else is offered on an open page", async ({
  browser,
}) => {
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
