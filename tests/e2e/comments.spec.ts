import { expect, test, type Page } from "@playwright/test";
import {
  addParticipant,
  createGroup,
  createInviteLink,
  registerAndSignIn,
} from "./helpers";

/**
 * The owner and a guest talking about one expense, each on their own device,
 * on a phone-sized screen and on a desk.
 */
test("two people talk about an expense", async ({ browser }) => {
  test.slow();
  const ownerContext = await browser.newContext();
  const owner = await ownerContext.newPage();
  await registerAndSignIn(owner);
  const groupId = await createGroup(owner, { name: "Lisbon" });
  await addParticipant(owner, groupId, "Grace");
  const inviteUrl = await createInviteLink(owner, groupId, "Grace");
  await owner.goto(`/groups/${groupId}/expenses/new`);
  await owner.getByLabel("Description").fill("Hotel Alfama");
  await owner.getByLabel("Amount").fill("240.00");
  await owner.getByRole("button", { name: "Add expense" }).click();
  // Off the form, which is when it has been saved.
  await expect(owner).not.toHaveURL(/\/new/);
  await owner.goto(`/groups/${groupId}/expenses`);
  await owner
    .getByRole("table", { name: "Transactions" })
    .getByRole("link", { name: "Hotel Alfama", exact: true })
    .click();
  await expect(owner).toHaveURL(/expenses\/[0-9a-f-]{36}/);

  const guestContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  });
  const guest = await guestContext.newPage();
  await guest.goto(inviteUrl);
  await guest.getByRole("button", { name: /Continue as a guest/ }).click();
  await guest.getByRole("button", { name: "Join as a guest" }).click();
  await expect(guest).toHaveURL(new RegExp(`/groups/${groupId}$`));
  await guest.goto(owner.url());

  const said = (page: Page) => page.getByRole("list", { name: "Comments" });
  const field = (page: Page) =>
    page.getByRole("textbox", { name: "Write a comment" });

  // The guest writes, on a phone, below the bars docked over the page's foot.
  await field(guest).fill("Was this for both nights?");
  await guest.getByRole("button", { name: "Send" }).click();
  await expect(said(guest)).toContainText("Was this for both nights?");
  await expect(field(guest)).toHaveValue("");

  // It reaches the owner's open page by itself.
  await expect(said(owner)).toContainText("Was this for both nights?", {
    timeout: 30_000,
  });
  await owner
    .getByRole("button", { name: "Options for the comment by Grace" })
    .click();
  await owner.getByRole("menuitem", { name: "Reply" }).click();
  await expect(field(owner)).toBeFocused();
  await owner.keyboard.type("Yes, both, @gr");
  await owner
    .getByRole("option", { name: "Grace" })
    .waitFor({ state: "visible" });
  await owner.keyboard.press("Enter");
  await owner.keyboard.press("ControlOrMeta+Enter");
  await expect(said(owner)).toContainText("Yes, both, @Grace");

  await owner
    .getByRole("button", { name: "Options for the comment by Grace" })
    .click();
  await owner.getByRole("menuitemcheckbox", { name: "React with 👍" }).click();
  await expect(
    owner.getByRole("button", { name: /👍/, pressed: true }),
  ).toBeVisible();

  // Taken back, and put back, on the phone.
  await guest.reload();
  await expect(said(guest)).toContainText("Yes, both, @Grace");
  await guest.getByRole("button", { name: "Options for your comment" }).click();
  await guest.getByRole("menuitem", { name: "Delete" }).click();
  await expect(said(guest)).toContainText("This comment was deleted");
  await guest.getByRole("button", { name: "Undo" }).click();
  await expect(
    guest.getByRole("button", { name: "Show the comment by You" }),
  ).toBeVisible();

  // Everything is still there for whoever opens the page next.
  await owner.reload();
  await expect(said(owner).getByRole("listitem")).toHaveCount(3);

  await ownerContext.close();
  await guestContext.close();
});
