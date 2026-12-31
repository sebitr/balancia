import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { createTranslator } from "use-intl/core";
import en from "../../../messages/en.json";
import { createDateFormatter } from "@/i18n/format";
import { renderWithIntl } from "../../../tests/helpers/intl";
import type { ActivityEntry } from "@/modules/activity/service";

/**
 * "Since your last visit": what changed while the reader was away, and the
 * way from there to everything else that did.
 *
 * Rendered on the server; here it is awaited and its output mounted, with the
 * real English catalogue behind it.
 */

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: "activity" | "group") =>
    createTranslator({ locale: "en", messages: en, namespace }),
  getLocale: async () => "en",
}));

vi.mock("@/i18n/preferences", () => ({
  getDateFormatter: async () =>
    createDateFormatter({
      dateFormat: "dmy",
      formatLocale: "en-GB",
      timeZone: "UTC",
    }),
  getNumberLocale: async () => "en-GB",
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    transitionTypes,
    ...rest
  }: {
    href: string;
    children: ReactNode;
    transitionTypes?: string[];
  }) => (
    <a href={href} data-transition={transitionTypes?.join(" ")} {...rest}>
      {children}
    </a>
  ),
}));

const { SinceLastOpened } = await import("./since-last-opened");

const LUNCH_ADDED: ActivityEntry = {
  id: "a1",
  action: "expense.created",
  entityType: "expense",
  entityId: "e1",
  metadata: { description: "Lunch" },
  actorLabel: "Bob",
  actorType: "user",
  actorParticipantId: "p-bob",
  createdAt: new Date("2026-09-02T12:00:00Z"),
};

const block = (lastOpenedAt: string | null) =>
  SinceLastOpened({
    entries: [LUNCH_ADDED],
    lastOpenedAt,
    groupId: "g1",
    now: "2026-09-03T00:00:00Z",
  });

describe("since your last visit", () => {
  it("links its heading to the group's whole history", async () => {
    const rendered = await block("2026-09-01T00:00:00Z");
    expect(rendered).not.toBeNull();
    renderWithIntl(rendered!);

    const link = screen.getByRole("link", { name: "View all" });
    // A phone's: from `lg` the group's Activity tab is on screen.
    expect(link).toHaveClass("lg:hidden");
    expect(link).toHaveAttribute("href", "/groups/g1/activity");
    expect(link).toHaveAttribute("data-transition", "push");
    // Read out of a list of links, it says which "View all" it is.
    expect(link).toHaveAccessibleDescription("Since your last visit");
  });

  it("renders nothing when nothing is new, leaving the way in to the overview's own row", async () => {
    expect(await block("2026-09-02T18:00:00Z")).toBeNull();
  });

  /**
   * "Bob recorded a repayment" beside "Bob added an expense: Lunch" said
   * nothing a reader could use. The event knows who paid whom and how much.
   */
  it("says who paid whom, and how much, calling the reader you", async () => {
    const rendered = await SinceLastOpened({
      entries: [
        {
          ...LUNCH_ADDED,
          id: "a2",
          action: "settlement.created",
          entityType: "settlement",
          entityId: "s1",
          metadata: {
            amount: "3000",
            currency: "EUR",
            from: "p-sam",
            to: "p-marta",
          },
        },
      ],
      lastOpenedAt: "2026-09-01T00:00:00Z",
      groupId: "g1",
      now: "2026-09-03T00:00:00Z",
      people: {
        you: "p-marta",
        names: new Map([
          ["p-sam", "Sam"],
          ["p-marta", "Marta"],
        ]),
      },
    });
    renderWithIntl(rendered!);

    expect(screen.getByText("recorded a repayment")).toBeInTheDocument();
    expect(screen.getByText("Sam → you")).toBeInTheDocument();
    expect(screen.getByText("€30.00")).toBeInTheDocument();
    // One sentence for a screen reader, and the pieces kept from it.
    expect(
      screen.getByText("Bob recorded a repayment, Sam to you, €30.00"),
    ).toHaveClass("sr-only");
  });

  /**
   * A copy's first line names the day it was made from. It is the reader's
   * notation, as in the full history: `Intl` left to itself writes
   * "December 7, 2026" for a reader whose dates read 07/12/2026.
   */
  it("writes the day a copy was made from in the reader's date notation", async () => {
    const rendered = await SinceLastOpened({
      entries: [
        {
          ...LUNCH_ADDED,
          id: "a3",
          action: "group.created",
          entityType: "group",
          entityId: "g1",
          metadata: {
            name: "Lisbon trip (7 Dec)",
            restoredFrom: { name: "Lisbon trip", asOf: "2026-12-07" },
          },
        },
      ],
      lastOpenedAt: "2026-09-01T00:00:00Z",
      groupId: "g1",
      now: "2026-09-03T00:00:00Z",
    });
    renderWithIntl(rendered!);

    expect(screen.getByText("as it was on 07/12/2026")).toBeInTheDocument();
    expect(
      screen.getByText(
        /made this group from an earlier version, Lisbon trip, as it was on/,
      ),
    ).toHaveClass("sr-only");
    expect(screen.queryByText(/December 7/)).toBeNull();
  });
});
