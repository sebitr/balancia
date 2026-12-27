import { describe, expect, it } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import {
  SettleUpScreen,
  initialsOf,
  type SettledRepaymentView,
  type SettleUpCurrencyView,
  type SettleUpTransferView,
} from "./settle-up-screen";
import type { RemindRecipient } from "@/modules/reminders/types";

/**
 * What this screen must never do is mislead somebody about what they owe: no
 * currency added to another, no zero dressed up as a balance, no direction
 * carried by colour alone, and no way to chase a debt that is not yours.
 */

function transfer(
  overrides: Partial<SettleUpTransferView> = {},
): SettleUpTransferView {
  return {
    fromParticipantId: "seb",
    fromName: "Seb",
    toParticipantId: "amelie",
    toName: "Amélie",
    currency: "EUR",
    minorUnits: "14860",
    fromIsSelf: true,
    toIsSelf: false,
    ...overrides,
  };
}

function recipient(overrides: Partial<RemindRecipient> = {}): RemindRecipient {
  return {
    participantId: "ravi",
    name: "Ravi",
    debts: [{ amount: "6200", currency: "CHF" }],
    channel: "push",
    payWith: [],
    lastRemindedAt: null,
    locked: false,
    muted: false,
    link: { kind: "group" },
    ...overrides,
  };
}

function render(
  props: Partial<Parameters<typeof SettleUpScreen>[0]> = {},
  currencies: readonly SettleUpCurrencyView[] = [
    { currency: "EUR", yours: [transfer()], others: [] },
  ],
) {
  const count = currencies.reduce(
    (total, entry) => total + entry.yours.length + entry.others.length,
    0,
  );
  return renderWithIntl(
    <SettleUpScreen
      currencies={currencies}
      transferCount={count}
      lastSettled={[]}
      groupId="g1"
      groupName="Lisbon trip"
      senderName="Seb"
      recipients={[]}
      currencyMode="separate"
      baseCurrency={null}
      payoutHints={[]}
      {...props}
    />,
  );
}

describe("the transfers", () => {
  it("writes each one as the thing the reader has to do, with its amount", () => {
    render();

    expect(screen.getByText("Pay Amélie back")).toBeInTheDocument();
    // Twice: the hero states the position, the row states the payment that
    // makes it up. With one payment they are the same figure.
    expect(screen.getAllByText("€148.60")).toHaveLength(2);
  });

  it("names the person paying the reader back on a row coming their way", () => {
    render({}, [
      {
        currency: "CHF",
        yours: [
          transfer({
            fromParticipantId: "ravi",
            fromName: "Ravi",
            toParticipantId: "seb",
            toName: "Seb",
            currency: "CHF",
            minorUnits: "6200",
            fromIsSelf: false,
            toIsSelf: true,
          }),
        ],
        others: [],
      },
    ]);

    expect(screen.getByText("Ravi pays you back")).toBeInTheDocument();
    expect(screen.getByText("You get back")).toBeInTheDocument();
    expect(screen.getByText("Ravi still owes you this")).toBeInTheDocument();
  });

  it("keeps every currency apart and never totals them", () => {
    render({}, [
      { currency: "EUR", yours: [transfer()], others: [] },
      {
        currency: "CHF",
        yours: [
          transfer({
            fromParticipantId: "ravi",
            fromName: "Ravi",
            toParticipantId: "seb",
            toName: "Seb",
            currency: "CHF",
            minorUnits: "6200",
            fromIsSelf: false,
            toIsSelf: true,
          }),
        ],
        others: [],
      },
    ]);

    expect(screen.getByText("EUR")).toBeInTheDocument();
    expect(screen.getByText("CHF")).toBeInTheDocument();
    expect(screen.getAllByText("€148.60")).toHaveLength(2);
    expect(screen.getAllByText("CHF 62.00")).toHaveLength(2);
    expect(screen.queryByText("€210.60")).toBeNull();
  });

  it("says a settled currency in words rather than showing 0.00", () => {
    render({}, [
      { currency: "EUR", yours: [transfer()], others: [] },
      { currency: "GBP", yours: [], others: [] },
    ]);

    expect(screen.getByText("Settled up")).toBeInTheDocument();
    expect(screen.queryByText(/0\.00/)).not.toBeInTheDocument();
  });

  it("sets the payments that are not the reader's apart, and says so", () => {
    render({}, [
      {
        currency: "EUR",
        yours: [transfer()],
        others: [
          transfer({
            fromParticipantId: "ravi",
            fromName: "Ravi",
            toParticipantId: "lena",
            toName: "Lena",
            minorUnits: "9940",
            fromIsSelf: false,
            toIsSelf: false,
          }),
        ],
      },
    ]);

    // Once in the share bar's legend, once as the section heading.
    expect(screen.getAllByText("Between others")).toHaveLength(2);
    expect(screen.getByText("Ravi pays Lena")).toBeInTheDocument();
  });

  it("says nothing about other people when there are none in the plan", () => {
    render();

    expect(screen.queryByText("Between others")).not.toBeInTheDocument();
  });
});

