import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  addParticipant,
  createGroup,
  createInviteLink,
  expectToast,
  openAccountPanel,
  registerAndSignIn,
} from "./helpers";

/**
 * The critical journeys, read by an accessibility checker.
 *
 * Everything else about accessibility here is pinned one rule at a time —
 * the field sizes, the type scale, the tap targets, the contrast of every
 * token — and each of those tests reads source or a stylesheet. None of them
 * sees a rendered page, which is where the remaining kind of mistake lives: a
 * button with no name, an id pointed at by nothing, a tab list with no tabs,
 * a dialog that forgot its title. axe reads the page the browser actually
 * built, so it catches those wherever they come from.
 *
 * Serious and critical only. The moderate and minor findings are mostly about
 * landmarks and best practice, useful to read but not what should stop a
 * build; the two above are the ones that stop somebody using the screen.
 *
 * With reduced motion, so that no screen is read halfway through fading in:
 * a heading at half opacity fails a contrast check it passes at rest.
 *
 * Every screen is read in both themes without loading it again: the red of
 * "Delete account" was too faint in the dark for as long as only the light one
 * was read. And the second half is read at a phone's width, where the menu is
 * a bar, a table is a list and a target is at its smallest.
 */

test.use({ contextOptions: { reducedMotion: "reduce" } });

const BLOCKING = new Set(["serious", "critical"]);

/** A phone's width, for the screens read as a phone draws them. */
const PHONE = { width: 390, height: 844 };

/**
 * Reads the screen in both themes.
 *
 * A theme is colours and nothing else, so the dark one is read for contrast
 * alone, which takes a fraction of the time of the whole list.
 *
 * Softly, so that one run names every screen with something wrong on it: the
 * screens share one account and one group, and stopping at the first would
 * hide the rest behind it.
 */
async function expectNoBlockingViolations(page: Page, screen: string) {
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toContainClass("light");
  await expectNoneBlockingNow(
    page,
    screen,
    new AxeBuilder({ page }).withTags([
      "wcag2a",
      "wcag2aa",
      "wcag21a",
      "wcag21aa",
      "wcag22aa",
    ]),
    // axe ships the 24px target rule switched off, and asking for its tag is
    // what switches it on.
    ["color-contrast", "target-size"],
  );

  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toContainClass("dark");
  await expectNoneBlockingNow(
    page,
    `${screen}, in the dark,`,
    new AxeBuilder({ page }).withRules(["color-contrast"]),
    ["color-contrast"],
  );
}

async function expectNoneBlockingNow(
  page: Page,
  screen: string,
  axe: AxeBuilder,
  /** Rules that must be among those that ran. */
  must: string[],
) {
  // Two frames, so whatever the last navigation started has been painted; then
  // the colours on their way from one theme to the other are let arrive.
  await page.evaluate(async () => {
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    await Promise.allSettled(
      document
        .getAnimations()
        .filter((animation) => animation instanceof CSSTransition)
        .map((animation) => animation.finished),
    );
  });

  // In the page itself. Left alone, each reading opens a second, blank page
  // to join up what it found in frames from other sites, of which there are
  // none here, and that is most of the time it takes.
  const results = await axe.setLegacyMode().analyze();

  // Checked, because a rule that did not run and a rule that found nothing
  // look the same from here.
  const ran = [
    ...results.passes,
    ...results.violations,
    ...results.incomplete,
    ...results.inapplicable,
  ].map((result) => result.id);
  expect(ran, "axe did not run these rules").toEqual(
    expect.arrayContaining(must),
  );

  const blocking = results.violations.filter((violation) =>
    BLOCKING.has(violation.impact ?? ""),
  );
  // Said in full on failure: which rule, how bad, and the first few elements
  // it found with what was measured on each, which is what the person reading
  // a red build needs to start.
  const report = blocking.map(
    (violation) =>
      `${violation.id} (${violation.impact}): ${violation.help}\n` +
      violation.nodes
        .slice(0, 5)
        .map((node) =>
          [
            `    ${node.target.join(" ")}`,
            ...node.any.map((check) => `        ${check.message}`),
          ].join("\n"),
        )
        .join("\n"),
  );
  expect.soft(report, `${screen} has accessibility violations`).toEqual([]);
}

test("the sign-in screen", async ({ page }) => {
  await page.goto("/sign-in");
  await expect(page.getByLabel("Email")).toBeVisible();

  await expectNoBlockingViolations(page, "Sign-in");
});

