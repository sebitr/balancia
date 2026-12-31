import { describe, expect, it } from "vitest";
import { screen, within } from "@testing-library/react";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { PersonGroups } from "./person-groups";
import type { PlaceView } from "./person-view";

const HANDLE = "0d9f7e1a-5c1f-4a77-9a55-4f0a3a5b1c2d";

function place(
  groupName: string,
  overrides: Partial<PlaceView> = {},
): PlaceView {
  return {
    groupId: `g-${groupName}`,
    groupName,
    icon: null,
    iconColor: null,
    selfId: `me-${groupName}`,
    participantId: `them-${groupName}`,
    name: "Grace",
    left: false,
    amounts: [],
    ...overrides,
  };
}

const show = (places: PlaceView[]) =>
  renderWithIntl(<PersonGroups name="Grace" handle={HANDLE} places={places} />);

const row = (group: string) => screen.getByText(group).closest("li")!;

describe("PersonGroups", () => {
  it("leads to the two of them inside each group", () => {
    show([place("Flat")]);
    expect(screen.getByRole("link", { name: "Flat" })).toHaveAttribute(
      "href",
      "/groups/g-Flat/members/them-Flat",
    );
  });

  it("records a repayment the right way round, and says where to come back to", () => {
    show([
      place("Flat", { amounts: [{ minorUnits: "4250", currency: "CHF" }] }),
      place("Lisbon", { amounts: [{ minorUnits: "-1500", currency: "EUR" }] }),
    ]);

    const paidBack = within(row("Flat")).getByRole("link", {
      name: /^I was paid back/,
    });
    expect(paidBack).toHaveAttribute(
      "href",
      `/groups/g-Flat/expenses/new#settleFrom=them-Flat&settleTo=me-Flat&settleIn=CHF&person=${HANDLE}`,
    );
    const paid = within(row("Lisbon")).getByRole("link", {
      name: /^I paid Grace/,
    });
    expect(paid).toHaveAttribute(
      "href",
      `/groups/g-Lisbon/expenses/new#settleFrom=me-Lisbon&settleTo=them-Lisbon&settleIn=EUR&person=${HANDLE}`,
    );
  });

  it("keeps a group with nothing open, in its place, with no button", () => {
    show([
      place("Flat"),
      place("Ski", { amounts: [{ minorUnits: "3600", currency: "CHF" }] }),
    ]);
    const names = screen
      .getAllByRole("listitem")
      .map((item) => item.textContent);
    expect(names[0]).toContain("Flat");
    expect(
      within(row("Flat")).getByText("Nothing to settle between you"),
    ).toBeVisible();
    expect(
      within(row("Flat")).queryByRole("link", { name: /paid/ }),
    ).not.toBeInTheDocument();
  });

  it("says somebody left, and what a group calls them", () => {
    show([
      place("Flat", {
        left: true,
        amounts: [{ minorUnits: "2400", currency: "CHF" }],
      }),
      place("Ski", { name: "Gracie" }),
    ]);
    expect(
      within(row("Flat")).getByText(
        "Grace left this group. You can still record a repayment.",
      ),
    ).toBeVisible();
    expect(
      within(row("Ski")).getByText(/Called “Gracie” here\./),
    ).toBeVisible();
  });
});