/**
 * The amount, and what it is made of, before anything asks to be pressed.
 *
 * The hero is the reader's own outstanding position — never the total of the
 * plan, which counts payments they are neither making nor receiving. The bar
 * under it is the plan, so the difference between the two is visible rather
 * than asserted.
 */
describe("the hero", () => {
  it("states the reader's own position, not the size of the plan", () => {
    render({}, [
      {
        currency: "EUR",
        yours: [transfer()],
        others: [
          transfer({
            fromParticipantId: "ravi",
            fromName: "Ravi",
            toParticipantId: "lena",
            toName: "Lena",
            minorUnits: "9940",
            fromIsSelf: false,
            toIsSelf: false,
          }),
        ],
      },
    ]);

    expect(screen.getByText("You owe")).toBeInTheDocument();
    // 148.60 and 99.40 are in the plan; only the first is the reader's.
    expect(screen.getAllByText("€148.60")).toHaveLength(2);
    expect(screen.queryByText("€248.00")).toBeNull();
  });

  it("splits the bar between the reader's share and everyone else's", () => {
    render({}, [
      {
        currency: "EUR",
        yours: [transfer()],
        others: [
          transfer({
            fromParticipantId: "ravi",
            fromName: "Ravi",
            toParticipantId: "lena",
            toName: "Lena",
            minorUnits: "9940",
            fromIsSelf: false,
            toIsSelf: false,
          }),
        ],
      },
    ]);

    const legend = screen.getByRole("list");
    expect(within(legend).getByText("For you")).toBeInTheDocument();
    expect(within(legend).getByText("Between others")).toBeInTheDocument();
    expect(within(legend).getByText("99.40")).toBeInTheDocument();
  });

  it("names each payee where the reader owes more than one person", () => {
    render({}, [
      {
        currency: "EUR",
        yours: [
          transfer(),
          transfer({ toParticipantId: "lena", toName: "Lena" }),
        ],
        others: [],
      },
    ]);

    const legend = screen.getByRole("list");
    expect(within(legend).getByText("Amélie")).toBeInTheDocument();
    expect(within(legend).getByText("Lena")).toBeInTheDocument();
    expect(within(legend).queryByText("For you")).toBeNull();
    // The two are the reader's own, so the hero adds them.
    expect(screen.getByText("€297.20")).toBeInTheDocument();
  });

  it("draws no bar for a plan with one payment in it", () => {
    render();

    expect(screen.queryByRole("list")).toBeNull();
  });
});

describe("the actions on a row", () => {
  it("opens the add-entry drawer on the debt the reader owes", () => {
    render();

    expect(
      screen.getByRole("link", {
        name: "I paid Amélie, Record Seb's repayment to Amélie",
      }),
    ).toHaveAttribute(
      "href",
      "/groups/g1/expenses/new#settleFrom=seb&settleTo=amelie&settleIn=EUR",
    );
  });

  it("leaves the amount off the link, so the drawer prices it itself", () => {
    render();

    // The row's own link, named for its pair — not the header's "Record a
    // repayment", which names nobody.
    const href = screen
      .getByRole("link", { name: /^I paid .+, Record .+ repayment to/ })
      .getAttribute("href");

    expect(href).not.toContain("14860");
    expect(href).not.toContain("148.60");
  });

  it("offers chasing a debt owed to the reader", () => {
    render({ recipients: [recipient()] }, [
      {
        currency: "CHF",
        yours: [
          transfer({
            fromParticipantId: "ravi",
            fromName: "Ravi",
            toParticipantId: "seb",
            toName: "Seb",
            currency: "CHF",
            minorUnits: "6200",
            fromIsSelf: false,
            toIsSelf: true,
          }),
        ],
        others: [],
      },
    ]);

    expect(
      screen.getByRole("button", { name: /remind ravi/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", {
        name: "I was paid back, Record Ravi's repayment to Seb",
      }),
    ).toHaveAttribute(
      "href",
      "/groups/g1/expenses/new#settleFrom=ravi&settleTo=seb&settleIn=CHF",
    );
  });

  it("never offers to chase a debt between two other people", () => {
    render(
      // A recipient list that does name Ravi — the row is still not the
      // reader's to chase, because the money is not coming to them.
      { recipients: [recipient()] },
      [
        {
          currency: "EUR",
          yours: [],
          others: [
            transfer({
              fromParticipantId: "ravi",
              fromName: "Ravi",
              toParticipantId: "lena",
              toName: "Lena",
              minorUnits: "9940",
              fromIsSelf: false,
              toIsSelf: false,
            }),
          ],
        },
      ],
    );

    expect(screen.queryByRole("button", { name: /remind/i })).toBeNull();
    expect(
      screen.getByRole("link", { name: /Ravi pays Lena Record for them/ }),
    ).toBeInTheDocument();
  });

  it("says when the person was last chased", () => {
    render(
      {
        recipients: [recipient({ lastRemindedAt: new Date().toISOString() })],
      },
      [
        {
          currency: "CHF",
          yours: [
            transfer({
              fromParticipantId: "ravi",
              fromName: "Ravi",
              toParticipantId: "seb",
              toName: "Seb",
              currency: "CHF",
              minorUnits: "6200",
              fromIsSelf: false,
              toIsSelf: true,
            }),
          ],
          others: [],
        },
      ],
    );

    expect(screen.getByText(/^Reminded /)).toBeInTheDocument();
  });
});

