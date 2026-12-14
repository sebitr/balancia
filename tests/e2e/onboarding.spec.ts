import { expect, test } from "@playwright/test";
import {
  addParticipant,
  attachVirtualAuthenticator,
  createGroup,
  createInviteLink,
  registerAndSignIn,
  uniqueEmail,
} from "./helpers";

/**
 * Getting in, from the two directions somebody can arrive from.
 *
 * The cold journey is the one worth driving end to end, because it is the only
 * place where the whole passkey signup runs for real, with the name typed on
 * the same screen: the browser produces an
 * attestation for an account that does not exist yet, and the server creates
 * the user and the credential in one transaction on the strength of it. There
 * is no password anywhere in it and no mail server involved.
 *
 * The code path is not driven here. It ends in an inbox, and the test instance
 * has no SMTP — which is also why the screens do not offer it there.
 */

test.describe("onboarding", () => {
  test("creates an account with a passkey and no password", async ({
    page,
  }) => {
    const { client, authenticatorId } = await attachVirtualAuthenticator(page);
    const email = uniqueEmail("onboarding");

    await page.goto("/register");

    // No welcome in front of it: the account is the first screen, and the
    // name is asked above the address so the account is created named. The
    // other two ways in are links under the buttons — and there is no guest
    // seat, there being no group to be a guest of.
    await expect(
      page.getByRole("heading", { name: "Your name, your email, and one tap" }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Start a group without an account" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Continue as a guest/ }),
    ).toBeHidden();

    await page.getByRole("textbox", { name: "Your name" }).fill("Ada Lovelace");
    await page.getByPlaceholder("you@example.com").fill(email);
    await page.getByRole("button", { name: /Continue with a passkey/ }).click();

    // Straight into the create sheet: no name screen after the credential,
    // and no "You're in" in front of the one field that matters.
    await expect(page).toHaveURL(/\/dashboard\?new/);
    await expect(
      page.getByRole("heading", { name: /Last thing — your name/ }),
    ).toBeHidden();

    // A real credential now sits on the authenticator, which is what makes the
    // account reachable again on this device.
    const { credentials } = await client.send("WebAuthn.getCredentials", {
      authenticatorId,
    });
    expect(credentials.length).toBe(1);

    // The name was chosen, not derived from the address, so the dashboard
    // under the sheet does not ask for it again.
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByText(/What should people call you/)).toBeHidden();
  });

  test("walks an invited guest to the group without asking for an address", async ({
    browser,
  }) => {
    const ownerContext = await browser.newContext();
    const ownerPage = await ownerContext.newPage();
    await registerAndSignIn(ownerPage);
    const groupId = await createGroup(ownerPage, { name: "Verbier" });
    // The link is addressed to one participant, so that participant has to
    // exist before there is anything to address it to.
    await addParticipant(ownerPage, groupId, "Grace");
    const inviteUrl = await createInviteLink(ownerPage, groupId, "Grace");

    const guestContext = await browser.newContext();
    const guestPage = await guestContext.newPage();
    await guestPage.goto(inviteUrl);

    await expect(guestPage).toHaveURL(/\/invite$/);
    await guestPage
      .getByRole("button", { name: /Continue as a guest/ })
      .click();

    // The name the group already knows them by is prefilled — asking again
    // would only invite a second spelling of the same person.
    await expect(
      guestPage.getByRole("textbox", { name: "Your name" }),
    ).toHaveValue("Grace");
    await guestPage.getByRole("button", { name: "Join as a guest" }).click();

    // Straight into the group, the way a shared link's guest lands: the group
    // says "you're in", and its guest card is what is left of the checklist.
    await expect(guestPage).toHaveURL(new RegExp(`/groups/${groupId}$`));
    await expect(guestPage.getByText("You're in Verbier")).toBeVisible();
    await expect(guestPage.getByRole("status")).toContainText(
      "You are in Verbier as a guest",
    );

    await ownerContext.close();
    await guestContext.close();
  });
});