test("the signed-in screens, at a desk and on a phone", async ({
  page,
  browser,
}) => {
  test.slow();
  await registerAndSignIn(page);
  await expect(
    page.getByRole("heading", { name: "Your groups" }),
  ).toBeVisible();
  await expectNoBlockingViolations(page, "The dashboard");
  await openAccountPanel(page);
  await expectNoBlockingViolations(page, "The account panel");
  await page.keyboard.press("Escape");

  const groupId = await createGroup(page, { name: "Checked trip" });
  await addParticipant(page, groupId, "Blaise");
  const inviteUrl = await createInviteLink(page, groupId, "Blaise");

  await page.goto(`/groups/${groupId}/expenses/new`);
  await expect(page.getByLabel("Amount")).toBeVisible();
  await expectNoBlockingViolations(page, "Adding an expense");

  // Blaise adds it rather than the account being read, because the inbox only
  // ever holds what somebody else did — and an empty inbox has none of the
  // rows, chips and buttons there are to check.
  const blaise = await browser.newContext({ reducedMotion: "reduce" });
  const theirs = await blaise.newPage();
  await theirs.goto(inviteUrl);
  await theirs.getByRole("button", { name: /Continue as a guest/ }).click();
  await theirs.getByRole("button", { name: "Join as a guest" }).click();
  await expect(theirs).toHaveURL(new RegExp(`/groups/${groupId}$`));
  await theirs.goto(`/groups/${groupId}/expenses/new`);
  await theirs.getByLabel("Description").fill("Dinner");
  await theirs.getByLabel("Amount").fill("30.00");
  await theirs.getByRole("button", { name: "Add expense" }).click();
  await expectToast(theirs, "Expense added");
  await blaise.close();

  // Again, with a group and somebody's news on it this time.
  await page.goto("/dashboard");
  await expect(
    page
      .getByRole("complementary", { name: "Recent in your groups" })
      .getByRole("link", { name: /Dinner/ }),
  ).toBeVisible();
  await expectNoBlockingViolations(page, "The dashboard with a group");

  await page.goto(`/groups/${groupId}`);
  await expect(
    page.getByRole("heading", { name: "Checked trip", level: 1 }),
  ).toBeAttached();
  await expectNoBlockingViolations(page, "The group overview");

  await page.goto(`/groups/${groupId}/settle`);
  await expect(page.getByText("Pay Blaise back")).toBeVisible();
  await expectNoBlockingViolations(page, "Settling up");

  await page.goto("/dashboard?view=people");
  const person = page
    .getByRole("tabpanel", { name: "People" })
    .getByRole("link", { name: /Blaise/ });
  await expect(person).toBeVisible();
  await expectNoBlockingViolations(page, "Home by person");
  const personPath = (await person.getAttribute("href"))!;
  await page.goto(personPath);
  await expect(page.getByText("You owe Blaise")).toBeVisible();
  await expectNoBlockingViolations(page, "One person across groups");

  await page.setViewportSize(PHONE);
  const onAPhone: { screen: string; path: string; shows: Locator }[] = [
    {
      screen: "Notifications",
      path: "/notifications",
      shows: page.getByRole("button", { name: "Options for Checked trip" }),
    },
    {
      screen: "Home by person",
      path: "/dashboard?view=people",
      shows: person,
    },
    {
      screen: "One person across groups",
      path: personPath,
      shows: page.getByRole("button", { name: "How this is calculated" }),
    },
    {
      screen: "Transactions",
      path: `/groups/${groupId}/expenses`,
      shows: page.getByRole("link", { name: /Dinner/ }),
    },
    {
      screen: "Statistics",
      path: `/groups/${groupId}/stats`,
      shows: page.getByRole("heading", { level: 1 }),
    },
    {
      screen: "Members",
      path: `/groups/${groupId}/members`,
      shows: page.getByRole("button", { name: /^Blaise/ }),
    },
    {
      screen: "Activity",
      path: `/groups/${groupId}/activity`,
      shows: page.getByText(/Dinner/),
    },
    {
      screen: "Group settings",
      path: `/groups/${groupId}/settings`,
      shows: page.getByRole("heading", { level: 1 }),
    },
    {
      screen: "Settings",
      path: "/settings",
      shows: page.getByRole("button", { name: "Sign out" }),
    },
    {
      // Where `/profile` leads.
      screen: "The account settings",
      path: "/settings/account",
      shows: page.getByRole("button", { name: "Delete account" }),
    },
  ];
  for (const { screen, path, shows } of onAPhone) {
    await page.goto(path);
    await expect(shows.first()).toBeVisible();
    await expectNoBlockingViolations(page, `${screen} on a phone`);
  }
});