describe("the header", () => {
  it("counts the whole plan once when the group balances in one currency", () => {
    render({}, [
      {
        currency: "EUR",
        yours: [transfer()],
        others: [
          transfer({
            fromParticipantId: "ravi",
            fromName: "Ravi",
            toParticipantId: "lena",
            toName: "Lena",
            minorUnits: "9940",
            fromIsSelf: false,
            toIsSelf: false,
          }),
        ],
      },
    ]);

    expect(
      screen.getByText("2 repayments clear the group"),
    ).toBeInTheDocument();
  });

  it("counts each currency separately when they are balanced apart", () => {
    render({}, [
      {
        currency: "EUR",
        yours: [transfer()],
        others: [
          transfer({
            fromParticipantId: "ravi",
            fromName: "Ravi",
            toParticipantId: "lena",
            toName: "Lena",
            minorUnits: "9940",
            fromIsSelf: false,
            toIsSelf: false,
          }),
        ],
      },
      { currency: "GBP", yours: [], others: [] },
    ]);

    expect(
      screen.getByText("2 repayments clear this currency"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/clear the group/)).toBeNull();
  });

  it("goes back to the group", () => {
    render();

    expect(screen.getByRole("link", { name: /back/i })).toHaveAttribute(
      "href",
      "/groups/g1",
    );
  });
});

/**
 * A desk window, from `lg`: one column per currency, so a debt in francs is
 * never below the fold of a credit in euros. jsdom applies no stylesheet, so
 * what is checked is the structure the breakpoint classes act on.
 */
describe("on a desk", () => {
  const ravi = transfer({
    fromParticipantId: "ravi",
    fromName: "Ravi",
    toParticipantId: "seb",
    toName: "Seb",
    currency: "CHF",
    minorUnits: "6200",
    fromIsSelf: false,
    toIsSelf: true,
  });

  it("stands the first currency beside the rest, in the order a phone reads them", () => {
    const { container } = render({}, [
      { currency: "EUR", yours: [transfer()], others: [] },
      { currency: "CHF", yours: [ravi], others: [] },
    ]);

    const columns = container.querySelector(
      '[data-layout="wide"] > .lg\\:grid-cols-2',
    );
    expect(columns).not.toBeNull();
    const [left, right] = Array.from(columns?.children ?? []);
    expect(
      within(left as HTMLElement).getByRole("heading", { name: "EUR" }),
    ).toBeInTheDocument();
    expect(
      within(right as HTMLElement).getByRole("heading", { name: "CHF" }),
    ).toBeInTheDocument();
  });

  it("heads each column with its currency where a phone only reads it out", () => {
    render();

    const heading = screen.getByRole("heading", { name: "EUR" });
    expect(heading).toHaveClass("max-lg:sr-only");
    expect(heading).not.toHaveClass("sr-only");
  });

  it("says once, above several currencies, that each is settled on its own", () => {
    render({}, [
      { currency: "EUR", yours: [transfer()], others: [] },
      { currency: "CHF", yours: [ravi], others: [] },
    ]);

    // Without a total: each column still counts only its own repayments.
    expect(
      screen.getByText("Each currency is settled on its own"),
    ).toBeInTheDocument();
    expect(
      screen.getAllByText("1 repayment clears this currency"),
    ).toHaveLength(1);
    expect(screen.queryByText(/clear the group/)).toBeNull();
  });

  it("says nothing of the kind for a group with one currency", () => {
    render();

    expect(
      screen.queryByText("Each currency is settled on its own"),
    ).toBeNull();
  });

  const theirs = transfer({
    fromParticipantId: "ravi",
    fromName: "Ravi",
    toParticipantId: "lena",
    toName: "Lena",
    fromIsSelf: false,
  });

  it("splits one currency between the reader's part and everybody else's", () => {
    const { container } = render({}, [
      { currency: "EUR", yours: [transfer()], others: [theirs] },
    ]);

    const section = screen.getByRole("region", { name: "EUR" });
    expect(section).toHaveClass("lg:grid-cols-2");
    expect(container.querySelector('[data-layout="wide"]')).not.toBeNull();
    const [left, right] = Array.from(section.children) as HTMLElement[];
    expect(within(left!).getByText("Pay Amélie back")).toBeInTheDocument();
    expect(within(right!).getByText("Ravi pays Lena")).toBeInTheDocument();
    expect(
      within(right!).getByText(/^A repayment moves balances/),
    ).toBeInTheDocument();
  });

  it("puts the note under the hero when the reader has nothing to pay", () => {
    render({}, [{ currency: "EUR", yours: [], others: [theirs] }]);

    const [left] = Array.from(
      screen.getByRole("region", { name: "EUR" }).children,
    ) as HTMLElement[];
    expect(
      within(left!).getByText(/^A repayment moves balances/),
    ).toBeInTheDocument();
  });

  it("keeps the readable column when there is nothing to put beside it", () => {
    const { container } = render();

    // Wide like the group's other screens, so its header does not move; the
    // plan itself is held to the readable measure.
    expect(container.querySelector('[data-layout="wide"]')).toHaveClass(
      "lg:max-w-3xl",
    );
    expect(screen.getByRole("region", { name: "EUR" })).not.toHaveClass(
      "lg:grid-cols-2",
    );
    expect(screen.getAllByText(/^A repayment moves balances/)).toHaveLength(1);
  });

  it("names a row between others by what it shows", () => {
    render({}, [{ currency: "EUR", yours: [], others: [theirs] }]);

    const row = screen.getByRole("link", { name: /Ravi pays Lena/ });
    expect(row).toHaveAccessibleName(
      "R Ravi pays Lena Record for them €148.60",
    );
  });

  it("explains what a repayment does, beside the plan and not on a phone", () => {
    render();

    const note = screen.getByText(/^A repayment moves balances/);
    expect(note).toHaveTextContent("Balancia never moves the money itself.");
    expect(note).toHaveClass("hidden", "lg:flex");
  });
});

describe("nothing to settle", () => {
  it("reads as a state rather than a list of zeros", () => {
    render({ transferCount: 0, lastSettled: [] }, []);

    expect(screen.getByText("The group is settled")).toBeInTheDocument();
    expect(screen.queryByText(/0\.00/)).toBeNull();
    // Nothing to press but the way onwards: no payment left to record, and no
    // hero stating a position of nothing.
    expect(screen.queryByRole("link", { name: /record/i })).toBeNull();
    expect(screen.queryByText("You owe")).toBeNull();
  });

  it("offers the transactions, which is where a settled group is read", () => {
    render({ transferCount: 0, lastSettled: [] }, []);

    expect(
      screen.getByRole("link", { name: "See the transactions" }),
    ).toHaveAttribute("href", "/groups/g1/expenses");
  });

  function settled(
    side: SettledRepaymentView["side"],
    id = "s1",
  ): SettledRepaymentView {
    return {
      id,
      fromName: "Ravi",
      toName: "Seb",
      side,
      currency: "CHF",
      minorUnits: "6200",
      settledOn: "2026-08-22",
      paymentMethod: "Wero",
    };
  }

  it("names what cleared it", () => {
    render({ transferCount: 0, lastSettled: [settled("between")] }, []);

    const list = screen.getByRole("list");
    expect(within(list).getByText("Ravi paid Seb")).toBeInTheDocument();
    expect(within(list).getByText("CHF 62.00")).toBeInTheDocument();
  });

  /**
   * Seb reading "Ravi paid Seb back" had to find his own name in a sentence
   * about somebody else. The rows take the transactions list's titles, from
   * the reader's side of each repayment.
   */
  it("says you where the reader paid or was paid", () => {
    render(
      {
        transferCount: 0,
        lastSettled: [settled("received", "s1"), settled("paid", "s2")],
      },
      [],
    );

    const list = screen.getByRole("list");
    expect(within(list).getByText("Ravi paid you back")).toBeInTheDocument();
    expect(within(list).getByText("You paid Seb back")).toBeInTheDocument();
    expect(within(list).queryByText(/Ravi paid Seb/)).toBeNull();
  });
});

describe("initials", () => {
  it("takes both, from a name that has two words", () => {
    expect(initialsOf("Amélie Marchand")).toBe("AM");
  });

  it("takes one from a single-word name, as the rest of the app does", () => {
    expect(initialsOf("Ravi")).toBe("R");
  });

  it("survives the padding people leave in a display name", () => {
    expect(initialsOf("  lena  koch  ")).toBe("LK");
  });
});

/**
 * Where to send it.
 *
 * The hint is shown on the rows the reader is paying and nowhere else — not
 * because the other rows would be uninteresting, but because a payout detail
 * is readable by the people who owe its owner money and by nobody else, and
 * this screen is the only place that decides which rows those are.
 *
 * All of them, in the owner's order. Showing only their first was a guess
 * about the *payer* — that whatever the payee prefers is a thing the payer can
 * use — and it is wrong exactly when it matters, which is somebody holding a
 * TWINT number they have no way to pay.
 */
describe("payout details", () => {
  const hint = {
    participantId: "amelie",
    currency: "EUR",
    methods: [
      { method: "twint", detail: "+41791234567" },
      { method: "revolut", detail: "@amelie" },
      { method: "cash", detail: "" },
    ],
    qr: null,
    qrMissing: null,
  };

  it("names every way the person being paid accepts money", () => {
    render({ payoutHints: [hint] });

    expect(screen.getByText("How to pay Amélie")).toBeInTheDocument();
    for (const label of ["TWINT", "Revolut", "Cash"]) {
      expect(
        screen.getByRole("button", { name: new RegExp(label) }),
      ).toBeInTheDocument();
    }
  });

  it("opens on the one its owner put first, and says that is why", () => {
    render({ payoutHints: [hint] });

    expect(screen.getByRole("button", { name: /TWINT/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByText("Preferred")).toBeInTheDocument();
    // Stored as `+41791234567`, and read here character by character against
    // the number in somebody's own contacts — so it is shown in its groups.
    expect(screen.getByText("+41 79 123 45 67")).toBeInTheDocument();
  });

  it("marks nothing preferred when there is only one", () => {
    render({ payoutHints: [{ ...hint, methods: [hint.methods[0]] }] });

    expect(screen.queryByText("Preferred")).toBeNull();
  });

  it("swaps the detail for the one the reader taps", async () => {
    const user = userEvent.setup();
    render({ payoutHints: [hint] });

    await user.click(screen.getByRole("button", { name: /Revolut/ }));

    expect(screen.getByText("@amelie")).toBeInTheDocument();
    expect(screen.queryByText("+41 79 123 45 67")).toBeNull();
  });

  it("offers to copy the detail rather than have it transcribed", () => {
    render({ payoutHints: [hint] });
    expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();
  });

  it("copies the number the account holds, not the one on screen", async () => {
    const user = userEvent.setup();
    render({ payoutHints: [hint] });

    await user.click(screen.getByRole("button", { name: "Copy" }));

    // The two are the same number, and the spacing is only for the eye. What
    // is pasted goes into somebody else's payee field, and those are readier
    // to take `+41791234567` than they are to take it in groups.
    expect(await navigator.clipboard.readText()).toBe("+41791234567");
  });

  it("says there is nothing to copy for cash, and names the sum", async () => {
    const user = userEvent.setup();
    render({ payoutHints: [hint] });

    await user.click(screen.getByRole("button", { name: /Cash/ }));

    expect(
      screen.getByText("Nothing to copy — hand them the €148.60."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Copy" })).toBeNull();
  });

  it("shows nothing on a row the reader is not the one paying", () => {
    // The reader is the one paying here, so a hint for *them* is a hint for
    // the wrong side of the row.
    render({ payoutHints: [{ ...hint, participantId: "seb" }] });
    expect(screen.queryByText(/How to pay/)).toBeNull();
  });

  it("shows nothing when the person has not said", () => {
    render({ payoutHints: [] });
    expect(screen.queryByText(/How to pay/)).toBeNull();
  });
});

/**
 * What the reader picked, carried into the drawer that records the payment.
 *
 * The screen already knows how they paid — they chose it a moment ago, on the
 * row they are about to tap — so the form should not open and ask again.
 */
describe("the method on the record link", () => {
  const hint = {
    participantId: "amelie",
    currency: "EUR",
    methods: [
      { method: "twint", detail: "+41791234567" },
      { method: "revolut", detail: "@amelie" },
    ],
    qr: null,
    qrMissing: null,
  };

  it("names the chip the row opened on", () => {
    render({ payoutHints: [hint] });

    expect(
      screen.getByRole("link", {
        name: "I paid Amélie, Record Seb's repayment to Amélie",
      }),
    ).toHaveAttribute("href", expect.stringContaining("settleVia=twint"));
  });

  it("follows the reader to another chip", async () => {
    const user = userEvent.setup();
    render({ payoutHints: [hint] });

    await user.click(screen.getByRole("button", { name: /Revolut/ }));

    expect(
      screen.getByRole("link", {
        name: "I paid Amélie, Record Seb's repayment to Amélie",
      }),
    ).toHaveAttribute("href", expect.stringContaining("settleVia=revolut"));
  });

  it("names none where the payee listed none", () => {
    render({ payoutHints: [] });

    expect(
      screen
        .getByRole("link", {
          name: "I paid Amélie, Record Seb's repayment to Amélie",
        })
        .getAttribute("href"),
    ).not.toContain("settleVia");
  });
});

/**
 * The payment code, which is behind a tap.
 *
 * A settle screen four QR codes tall is one nobody reads, so each row offers
 * its own and none of them opens by itself.
 */
describe("the payment code", () => {
  const withQr = {
    participantId: "amelie",
    currency: "EUR",
    methods: [{ method: "bank", detail: "CH9300762011623852957" }],
    qr: {
      standard: "swiss" as const,
      payload: ["SPC", "0200", "1", "CH9300762011623852957"].join("\n"),
    },
    qrMissing: null,
  };

  it("offers it without showing it", () => {
    render({ payoutHints: [withQr] });

    expect(
      screen.getByRole("button", { name: "Show QR code" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: "Scan to pay" })).toBeNull();
  });

  it("draws it when asked, and says which standard it is", async () => {
    const user = userEvent.setup();
    render({ payoutHints: [withQr] });

    await user.click(screen.getByRole("button", { name: "Show QR code" }));

    expect(
      screen.getByRole("img", { name: "Scan to pay" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Swiss QR-bill/)).toBeInTheDocument();
    expect(screen.getByText("€148.60 to Amélie")).toBeInTheDocument();
  });

  it("is built from the account, whichever chip the payee put first", async () => {
    // The order is the owner's preference and the code is a fact about their
    // bank: a TWINT-first list still has an IBAN a banking app can pay into,
    // and the code used to be built from whatever sat at the top of that list.
    const user = userEvent.setup();
    render({
      payoutHints: [
        {
          ...withQr,
          methods: [
            { method: "twint", detail: "+41791234567" },
            { method: "bank", detail: "CH9300762011623852957" },
          ],
        },
      ],
    });

    // Not under TWINT, which is where the row opens — a phone number is not
    // something a banking app scans.
    expect(screen.queryByRole("button", { name: "Show QR code" })).toBeNull();

    await user.click(screen.getByRole("button", { name: /Bank transfer/ }));

    expect(
      screen.getByRole("button", { name: "Show QR code" }),
    ).toBeInTheDocument();
  });

  it("offers nothing where no standard could carry the payment", () => {
    // A TWINT number is not something a banking app scans, and a Swiss account
    // with no address on file cannot have a code built for it at all.
    render({
      payoutHints: [
        {
          ...withQr,
          methods: [{ method: "twint", detail: "+41791234567" }],
          qr: null,
        },
      ],
    });
    expect(screen.queryByRole("button", { name: /QR code/ })).toBeNull();
  });

  it("belongs to one debt, not to one person", () => {
    // The same creditor in two currencies is two payments. Before the hint
    // carried a currency, both rows found the first hint and showed one
    // amount's code twice.
    render(
      {
        payoutHints: [
          withQr,
          { ...withQr, currency: "CHF", qr: null, qrMissing: "currency" },
        ],
      },
      [
        { currency: "EUR", yours: [transfer()], others: [] },
        {
          currency: "CHF",
          yours: [transfer({ currency: "CHF", minorUnits: "6200" })],
          others: [],
        },
      ],
    );

    // One row offers the code; the other says why it has none.
    expect(
      screen.getAllByRole("button", { name: "Show QR code" }),
    ).toHaveLength(1);
    expect(screen.getByText(/cannot carry CHF/)).toBeInTheDocument();
  });
});

/**
 * Opening the app the money actually moves in.
 *
 * Only where the provider publishes a link a payer can build — see
 * `modules/payouts/deep-links`, which is where the table and every absence
 * from it are argued. What matters at this level is that the button says
 * whether the sum travelled with it, because finding that out after the app
 * has opened is finding it out too late to have kept the number in mind.
 */
describe("opening the provider", () => {
  function showing(method: string, detail: string, currency = "EUR") {
    return [
      {
        payoutHints: [
          {
            participantId: "amelie",
            currency,
            methods: [{ method, detail }],
            qr: null,
            qrMissing: null,
          },
        ],
      },
      [{ currency, yours: [transfer({ currency })], others: [] }],
    ] as const;
  }

  it("opens PayPal on the sum, which its link can carry in any currency", () => {
    render(...showing("paypal", "paypal.me/amelie"));

    const open = screen.getByRole("link", { name: "Open PayPal" });
    expect(open).toHaveAttribute("href", "https://paypal.me/amelie/148.60EUR");
    expect(
      screen.getByText("Opens with €148.60 already filled in"),
    ).toBeVisible();
  });

  it("puts no PayPal button on a saved link that goes somewhere else", () => {
    // Saved before the field was held to PayPal's own hosts. A button reading
    // "Open PayPal" in front of a look-alike page is the thing to avoid, so
    // the detail is shown as text to copy and nothing names PayPal as its
    // destination.
    render(...showing("paypal", "paypa1.me/amelie"));

    expect(screen.queryByRole("link", { name: /^Open/ })).toBeNull();
    expect(screen.getByText("paypa1.me/amelie")).toBeVisible();
    expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();
  });

  it("opens Revolut on the person, and says the amount is still to type", () => {
    render(...showing("revolut", "@amelie"));

    expect(screen.getByRole("link", { name: "Open Revolut" })).toHaveAttribute(
      "href",
      "https://revolut.me/amelie",
    );
    expect(
      screen.getByText("Opens on their account — you type the amount"),
    ).toBeVisible();
  });

  it("will not write a euro figure into Venmo's dollar field", () => {
    // The single worst thing this feature could do: a payment that is wrong by
    // a third and looks entirely correct while it happens.
    render(...showing("venmo", "@amelie", "EUR"));

    const open = screen.getByRole("link", { name: "Open Venmo" });
    expect(open.getAttribute("href")).not.toContain("amount");
    expect(
      screen.getByText("Opens on their account — you type the amount"),
    ).toBeVisible();
  });

  it("offers nothing where the provider publishes no link a payer can build", () => {
    // TWINT mints paylinks against a merchant registration, so a phone number
    // buys you nothing. The number is still there to copy.
    render(...showing("twint", "+41791234567"));

    expect(screen.queryByRole("link", { name: /^Open/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();
  });

  it("keeps a custom scheme off a browser that could not answer it", () => {
    // `upi://` does nothing at all without the app, and the default stub
    // reports the pointer of a desktop. A dead button is exactly what this
    // feature exists to avoid.
    render(...showing("upi", "amelie@okhdfcbank", "INR"));

    expect(screen.queryByRole("link", { name: /^Open/ })).toBeNull();
  });

  it("offers it on a phone, where an app is there to take it", () => {
    // The other half, and the half worth having: a coarse pointer with real
    // touch points is a phone, and every Indian payment app registers this
    // intent — so the payer picks their own rather than being sent to one.
    withPhonePointer(() => {
      render(...showing("upi", "amelie@okhdfcbank", "INR"));
    });

    expect(screen.getByRole("link", { name: "Open UPI" })).toHaveAttribute(
      "href",
      expect.stringContaining("upi://pay?pa=amelie%40okhdfcbank"),
    );
    expect(
      screen.getByText("Opens with ₹148.60 already filled in"),
    ).toBeVisible();
  });
});

/**
 * A phone, for as long as the callback runs.
 *
 * The shared setup stubs `matchMedia` to answer false to everything, which is
 * a desktop — right for almost every test here and wrong for the one that has
 * to see the other branch.
 */
function withPhonePointer(body: () => void): void {
  const media = window.matchMedia;
  const touch = Object.getOwnPropertyDescriptor(navigator, "maxTouchPoints");

  window.matchMedia = ((query: string) => ({
    matches: query.includes("pointer: coarse"),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  Object.defineProperty(navigator, "maxTouchPoints", {
    value: 5,
    configurable: true,
  });

  try {
    body();
  } finally {
    window.matchMedia = media;
    if (touch) Object.defineProperty(navigator, "maxTouchPoints", touch);
  }
}

/**
 * Why there is no code, on the rows that have none.
 *
 * The reasons are told to somebody who was expecting a code and did not get
 * one. None of them is their mistake, and only the ones with an answer are
 * said out loud — the server sends null for the rest rather than a sentence
 * whose reply is "nothing".
 */
describe("when there is no payment code", () => {
  const noQr = {
    participantId: "amelie",
    currency: "EUR",
    methods: [{ method: "bank", detail: "CH9300762011623852957" }],
    qr: null,
  };

  it("names the address the QR-bill standard is missing", () => {
    render({ payoutHints: [{ ...noQr, qrMissing: "addressMissing" }] });

    expect(screen.getByText(/Amélie has a Swiss account/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /QR code/ })).toBeNull();
  });

  it("explains a QR-IBAN in terms of the bank rather than the format", () => {
    render({ payoutHints: [{ ...noQr, qrMissing: "qrIban" }] });

    expect(screen.getByText(/invoice references/)).toBeInTheDocument();
  });

  it("names the currency no standard carries", () => {
    render({ payoutHints: [{ ...noQr, qrMissing: "currency" }] });

    expect(screen.getByText(/cannot carry EUR/)).toBeInTheDocument();
  });

  it("says nothing at all when the reason is not one to act on", () => {
    // A TWINT number has no code and needs no explanation: nobody expected a
    // banking app to scan a phone number.
    render({
      payoutHints: [
        {
          ...noQr,
          methods: [{ method: "twint", detail: "+41791234567" }],
          qrMissing: null,
        },
      ],
    });

    expect(screen.queryByText(/Swiss account/)).toBeNull();
    expect(screen.queryByText(/cannot carry/)).toBeNull();
  });

  it("keeps the reason under the account it is about", async () => {
    // "No address on file" answers a question about the bank transfer. Under
    // the TWINT chip it is a sentence about something the reader is not
    // looking at.
    const user = userEvent.setup();
    render({
      payoutHints: [
        {
          ...noQr,
          methods: [
            { method: "bank", detail: "CH9300762011623852957" },
            { method: "twint", detail: "+41791234567" },
          ],
          qrMissing: "addressMissing",
        },
      ],
    });

    expect(screen.getByText(/Swiss account/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /TWINT/ }));

    expect(screen.queryByText(/Swiss account/)).toBeNull();
  });

  it("still gives the detail to copy", () => {
    render({ payoutHints: [{ ...noQr, qrMissing: "addressMissing" }] });

    expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();
  });
});

/**
 * A repayment the plan has no row for — cash handed to somebody owed nothing —
 * still has to be recordable from here. On a desk the header offers it, into
 * the entry dialog's Repayment tab with nobody picked.
 */
describe("recording a repayment the plan does not list", () => {
  it("opens the entry form on the Repayment tab, with nobody named", () => {
    render();

    expect(
      screen.getByRole("link", { name: "Record a repayment" }),
    ).toHaveAttribute("href", "/groups/g1/expenses/new#type=settle");
  });

  it("leaves a settled group's screen with nothing to press", () => {
    render({ transferCount: 0, lastSettled: [] }, []);

    expect(
      screen.queryByRole("link", { name: "Record a repayment" }),
    ).toBeNull();
  });
});

describe("a guest's way to say how to be paid back", () => {
  const owed = [
    {
      currency: "EUR",
      yours: [
        transfer({
          fromParticipantId: "ravi",
          fromName: "Ravi",
          toParticipantId: "seb",
          toName: "Seb",
          fromIsSelf: false,
          toIsSelf: true,
        }),
      ],
      others: [],
    },
  ];

  it("is offered when somebody owes them", () => {
    render({ ownPayoutsHref: "/groups/g1/payouts" }, owed);
    expect(screen.getByRole("link", { name: /Get paid back/ })).toHaveAttribute(
      "href",
      "/groups/g1/payouts",
    );
  });

  it("is not there for a guest who only owes, nor for an account", () => {
    const { unmount } = render({ ownPayoutsHref: "/groups/g1/payouts" });
    expect(screen.queryByRole("link", { name: /Get paid back/ })).toBeNull();
    unmount();
    render({}, owed);
    expect(screen.queryByRole("link", { name: /Get paid back/ })).toBeNull();
  });
});
