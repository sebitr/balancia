import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { markSaved } from "@/components/entries/just-saved";
import { leaveRow } from "@/components/motion/row-motion";
import {
  fitBandsToHeight,
  groupByDay,
  Transactions,
  type BandView,
  type EntryKind,
  type RowView,
} from "./transactions";
import { EXPENSE_CATEGORY_IDS } from "@/modules/categorization";
import { sortableByAmount } from "./list-filter";

/**
 * The spine, the kind chips and the search are the filters, so these tests
 * drive them the way a finger does and read the list back.
 *
 * `useSearchParams` is backed by the real URL rather than by a stand-in
 * setState: the component's only way to record a selection is
 * `history.replaceState`, and a mock that skipped that would test a code path
 * the browser never runs.
 */
const listeners = new Set<() => void>();

vi.mock("next/navigation", () => ({
  useSearchParams: () =>
    new URLSearchParams(
      useSyncExternalStore(
        (notify: () => void) => {
          listeners.add(notify);
          return () => listeners.delete(notify);
        },
        () => window.location.search,
        () => "",
      ),
    ),
  // Every row is wrapped in `SwipeToDelete`, which refreshes the list after a
  // deletion. Nothing in this file swipes, so the stub is only here to let the
  // rows render — the gesture and what follows it are `swipe-to-delete`'s own.
  useRouter: () => ({ refresh: vi.fn() }),
}));

const replaceState = window.history.replaceState.bind(window.history);
window.history.replaceState = (
  ...args: Parameters<History["replaceState"]>
) => {
  replaceState(...args);
  for (const notify of listeners) notify();
};

/** Every band's key is its lead category, as the server builds them. */
const BANDS: BandView[] = [
  {
    key: "lodging",
    categories: ["lodging"],
    total: "150000",
    share: 786,
    rank: 1,
  },
  {
    key: "restaurants",
    categories: ["restaurants"],
    total: "11010",
    share: 58,
    rank: 2,
  },
  { key: "other", categories: ["other"], total: "9500", share: 50, rank: 3 },
  {
    key: "groceries",
    categories: ["groceries"],
    total: "8675",
    share: 45,
    rank: 4,
  },
  {
    key: "shopping",
    categories: ["shopping"],
    total: "5485",
    share: 29,
    rank: 5,
  },
  {
    key: "home",
    categories: ["home"],
    total: "3990",
    share: 21,
    rank: 1,
  },
  {
    key: "transport",
    categories: ["transport"],
    total: "2250",
    share: 12,
    rank: 2,
  },
];

describe("fitBandsToHeight", () => {
  it("shows more categories on a tall spine and groups them on a short one", () => {
    expect(fitBandsToHeight(BANDS, 600)).toHaveLength(7);

    const short = fitBandsToHeight(BANDS, 297);
    expect(short).toHaveLength(4);
    expect(short[3].categories).toEqual([
      "groceries",
      "shopping",
      "home",
      "transport",
    ]);
    expect(short[3].total).toBe("20400");
  });
});

function row(overrides: Partial<RowView> = {}): RowView {
  return {
    kind: "expense",
    id: "e1",
    date: "2026-08-13",
    title: "Something",
    amount: "2500",
    currency: "EUR",
    note: null,
    category: "other",
    subcategory: null,
    position: "1250",
    revenue: false,
    recurring: false,
    payers: ["seb"],
    people: ["seb"],
    foreign: false,
    receipt: false,
    receipts: 0,
    payerNames: ["Seb"],
    split: { method: "equal", sharers: ["seb"] },
    method: null,
    ...overrides,
  };
}

/**
 * Everything the sheet needs that the list itself does not.
 *
 * The screen gathers these on the server; a test that only drives the spine or
 * the search field still has to hand them over, so they are one object with
 * sane defaults rather than five arguments at every call site.
 */
function sheetProps(rows: readonly RowView[] = ROWS) {
  const counts: Record<string, number> = {};
  for (const entry of rows) {
    if (entry.category)
      counts[entry.category] = (counts[entry.category] ?? 0) + 1;
  }
  return {
    members: [
      { id: "seb", displayName: "Seb" },
      { id: "padi", displayName: "Padi" },
    ],
    used: EXPENSE_CATEGORY_IDS.filter(
      (category) => counts[category] !== undefined,
    ),
    counts,
    // Measured over the whole group on the server; here the rows are it.
    byAmount: sortableByAmount(rows),
    firstDate: "2019-07-02",
    today: "2026-08-14",
  };
}

const ROWS: RowView[] = [
  row({
    id: "airbnb",
    title: "airbnb",
    category: "lodging",
    amount: "150000",
    position: "-75000",
  }),
  row({
    id: "glace",
    title: "Glace",
    category: "restaurants",
    amount: "1450",
    position: "725",
  }),
  row({
    id: "migros",
    title: "Migros",
    category: "groceries",
    amount: "8675",
    position: "4338",
  }),
  row({
    id: "uber",
    title: "Uber",
    category: "transport",
    amount: "2250",
    position: "-1125",
  }),
  row({
    id: "internet",
    title: "Internet",
    category: "home",
    amount: "3990",
    position: "-1995",
    recurring: true,
  }),
  row({
    id: "refund",
    title: "Airbnb refund",
    category: "lodging",
    amount: "12000",
    position: "6000",
    revenue: true,
  }),
  // The reader, Seb, paid this one: the server titles it from their side and
  // signs its position by which way the money went — out, so negative.
  row({
    kind: "settlement",
    id: "s1",
    title: "You paid Padi back",
    category: null,
    amount: "74000",
    position: "-74000",
    date: "2026-08-12",
  }),
];

/**
 * The chips the server would have offered for a group holding exactly `rows`.
 *
 * The real page counts these over the whole group rather than over the page it
 * is rendering, so the component is told rather than left to work it out. Here
 * the rows *are* the whole group.
 */
function kindsOf(rows: readonly RowView[]): EntryKind[] {
  return KINDS.filter((kind) =>
    rows.some((row) =>
      row.kind === "settlement"
        ? kind === "settlement"
        : kind === (row.revenue ? "revenue" : "expense"),
    ),
  );
}

const KINDS = ["expense", "revenue", "settlement"] as const;

function renderList(
  rows: readonly RowView[] = ROWS,
  search = "",
  cursor: string | null = null,
) {
  window.history.replaceState(null, "", `/groups/g1/expenses${search}`);
  return renderWithIntl(
    <Transactions
      groupId="g1"
      eyebrow={<h1>Transactions</h1>}
      bands={BANDS}
      kinds={kindsOf(rows)}
      rows={rows}
      cursor={cursor}
      {...sheetProps(rows)}
    />,
  );
}

/**
 * A band's name carries the words it prints, share included, so the pattern
 * allows for the figure after the category.
 */
const bandName = (lead: string, name: string) =>
  new RegExp(`^${lead} ${name.replace("+", "\\+")} [\\d.]+%$`);

const band = (name: string) =>
  screen.getByRole("button", { name: bandName("Show only", name) });

/** The same band once it is on: it names the press that would let go. */
const pressedBand = (name: string) =>
  screen.getByRole("button", { name: bandName("Stop filtering by", name) });

/** A kind chip, named by the label it wears. */
const kind = (name: string) => screen.getByRole("button", { name });

describe("Transactions", () => {
  it("opens on everything, with nothing above the list summarising it", () => {
    renderList();

    expect(screen.getAllByRole("listitem")).toHaveLength(ROWS.length);
    // No headline total and no count of what it covers: the list is the
    // answer, and a figure over it was only ever a second telling.
    expect(screen.queryByText("spent")).not.toBeInTheDocument();
    expect(screen.queryByText(/7 categories/)).not.toBeInTheDocument();
  });

  it("marks the entry that was just saved, and no other", () => {
    markSaved(ROWS[1]!.id);
    renderList();

    const marked = screen
      .getAllByRole("listitem")
      .filter((item) => item.hasAttribute("data-saved"));
    expect(marked).toHaveLength(1);
    expect(marked[0]).toHaveTextContent(ROWS[1]!.title);
  });

  describe("a row that comes or goes", () => {
    const flights: (string | undefined)[] = [];
    beforeEach(() => {
      flights.length = 0;
      HTMLElement.prototype.animate = function (this: HTMLElement) {
        flights.push(this.dataset.rowId ?? this.dataset.rowGroup);
        return { cancel: () => {} } as unknown as Animation;
      } as typeof HTMLElement.prototype.animate;
    });
    afterEach(() => {
      Reflect.deleteProperty(HTMLElement.prototype, "animate");
    });

    it("is the one being deleted, or its day when it is alone there", () => {
      renderList();
      leaveRow("glace");
      // The one repayment, on a day of its own.
      leaveRow("s1");
      expect(flights).toEqual(["glace", "2026-08-12"]);
    });

    it("is never one a filter took away, or brought back", async () => {
      const user = userEvent.setup();
      renderList();
      await user.click(band("Lodging"));
      expect(screen.queryByText("Migros")).not.toBeInTheDocument();
      markSaved("migros");
      await user.click(pressedBand("Lodging"));
      expect(screen.getByText("Migros")).toBeVisible();
      expect(flights).toEqual([]);
    });
  });

  it("narrows to one category when its band is tapped", async () => {
    const user = userEvent.setup();
    renderList();

    await user.click(band("Lodging"));

    expect(screen.getByText("airbnb")).toBeVisible();
    expect(screen.queryByText("Migros")).not.toBeInTheDocument();
    // Pressed, and now offering the way back out — the band is both.
    expect(pressedBand("Lodging")).toHaveAttribute("aria-pressed", "true");
  });

  it("holds several bands at once, showing the union of them", async () => {
    const user = userEvent.setup();
    renderList();

    await user.click(band("Lodging"));
    await user.click(band("Groceries"));

    expect(screen.getByText("airbnb")).toBeVisible();
    expect(screen.getByText("Migros")).toBeVisible();
    expect(screen.queryByText("Uber")).not.toBeInTheDocument();
  });

  it("records the selection in the URL, so the screen can be linked to", async () => {
    const user = userEvent.setup();
    renderList();

    await user.click(band("Lodging"));
    await user.click(band("Groceries"));

    expect(window.location.search).toBe("?cat=lodging&cat=groceries");
  });

  it("groups the categories that do not fit behind one band", async () => {
    const user = userEvent.setup();
    renderList();

    // Home and Transport share the sixth band, so it filters to both.
    await user.click(band("Home +1"));

    expect(screen.getByText("Internet")).toBeVisible();
    expect(screen.getByText("Uber")).toBeVisible();
    expect(screen.queryByText("airbnb")).not.toBeInTheDocument();
    expect(window.location.search).toBe("?cat=home&cat=transport");
  });

  it("takes a band back off by pressing it again", async () => {
    const user = userEvent.setup();
    renderList();

    await user.click(band("Lodging"));
    // The band is the whole control: pressed it filters, pressed again it
    // says so, and lets go.
    await user.click(pressedBand("Lodging"));

    expect(screen.getAllByRole("listitem")).toHaveLength(ROWS.length);
    expect(window.location.search).toBe("");
  });

  it("combines the search with the bands rather than replacing them", async () => {
    const user = userEvent.setup();
    renderList();

    await user.click(band("Lodging"));
    await user.type(screen.getByRole("searchbox"), "refund");

    expect(screen.getByText("Airbnb refund")).toBeVisible();
    expect(screen.queryByText("airbnb")).not.toBeInTheDocument();
  });

  it("keeps what is being typed when a chip is pressed before the list has it", async () => {
    const user = userEvent.setup();
    renderList();

    // The address has the letter and the list has not been told: where a slow
    // phone is while the rows are still being drawn.
    replaceState(null, "", "/groups/g1/expenses?q=airbnb");
    await user.click(band("Lodging"));

    const params = new URLSearchParams(window.location.search);
    expect(params.get("q")).toBe("airbnb");
    expect(params.get("cat")).toBe("lodging");
  });

  it("says so when nothing matches, instead of showing an empty column", async () => {
    const user = userEvent.setup();
    renderList();

    await user.type(screen.getByRole("searchbox"), "zzz");

    expect(screen.getByText("No transaction matches that")).toBeVisible();
    expect(
      screen.getByText("Try a shorter word, or loosen the filters."),
    ).toBeVisible();
  });

  /**
   * The reader's own effect, in words a sighted reader can see. It used to be
   * "+ €12.50" and "− €12.50" with the word kept for a screen reader, so the
   * colour and a sign were doing the explaining.
   */
  it("says what each row left the reader holding, in words", () => {
    renderList([
      row({ id: "back", title: "Back", position: "1250" }),
      row({ id: "owed", title: "Owed", position: "-1250", payers: ["padi"] }),
    ]);

    const back = within(screen.getByText("Back").closest("li")!);
    const owed = within(screen.getByText("Owed").closest("li")!);
    expect(back.getByText("You get back €12.50")).toBeVisible();
    expect(owed.getByText("Your share €12.50")).toBeVisible();
    expect(back.getByText("You get back €12.50")).toHaveClass(
      "text-positive-ink",
    );
  });

  /**
   * One expense somebody else paid is not a debt: the group may well be
   * settled. So it is never worded or coloured as one — red is for balances.
   */
  describe("a row that left the reader short", () => {
    function read(overrides: Partial<RowView>) {
      window.history.replaceState(null, "", "/groups/g1/expenses");
      const rows = [row({ title: "Short", position: "-1250", ...overrides })];
      renderWithIntl(
        <Transactions
          groupId="g1"
          eyebrow={<h1>Transactions</h1>}
          bands={null}
          kinds={kindsOf(rows)}
          rows={rows}
          cursor={null}
          self="seb"
          {...sheetProps(rows)}
        />,
      );
      return within(screen.getByText("Short").closest("li")!);
    }

    it.each([
      ["somebody else paid", { payers: ["padi"] }, "Your share €12.50"],
      ["the reader paid part", { payers: ["padi", "seb"] }, "You owe €12.50"],
      ["the reader paid, and owes more", {}, "You owe €12.50"],
      [
        "the reader collected income",
        { revenue: true, payers: ["seb"] },
        "You owe €12.50",
      ],
      [
        "somebody else collected income",
        { revenue: true, payers: ["padi"] },
        "You owe €12.50",
      ],
    ])("is neutral when %s", (_, overrides, words) => {
      const item = read(overrides);
      expect(item.getByText(words)).toHaveClass("text-neutral-balance-ink");
    });
  });

  it("drops the sign once the words say which way it goes", () => {
    renderList([
      row({ id: "back", title: "Back", position: "1250" }),
      row({ id: "owed", title: "Owed", position: "-1250" }),
    ]);

    for (const title of ["Back", "Owed"]) {
      const item = screen.getByText(title).closest("li")!;
      expect(item).not.toHaveTextContent("+");
      expect(item).not.toHaveTextContent("−");
    }
  });

  it("says a share that came out even, rather than printing a zero", () => {
    renderList([
      row({ id: "even", title: "Even", position: "0" }),
      row({
        id: "deposit",
        title: "Deposit returned",
        position: "0",
        revenue: true,
      }),
    ]);

    expect(
      within(screen.getByText("Even").closest("li")!).getByText(
        "You paid your share",
      ),
    ).toBeVisible();
    expect(
      within(screen.getByText("Deposit returned").closest("li")!).getByText(
        "You received your share",
      ),
    ).toBeVisible();
  });

  it("says nothing under a row the reader is not in", () => {
    renderList([row({ id: "theirs", title: "Theirs", position: null })]);

    expect(screen.getByText("Theirs").closest("li")).not.toHaveTextContent(
      /You /,
    );
  });

  it("opens a settlement on its own detail screen", () => {
    renderList();

    const settlement = screen.getByText("You paid Padi back").closest("li");
    expect(settlement).not.toBeNull();
    // Not the edit drawer: the row cannot say whether the repayment finished
    // the job, and the screen behind it is where that is answered.
    expect(within(settlement!).getByRole("link")).toHaveAttribute(
      "href",
      "/groups/g1/settlements/s1",
    );
  });

  /**
   * A repayment the reader received used to print "− €30.00", because a
   * repayment is drawn neutral and the neutral tone signs with a minus. It
   * says which way the money went instead, and stays neutral: a repayment
   * closes a position rather than opening one.
   */
  it("says which way a repayment went for the reader", () => {
    renderList([
      row({
        kind: "settlement",
        id: "paid",
        title: "You paid Padi back",
        category: null,
        amount: "3000",
        position: "-3000",
      }),
      row({
        kind: "settlement",
        id: "received",
        title: "Padi paid you back",
        category: null,
        amount: "3000",
        position: "3000",
        payers: ["padi"],
      }),
    ]);

    const paid = within(screen.getByText("You paid Padi back").closest("li")!);
    const received = within(
      screen.getByText("Padi paid you back").closest("li")!,
    );
    expect(paid.getByText("You paid €30.00")).toHaveClass(
      "text-neutral-balance-ink",
    );
    expect(received.getByText("You received €30.00")).toHaveClass(
      "text-neutral-balance-ink",
    );
    expect(received.queryByText(/−/)).toBeNull();
  });

  it("writes the words in French as whole sentences", () => {
    window.history.replaceState(null, "", "/groups/g1/expenses");
    renderWithIntl(
      <Transactions
        groupId="g1"
        eyebrow={<h1>Transactions</h1>}
        bands={BANDS}
        kinds={["expense"]}
        rows={[
          row({ id: "back", title: "Back", position: "1250" }),
          row({ id: "owed", title: "Owed", position: "-1250" }),
        ]}
        cursor={null}
        {...sheetProps()}
      />,
      { locale: "fr" },
    );

    // The figure follows the reader's own notation, which a test without
    // that provider leaves at its default; the words are what is French.
    expect(screen.getByText("Tu récupères €12.50")).toBeVisible();
    expect(screen.getByText("Ta part €12.50")).toBeVisible();
  });

  it("says what a repayment was for, beside the date", () => {
    renderList([
      row({
        kind: "settlement",
        id: "s1",
        title: "Seb paid Padi",
        category: null,
        note: "Bus tickets",
      }),
    ]);

    // The names lead, because they are the fact; the words go after the date
    // rather than in place of them.
    expect(screen.getByText(/\u00b7 Bus tickets$/)).toBeVisible();
  });

  it("leaves the line to the date when nobody said what it was for", () => {
    renderList([
      row({
        kind: "settlement",
        id: "s1",
        title: "Seb paid Padi",
        category: null,
      }),
    ]);

    expect(screen.queryByText(/\u00b7/)).not.toBeInTheDocument();
  });

  it("searches what a repayment was for, not only the two names", async () => {
    const user = userEvent.setup();
    renderList([
      row({
        kind: "settlement",
        id: "s1",
        title: "Seb paid Padi",
        category: null,
        note: "Bus tickets",
      }),
      row({ id: "migros", title: "Migros", category: "groceries" }),
    ]);

    await user.type(screen.getByRole("searchbox"), "bus");

    expect(screen.getByText("Seb paid Padi")).toBeVisible();
    expect(screen.queryByText("Migros")).not.toBeInTheDocument();
  });

  it("links every expense to its detail", () => {
    renderList();

    expect(screen.getByRole("link", { name: /Migros/ })).toHaveAttribute(
      "href",
      "/groups/g1/expenses/migros",
    );
  });

  it("prints a share on every band, to a tenth where that is the difference", () => {
    renderList();

    expect(within(band("Lodging")).getByText("79%")).toBeInTheDocument();
    expect(within(band("Restaurants")).getByText("5.8%")).toBeInTheDocument();
  });

  it("holds several kinds at once rather than swapping between them", async () => {
    const user = userEvent.setup();
    renderList();

    await user.click(kind("Expenses"));
    await user.click(kind("Repayments"));

    expect(kind("Expenses")).toHaveAttribute("aria-pressed", "true");
    expect(kind("Repayments")).toHaveAttribute("aria-pressed", "true");
    // Spending and the repayment stand together; the revenue row is the one
    // left out, which is what proves the pair filters rather than clears.
    expect(screen.getByText("You paid Padi back")).toBeVisible();
    expect(screen.getByText("airbnb")).toBeVisible();
    expect(screen.queryByText("Airbnb refund")).not.toBeInTheDocument();
    expect(window.location.search).toBe("?kind=expense&kind=settlement");
  });

  it("returns to everything when the last kind is switched back off", async () => {
    const user = userEvent.setup();
    renderList();

    await user.click(kind("Income"));
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByText("Airbnb refund")).toBeVisible();

    await user.click(kind("Income"));
    expect(screen.getAllByRole("listitem")).toHaveLength(ROWS.length);
    expect(window.location.search).toBe("");
  });

  it("narrows with the bands rather than fighting them", async () => {
    const user = userEvent.setup();
    renderList();

    await user.click(kind("Expenses"));
    await user.click(band("Lodging"));

    // Lodging holds two rows, and one of them is the refund — so the pair of
    // filters has to intersect to leave one.
    expect(screen.getByText("airbnb")).toBeVisible();
    expect(screen.queryByText("Airbnb refund")).not.toBeInTheDocument();
  });

  it("drops the chip for a kind the group has never recorded", () => {
    renderList(ROWS.filter((row) => !row.revenue));

    expect(kind("Expenses")).toBeInTheDocument();
    expect(kind("Repayments")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Income" }),
    ).not.toBeInTheDocument();
  });

  it("shows no row at all when only one kind was ever recorded", () => {
    const spending = ROWS.filter(
      (row) => row.kind === "expense" && !row.revenue,
    );
    renderList(spending);

    expect(
      screen.queryByRole("group", { name: "Filter by kind" }),
    ).not.toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(spending.length);
  });

  it("ignores a kind in the URL that this group cannot show", () => {
    const withoutRevenue = ROWS.filter((row) => !row.revenue);
    renderList(withoutRevenue, "?kind=revenue");

    // A link built in a group that had revenue must not empty this one.
    expect(screen.getAllByRole("listitem")).toHaveLength(withoutRevenue.length);
  });
});

/**
 * The way to the recurring expenses, beside the kind chips. They used to be
 * two levels down, behind a shortcut at the foot of group settings.
 */
describe("Transactions, and the recurring expenses", () => {
  function renderWith(
    repeating: { running: number } | null,
    rows: readonly RowView[] = ROWS,
    locale?: "fr",
  ) {
    window.history.replaceState(null, "", "/groups/g1/expenses");
    return renderWithIntl(
      <Transactions
        groupId="g1"
        eyebrow={<h1>Transactions</h1>}
        bands={BANDS}
        kinds={kindsOf(rows)}
        rows={rows}
        cursor={null}
        repeating={repeating}
        {...sheetProps(rows)}
      />,
      locale ? { locale } : undefined,
    );
  }

  it("leads to them, counting the ones running", () => {
    renderWith({ running: 2 });

    const link = screen.getByRole("link", { name: /Recurring · 2/ });
    expect(link).toHaveAttribute("href", "/groups/g1/recurring");
    // It goes somewhere: it is not one of the chips that filter the list.
    expect(link).not.toHaveAttribute("aria-pressed");
    expect(
      within(screen.getByRole("group", { name: "Filter by kind" })).queryByRole(
        "link",
      ),
    ).not.toBeInTheDocument();
  });

  it("drops the number when every one of them is paused", () => {
    renderWith({ running: 0 });

    expect(screen.getByRole("link", { name: "Recurring" })).toHaveAttribute(
      "href",
      "/groups/g1/recurring",
    );
  });

  it("is not there for a group with none", () => {
    renderWith(null);

    expect(
      screen.queryByRole("link", { name: /^Recurring/ }),
    ).not.toBeInTheDocument();
  });

  /** A group of expenses only has no chips, and still has its rent. */
  it("stands on its own when there are no chips beside it", () => {
    renderWith({ running: 1 }, [row({ id: "e1", title: "Rent" })]);

    expect(
      screen.queryByRole("group", { name: "Filter by kind" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /Recurring · 1/ }),
    ).toBeInTheDocument();
  });

  it("says it in French", () => {
    renderWith({ running: 2 }, ROWS, "fr");

    expect(
      screen.getByRole("link", { name: /Récurrentes · 2/ }),
    ).toBeInTheDocument();
  });
});

describe("Transactions without a single currency", () => {
  it("drops the spine without explaining itself above the list", () => {
    window.history.replaceState(null, "", "/groups/g1/expenses");
    renderWithIntl(
      <Transactions
        groupId="g1"
        eyebrow={<h1>Transactions</h1>}
        bands={null}
        kinds={kindsOf(ROWS)}
        rows={ROWS}
        cursor={null}
        {...sheetProps()}
      />,
    );

    // The list starts at the top: no standing note about exchange rates
    // between the screen's name and the transactions themselves.
    expect(screen.queryByText(/spread needs one currency/)).toBeNull();
    expect(
      screen.queryByRole("group", { name: "Spending by category" }),
    ).not.toBeInTheDocument();
    // What does not need a rate to work is still here.
    expect(
      screen.getByRole("group", { name: "Filter by kind" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("searchbox")).toBeVisible();
  });
});

/**
 * The list reads itself a page at a time, and jsdom has no scrolling and no
 * IntersectionObserver — so the observer is replaced with one these tests can
 * fire by hand, which is the same event a thumb reaching the bottom produces.
 */
interface Watcher {
  readonly callback: IntersectionObserverCallback;
  target: Element | null;
}

const watchers = new Set<Watcher>();

class StubObserver implements IntersectionObserver {
  readonly root = null;
  readonly rootMargin = "";
  readonly scrollMargin = "";
  readonly thresholds: readonly number[] = [];
  private readonly watcher: Watcher;

  constructor(callback: IntersectionObserverCallback) {
    this.watcher = { callback, target: null };
  }

  observe(target: Element) {
    this.watcher.target = target;
    watchers.add(this.watcher);
  }

  unobserve() {
    watchers.delete(this.watcher);
  }

  disconnect() {
    watchers.delete(this.watcher);
  }

  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
}

/** The reader arrives at the bottom of what has been loaded so far. */
async function reachBottom() {
  await act(async () => {
    for (const watcher of watchers) {
      watcher.callback(
        [
          {
            isIntersecting: true,
            target: watcher.target,
          } as IntersectionObserverEntry,
        ],
        {} as IntersectionObserver,
      );
    }
  });
}

function page(rows: RowView[], cursor: string | null = null) {
  return { ok: true, json: async () => ({ rows, cursor }) } as Response;
}

const OLDER = row({
  id: "hotel",
  title: "Hôtel du Lac",
  date: "2019-07-02",
  category: "lodging",
});

describe("Transactions beyond the first page", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    watchers.clear();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("IntersectionObserver", StubObserver);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads the next page when the reader reaches the bottom", async () => {
    fetchMock.mockResolvedValue(page([OLDER]));
    const cursor = "2026-08-12|2026-08-12T09:00:00.000000Z|s1";
    renderList(ROWS, "", cursor);

    // Nothing is fetched for a reader who has not got there yet.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByText("Hôtel du Lac")).toBeNull();

    await reachBottom();

    expect(await screen.findByText("Hôtel du Lac")).toBeVisible();
    // The rows already on screen stay where they were: this is one list
    // continuing, not a page being replaced.
    expect(screen.getByText("airbnb")).toBeVisible();

    const asked = new URL(fetchMock.mock.calls[0][0] as string, "http://test");
    expect(asked.pathname).toBe("/api/groups/g1/transactions");
    expect(asked.searchParams.get("cursor")).toBe(cursor);
  });

  it("asks for nothing once the list has ended", async () => {
    fetchMock.mockResolvedValue(page([OLDER]));
    renderList(ROWS, "", null);

    await reachBottom();

    expect(fetchMock).not.toHaveBeenCalled();
  });

  /** Every request the list made, as the URL it asked for. */
  const asked = () =>
    fetchMock.mock.calls.map(
      ([url]) => new URL(url as string, "http://test").searchParams,
    );

  it("asks the server for a page of matches as soon as a filter is on", async () => {
    fetchMock.mockResolvedValue(page([OLDER], "next-page"));
    renderList(ROWS, "", "2026-08-12|2026-08-12T09:00:00.000000Z|s1");

    // Pasted, never scrolled: a search that only knew the rows already on
    // screen would answer "nothing matches" about a hotel it has not read yet.
    await userEvent.click(screen.getByRole("searchbox"));
    await userEvent.paste("hôtel");

    expect(await screen.findByText("Hôtel du Lac")).toBeVisible();
    // One request, carrying the filter, from the top, at the server's own
    // page size. It used to be a 500-row page, and another, and another,
    // until the group's whole history was on the phone.
    expect(asked()).toHaveLength(1);
    const [search] = asked();
    expect(search.get("q")).toBe("hôtel");
    expect(search.has("cursor")).toBe(false);
    expect(search.has("limit")).toBe(false);
  });

  it("reads further matches a page at a time, as the reader reaches them", async () => {
    fetchMock.mockResolvedValue(page([OLDER], "next-page"));
    renderList(
      ROWS,
      "?q=h%C3%B4tel",
      "2026-08-12|2026-08-12T09:00:00.000000Z|s1",
    );
    await screen.findByText("Hôtel du Lac");

    // More matches exist, and nothing asks for them until they are needed.
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockResolvedValue(
      page([row({ id: "hotel2", title: "Hôtel de la Gare" })]),
    );
    await reachBottom();

    expect(await screen.findByText("Hôtel de la Gare")).toBeVisible();
    const next = asked()[1];
    expect(next.get("cursor")).toBe("next-page");
    // The next page of the same search, not the next page of everything.
    expect(next.get("q")).toBe("hôtel");
    expect(next.has("limit")).toBe(false);
  });

  it("filters the rows in hand without asking, when they are the whole group", async () => {
    renderList(ROWS, "", null);

    await userEvent.type(screen.getByRole("searchbox"), "airbnb");

    expect(screen.getByText("Airbnb refund")).toBeVisible();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows the matches it already holds while the server looks further", async () => {
    // Never answers: the server is still looking.
    fetchMock.mockReturnValue(new Promise(() => {}));
    renderList(ROWS, "", "2026-08-12|2026-08-12T09:00:00.000000Z|s1");

    await userEvent.click(screen.getByRole("searchbox"));
    await userEvent.paste("airbnb");

    // Newest first, the matches among the newest rows are the start of the
    // answer whatever else the server finds, so they are not held back.
    expect(screen.getByText("airbnb")).toBeVisible();
    expect(screen.getByText("Airbnb refund")).toBeVisible();
    expect(screen.queryByText("Migros")).toBeNull();
    expect(
      screen.getByText("Searching earlier transactions…"),
    ).toBeInTheDocument();
  });

  it("drops a search the reader has typed past", async () => {
    const signals: AbortSignal[] = [];
    fetchMock.mockImplementation((_url: string, init: RequestInit) => {
      signals.push(init.signal!);
      return new Promise(() => {});
    });
    renderList(ROWS, "", "2026-08-12|2026-08-12T09:00:00.000000Z|s1");

    await userEvent.type(screen.getByRole("searchbox"), "hô");

    // One request per keystroke, and every one but the last cancelled rather
    // than left to land on a list that has moved on.
    expect(asked().map((params) => params.get("q"))).toEqual(["h", "hô"]);
    expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
  });

  it("keeps what it holds on screen when the server cannot be reached", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    renderList(ROWS, "", "2026-08-12|2026-08-12T09:00:00.000000Z|s1");

    await userEvent.click(screen.getByRole("searchbox"));
    await userEvent.paste("migros");

    // The rows already read are still searched, and the line below them says
    // that is not everything.
    expect(
      await screen.findByText("Earlier transactions could not be loaded."),
    ).toBeVisible();
    expect(screen.getByText("Migros")).toBeVisible();
    expect(screen.queryByText("airbnb")).toBeNull();
  });

  it("says nothing matches only once there is nothing left to read", async () => {
    fetchMock.mockResolvedValue(page([OLDER]));
    renderList(ROWS, "", "2026-08-12|2026-08-12T09:00:00.000000Z|s1");

    await userEvent.type(screen.getByRole("searchbox"), "hôtel");
    await screen.findByText("Hôtel du Lac");

    expect(screen.queryByText("No transaction matches that")).toBeNull();
  });

  it("says nothing matches when the server found nothing", async () => {
    fetchMock.mockResolvedValue(page([]));
    renderList(ROWS, "?q=zzz", "2026-08-12|2026-08-12T09:00:00.000000Z|s1");

    expect(
      await screen.findByText("No transaction matches that"),
    ).toBeVisible();
  });

  it("stops after a failure, and waits to be told to try again", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    renderList(ROWS, "", "2026-08-12|2026-08-12T09:00:00.000000Z|s1");

    await reachBottom();
    expect(
      await screen.findByText("Earlier transactions could not be loaded."),
    ).toBeVisible();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Scrolling again must not re-fire it: a failing endpoint asked once per
    // nudge of the scrollbar is worse than a sentence and a button.
    await reachBottom();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockResolvedValue(page([OLDER]));
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("Hôtel du Lac")).toBeVisible();
  });
});

/**
 * Opening a row and coming back.
 *
 * The filters go out on the link and come home on the detail screen's own; how
 * much of the list had been read, and how far down it the reader was, ride in
 * `sessionStorage` for the length of the trip. Both halves are driven here,
 * because either one alone still puts the reader somewhere they were not.
 */
describe("Transactions, left and returned to", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    watchers.clear();
    fetchMock.mockReset();
    sessionStorage.clear();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("IntersectionObserver", StubObserver);
    vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** The reader, some way down the page. */
  function scrolledTo(y: number) {
    vi.spyOn(window, "scrollY", "get").mockReturnValue(y);
  }

  it("carries the filters into the entry it opens", async () => {
    renderList();

    await userEvent.click(band("Lodging"));
    await userEvent.type(screen.getByRole("searchbox"), "airbnb");

    const row = screen.getByText("airbnb").closest("li");
    expect(within(row!).getByRole("link")).toHaveAttribute(
      "href",
      "/groups/g1/expenses/airbnb?cat=lodging&q=airbnb",
    );
  });

  it("carries them into a repayment's screen too", async () => {
    renderList();

    await userEvent.click(kind("Repayments"));

    const row = screen.getByText("You paid Padi back").closest("li");
    expect(within(row!).getByRole("link")).toHaveAttribute(
      "href",
      "/groups/g1/settlements/s1?kind=settlement",
    );
  });

  it("puts the reader back down where they were picked up", async () => {
    fetchMock.mockResolvedValue(page([OLDER]));
    const cursor = "2026-08-12|2026-08-12T09:00:00.000000Z|s1";
    const { unmount } = renderList(ROWS, "", cursor);

    // A screenful further on than the server sent, and a long way down it.
    await reachBottom();
    await screen.findByText("Hôtel du Lac");
    scrolledTo(2400);

    await userEvent.click(screen.getByRole("link", { name: /Hôtel du Lac/ }));
    unmount();

    // The trip home: the same URL, and a list that starts again from the
    // server's first page.
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(page([OLDER]));
    renderList(ROWS, "", cursor);

    expect(await screen.findByText("Hôtel du Lac")).toBeVisible();
    // Exactly the row it is short of, rather than the bulk page a filter takes.
    const asked = new URL(fetchMock.mock.calls[0][0] as string, "http://test");
    expect(asked.searchParams.get("limit")).toBe("1");
    expect(window.scrollTo).toHaveBeenCalledWith({
      top: 2400,
      behavior: "instant",
    });
  });

  it("does not chase a position it does not need to", async () => {
    renderList(ROWS, "", null);
    scrolledTo(700);

    await userEvent.click(screen.getByRole("link", { name: /Migros/ }));
    renderList(ROWS, "", null);

    // Every row was already there, so nothing is fetched and the reader is
    // simply put back.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(window.scrollTo).toHaveBeenCalledWith({
      top: 700,
      behavior: "instant",
    });
  });

  it("stays at the top when the reader comes back to another list", async () => {
    renderList(ROWS, "?cat=lodging", null);
    scrolledTo(700);
    await userEvent.click(
      within(screen.getByText("airbnb").closest("li")!).getByRole("link"),
    );

    // Home to the same screen, but not to the same list: 700px down
    // "everything" is not the place 700px down "Lodging" was.
    renderList(ROWS, "", null);

    expect(window.scrollTo).not.toHaveBeenCalled();
  });

  it("spends the place, so the next arrival opens at the top", async () => {
    renderList(ROWS, "", null);
    scrolledTo(700);
    await userEvent.click(screen.getByRole("link", { name: /Migros/ }));

    renderList(ROWS, "", null);
    expect(window.scrollTo).toHaveBeenCalledTimes(1);

    // Arrived at again later — from the tab bar, from anywhere — this is a
    // reader asking for the list, not one returning to it.
    renderList(ROWS, "", null);
    expect(window.scrollTo).toHaveBeenCalledTimes(1);
  });

  it("gets as far as it can when the list has ended short", async () => {
    fetchMock.mockResolvedValue(page([OLDER]));
    const cursor = "2026-08-12|2026-08-12T09:00:00.000000Z|s1";
    const { unmount } = renderList(ROWS, "", cursor);

    await reachBottom();
    await screen.findByText("Hôtel du Lac");
    scrolledTo(2400);
    await userEvent.click(screen.getByRole("link", { name: /Hôtel du Lac/ }));
    unmount();

    // Somebody deleted the hotel bill in the meantime: the list now ends where
    // the first page does, and the rows the offset was measured against are
    // never coming. Waiting for them would leave the reader at the top.
    fetchMock.mockReset();
    renderList(ROWS, "", null);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(window.scrollTo).toHaveBeenCalledWith({
      top: 2400,
      behavior: "instant",
    });
  });
});

/**
 * The filter sheet, driven the way a thumb drives it.
 *
 * What each axis actually keeps is settled in `list-filter.test.ts`; these are
 * about the two behaviours that only exist once there is a sheet — that it
 * edits a draft nothing else can see until Apply, and that Type and Category
 * are the same piece of state here as they are on the chip row and the spine.
 */

/** The button in the search row, whatever its badge currently says. */
const filterButton = () =>
  screen.getByRole("button", { name: /^Filter and sort/ });

async function openSheet(user: ReturnType<typeof userEvent.setup>) {
  await user.click(filterButton());
  return within(await screen.findByRole("dialog"));
}

/**
 * The pinned button at the foot of the sheet.
 *
 * Named by what it promises rather than by a test id, but tightly: the sheet
 * also holds `Show all 18 categories` and a `Show what is under…` caret per
 * category, and any of those would answer to a looser pattern.
 */
const apply = (sheet: ReturnType<typeof within>) =>
  sheet.getByRole("button", {
    name: /^(Show \d|Show transactions$|No transactions)/,
  });

/**
 * A category's own row, told apart from the chips inside it.
 *
 * `Home` and `Home insurance` both begin with the same word, so the row is
 * matched on its second line as well — the count, or what has been taken of it.
 */
const category = (sheet: ReturnType<typeof within>, label: string) =>
  sheet.getByRole("button", { name: new RegExp(`^${label}, `) });

describe("Transactions filter sheet", () => {
  it("says nothing on the button until something is filtered", async () => {
    const user = userEvent.setup();
    renderList();

    expect(filterButton()).toHaveAccessibleName("Filter and sort");

    const sheet = await openSheet(user);
    // The order it is already in is not a filter.
    await user.click(sheet.getByRole("radio", { name: "Newest first" }));
    await user.click(apply(sheet));

    expect(filterButton()).toHaveAccessibleName("Filter and sort");
  });

  it("counts dimensions on the badge, not the chips inside them", async () => {
    const user = userEvent.setup();
    renderList();

    let sheet = await openSheet(user);
    await user.click(sheet.getByRole("button", { name: "You owe" }));
    await user.click(sheet.getByRole("button", { name: "You get back" }));
    await user.click(apply(sheet));

    // Two chips, one question: "what did this leave me holding?"
    expect(filterButton()).toHaveAccessibleName(
      "Filter and sort, 1 filter applied",
    );

    sheet = await openSheet(user);
    await user.click(sheet.getByRole("radio", { name: "This year" }));
    await user.click(apply(sheet));

    expect(filterButton()).toHaveAccessibleName(
      "Filter and sort, 2 filters applied",
    );
  });

  it("holds the list still until the draft is applied", async () => {
    const user = userEvent.setup();
    renderList();
    const before = screen.getAllByRole("listitem").length;

    const sheet = await openSheet(user);
    await user.click(sheet.getByRole("button", { name: "From a series" }));

    // The sheet says what would happen; nothing behind it has happened. The
    // rows are read with `hidden`, since an open dialog takes the rest of the
    // page out of the accessibility tree.
    expect(apply(sheet)).toHaveAccessibleName("Show 1 transaction");
    expect(screen.getAllByRole("listitem", { hidden: true })).toHaveLength(
      before,
    );

    await user.click(apply(sheet));
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });

  it("counts the preview with the search field still in force", async () => {
    const user = userEvent.setup();
    renderList(ROWS, "?q=airbnb");

    const sheet = await openSheet(user);
    // Two rows say "airbnb"; one of them is the refund.
    expect(apply(sheet)).toHaveAccessibleName("Show 2 transactions");
    await user.click(sheet.getByRole("button", { name: "Income" }));
    expect(apply(sheet)).toHaveAccessibleName("Show 1 transaction");
  });

  it("says so rather than promising nothing when the draft matches nothing", async () => {
    const user = userEvent.setup();
    renderList();

    const sheet = await openSheet(user);
    await user.click(sheet.getByRole("button", { name: "With a receipt" }));
    expect(apply(sheet)).toHaveAccessibleName("No transactions match");
  });

  it("throws the draft away when the sheet is closed without applying", async () => {
    const user = userEvent.setup();
    renderList();
    const before = screen.getAllByRole("listitem").length;

    let sheet = await openSheet(user);
    await user.click(sheet.getByRole("button", { name: "From a series" }));
    await user.click(sheet.getByRole("button", { name: "Close" }));

    expect(screen.getAllByRole("listitem")).toHaveLength(before);

    sheet = await openSheet(user);
    expect(
      sheet.getByRole("button", { name: "From a series" }),
    ).toHaveAttribute("aria-pressed", "false");
  });

  it("resets the draft, and is inert until there is one to reset", async () => {
    const user = userEvent.setup();
    renderList();

    const sheet = await openSheet(user);
    const reset = sheet.getByRole("button", { name: "Reset" });
    expect(reset).toBeDisabled();

    await user.click(sheet.getByRole("radio", { name: "This year" }));
    expect(reset).toBeEnabled();

    await user.click(reset);
    expect(sheet.getByRole("radio", { name: "Any time" })).toBeChecked();
    expect(reset).toBeDisabled();
  });

  it("leaves the applied filters alone when the draft is reset", async () => {
    const user = userEvent.setup();
    renderList();

    let sheet = await openSheet(user);
    await user.click(sheet.getByRole("button", { name: "From a series" }));
    await user.click(apply(sheet));
    expect(screen.getAllByRole("listitem")).toHaveLength(1);

    sheet = await openSheet(user);
    await user.click(sheet.getByRole("button", { name: "Reset" }));
    // Reset emptied the draft; the list is still filtered, because nothing
    // has been applied since.
    expect(screen.getAllByRole("listitem", { hidden: true })).toHaveLength(1);
    await user.click(apply(sheet));
    expect(screen.getAllByRole("listitem")).toHaveLength(ROWS.length);
  });

  it("marks the single-select sections as radios and the rest as toggles", async () => {
    const user = userEvent.setup();
    renderList();
    const sheet = await openSheet(user);

    // When and Sort look exactly like the sections around them, so the
    // difference has to be in the markup.
    expect(sheet.getByRole("radio", { name: "Any time" })).toBeChecked();
    expect(sheet.getByRole("radio", { name: "Newest first" })).toBeChecked();
    expect(sheet.getByRole("button", { name: "You owe" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  /**
   * "Entries with Padi", from Padi's page: every row Padi is on, which is
   * more than the rows Padi paid for — and the sheet shows the filter on, so
   * one tap takes it off again.
   */
  it("arrives narrowed to a person from their page, and says so", async () => {
    const user = userEvent.setup();
    const rows = ROWS.map((entry) =>
      entry.id === "glace" || entry.id === "s1"
        ? { ...entry, people: ["seb", "padi"] }
        : entry,
    );
    renderList(rows, "?with=padi");

    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(filterButton()).toHaveAccessibleName(
      "Filter and sort, 1 filter applied",
    );

    const sheet = await openSheet(user);
    const padi = within(
      sheet.getByRole("group", { name: "With — any of" }),
    ).getByRole("button", { name: /Padi$/ });
    expect(padi).toHaveAttribute("aria-pressed", "true");
    // Paid by is the other question, and is not on.
    expect(
      within(sheet.getByRole("group", { name: "Paid by — any of" })).getByRole(
        "button",
        { name: /Padi$/ },
      ),
    ).toHaveAttribute("aria-pressed", "false");

    await user.click(padi);
    await user.click(apply(sheet));
    expect(screen.getAllByRole("listitem")).toHaveLength(rows.length);
  });

  it("leaves the search field to speak for itself", async () => {
    renderList(ROWS, "?q=airbnb");
    expect(filterButton()).toHaveAccessibleName("Filter and sort");
  });

  it("puts the axes people reach for first above the tall one", async () => {
    const user = userEvent.setup();
    renderList();
    const sheet = await openSheet(user);

    // Category is the tallest section by far, and sits below the short
    // questions so it never pushes the common cases off the first screenful.
    // With sits beside Paid by: the two are both about people, and are two
    // different questions about them.
    expect(
      sheet.getAllByRole("heading", { level: 3 }).map((h) => h.textContent),
    ).toEqual([
      "When",
      "Type",
      "Amount",
      "Paid byany of",
      "Withany of",
      "Categorytap to open a category",
      "Your position",
      "Only show",
      "Sort",
    ]);
  });

  it("hides Type when the group only records one kind", async () => {
    const user = userEvent.setup();
    const spendingOnly = ROWS.filter(
      (entry) => entry.kind === "expense" && !entry.revenue,
    );
    renderList(spendingOnly);
    const sheet = await openSheet(user);

    // The same rule the chip row follows: a section whose every option says
    // what the list already says can only be switched off.
    expect(sheet.queryByRole("group", { name: "Type" })).toBeNull();
    expect(sheet.getByRole("group", { name: "Amount" })).toBeVisible();
  });
});

describe("Transactions filter sheet, over a list not yet read to the end", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    watchers.clear();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("IntersectionObserver", StubObserver);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** A server that counts, and answers pages with nothing. */
  function counting(count: (params: URLSearchParams) => number) {
    fetchMock.mockImplementation(async (url: string) => {
      const params = new URL(url, "http://test").searchParams;
      return params.has("count")
        ? ({
            ok: true,
            json: async () => ({ count: count(params) }),
          } as Response)
        : page([]);
    });
  }

  it("asks the server how many a draft would show, since the rows here are not all", async () => {
    counting((params) => (params.getAll("only").includes("series") ? 3 : 214));
    const user = userEvent.setup();
    renderList(ROWS, "", "2026-08-12|2026-08-12T09:00:00.000000Z|s1");

    let sheet = await openSheet(user);
    // Seven rows are in hand; the group holds 214, and the button says so.
    expect(
      await sheet.findByRole("button", { name: "Show 214 transactions" }),
    ).toBeVisible();

    await user.click(sheet.getByRole("button", { name: "From a series" }));
    sheet = within(screen.getByRole("dialog"));
    expect(
      await sheet.findByRole("button", { name: "Show 3 transactions" }),
    ).toBeVisible();

    const counts = fetchMock.mock.calls
      .map(([url]) => new URL(url as string, "http://test").searchParams)
      .filter((params) => params.has("count"));
    expect(counts.map((params) => params.getAll("only"))).toEqual([
      [],
      ["series"],
    ]);
  });

  it("promises no number until it has one", async () => {
    // The count never arrives: offline, or still counting.
    fetchMock.mockReturnValue(new Promise(() => {}));
    const user = userEvent.setup();
    renderList(ROWS, "", "2026-08-12|2026-08-12T09:00:00.000000Z|s1");

    const sheet = await openSheet(user);

    // Not "Show 7", which is only the rows that happen to be loaded.
    expect(apply(sheet)).toHaveAccessibleName("Show transactions");
  });

  it("offers Largest amount only when the whole group is in one currency", async () => {
    fetchMock.mockReturnValue(new Promise(() => {}));
    const user = userEvent.setup();
    // Every row in hand is in euros, but the group — which the server has
    // measured — is not.
    window.history.replaceState(null, "", "/groups/g1/expenses");
    renderWithIntl(
      <Transactions
        groupId="g1"
        eyebrow={<h1>Transactions</h1>}
        bands={BANDS}
        kinds={kindsOf(ROWS)}
        rows={ROWS}
        cursor="2026-08-12|2026-08-12T09:00:00.000000Z|s1"
        {...sheetProps()}
        byAmount={false}
      />,
    );

    const sheet = await openSheet(user);
    expect(sheet.queryByRole("radio", { name: "Largest amount" })).toBeNull();
  });
});

describe("Transactions filter sheet, over one piece of state", () => {
  it("lights the spine when a category is chosen in the sheet", async () => {
    const user = userEvent.setup();
    renderList();

    const sheet = await openSheet(user);
    await user.click(category(sheet, "Lodging"));
    await user.click(apply(sheet));

    expect(pressedBand("Lodging")).toBeInTheDocument();
  });

  it("shows the band the spine already has as chosen when the sheet opens", async () => {
    const user = userEvent.setup();
    renderList();

    await user.click(band("Lodging"));
    const sheet = await openSheet(user);

    expect(category(sheet, "Lodging")).toHaveAttribute("aria-pressed", "true");
  });

  it("keeps the chip row and the sheet's Type section saying the same thing", async () => {
    const user = userEvent.setup();
    renderList();

    await user.click(kind("Repayments"));
    let sheet = await openSheet(user);
    expect(sheet.getByRole("button", { name: "Repayments" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await user.click(sheet.getByRole("button", { name: "Repayments" }));
    await user.click(apply(sheet));
    expect(kind("Repayments")).toHaveAttribute("aria-pressed", "false");

    sheet = await openSheet(user);
    expect(sheet.getByRole("button", { name: "Repayments" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });
});

describe("Transactions filter sheet, picking a category", () => {
  it("opens on what the group has used, and can show the rest", async () => {
    const user = userEvent.setup();
    renderList();

    const sheet = await openSheet(user);
    // Nothing has ever been filed under Pets here.
    expect(sheet.queryByRole("button", { name: /^Pets, / })).toBeNull();

    await user.click(
      sheet.getByRole("button", { name: "Show all 18 categories" }),
    );
    expect(category(sheet, "Pets")).toBeInTheDocument();
  });

  it("says how much is in a category before anything is chosen", async () => {
    const user = userEvent.setup();
    renderList();
    const sheet = await openSheet(user);

    expect(category(sheet, "Lodging")).toHaveAccessibleName(
      "Lodging, 2 transactions",
    );
  });

  it("opens one category at a time, onto the shelves it has", async () => {
    const user = userEvent.setup();
    renderList();
    const sheet = await openSheet(user);

    await user.click(
      sheet.getByRole("button", { name: "Show what is under Home" }),
    );
    expect(sheet.getByRole("heading", { name: "Utilities" })).toBeVisible();
    expect(sheet.getByRole("button", { name: "Rent" })).toBeVisible();

    await user.click(
      sheet.getByRole("button", { name: "Show what is under Transport" }),
    );
    expect(sheet.queryByRole("button", { name: "Rent" })).toBeNull();
  });

  it("gives Other no second step, because there is not one", async () => {
    const user = userEvent.setup();
    renderList();
    const sheet = await openSheet(user);

    await user.click(
      sheet.getByRole("button", { name: "Show all 18 categories" }),
    );
    expect(
      sheet.queryByRole("button", { name: "Show what is under Other" }),
    ).toBeNull();
    expect(
      sheet.getByRole("button", { name: "Show what is under Pets" }),
    ).toBeVisible();
  });

  it("tells a part of a category from the whole of it", async () => {
    const user = userEvent.setup();
    renderList();
    const sheet = await openSheet(user);

    await user.click(
      sheet.getByRole("button", { name: "Show what is under Home" }),
    );
    await user.click(sheet.getByRole("button", { name: "Internet" }));

    // The parent is not selected — the pair is the filter — and the row says
    // how much of it has been taken.
    const parent = category(sheet, "Home");
    expect(parent).toHaveAttribute("aria-pressed", "false");
    expect(parent).toHaveAccessibleName("Home, 1 of 25 subcategories");

    await user.click(apply(sheet));
    // The one Home row in this list carries no subcategory at all, so asking
    // for Home / Internet is not asking for it.
    expect(screen.getByText("No transaction matches that")).toBeVisible();
  });

  it("lets the whole category go of the parts already chosen", async () => {
    const user = userEvent.setup();
    renderList();
    const sheet = await openSheet(user);

    await user.click(
      sheet.getByRole("button", { name: "Show what is under Home" }),
    );
    await user.click(sheet.getByRole("button", { name: "Internet" }));
    await user.click(category(sheet, "Home"));

    expect(category(sheet, "Home")).toHaveAccessibleName(
      "Home, All subcategories",
    );
    expect(sheet.getByRole("button", { name: "Internet" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });
});

describe("Transactions filter sheet, dates and order", () => {
  it("prefills a custom range with the group's whole history", async () => {
    const user = userEvent.setup();
    renderList();
    const sheet = await openSheet(user);

    await user.click(sheet.getByRole("radio", { name: "Pick dates" }));

    const from = sheet.getByLabelText("from");
    const to = sheet.getByLabelText("to");
    expect(from).toHaveValue("2019-07-02");
    expect(to).toHaveValue("2026-08-14");
    // There is nothing before the group's first transaction to find.
    expect(from).toHaveAttribute("min", "2019-07-02");
    expect(to).toHaveAttribute("min", "2019-07-02");
  });

  it("withholds Largest amount when the amounts are in different currencies", async () => {
    const user = userEvent.setup();
    renderList();
    let sheet = await openSheet(user);
    expect(
      sheet.getByRole("radio", { name: "Largest amount" }),
    ).toBeInTheDocument();

    cleanup();
    renderList([ROWS[0], { ...ROWS[1], currency: "CHF" }]);
    sheet = await openSheet(user);

    // Ranking 1 000 JPY above 900 EUR is a coincidence of denominations, not
    // an answer, so the question is not offered.
    expect(sheet.queryByRole("radio", { name: "Largest amount" })).toBeNull();
    expect(sheet.getByRole("radio", { name: "Oldest first" })).toBeVisible();
  });

  it("reorders the list on apply, and says so on the button", async () => {
    const user = userEvent.setup();
    renderList();
    const sheet = await openSheet(user);

    await user.click(sheet.getByRole("radio", { name: "Oldest first" }));
    await user.click(apply(sheet));

    const rows = screen.getAllByRole("listitem");
    expect(within(rows[0]).getByText("You paid Padi back")).toBeVisible();
    expect(filterButton()).toHaveAccessibleName(
      "Filter and sort, 1 filter applied",
    );
  });
});

describe("groupByDay", () => {
  it("cuts the rows wherever the day changes, keeping their order", () => {
    const rows = [
      row({ id: "a", date: "2026-08-13" }),
      row({ id: "b", date: "2026-08-13" }),
      row({ id: "c", date: "2026-08-12" }),
    ];
    expect(groupByDay(rows).map((day) => day.map((entry) => entry.id))).toEqual(
      [["a", "b"], ["c"]],
    );
  });

  it("draws a day twice rather than moving a row out of its place", () => {
    const rows = [
      row({ id: "a", date: "2026-08-13" }),
      row({ id: "b", date: "2026-08-12" }),
      row({ id: "c", date: "2026-08-13" }),
    ];
    expect(groupByDay(rows)).toHaveLength(3);
  });
});

describe("a transaction's row", () => {
  function renderAs(rows: readonly RowView[], search = "") {
    window.history.replaceState(null, "", `/groups/g1/expenses${search}`);
    return renderWithIntl(
      <Transactions
        groupId="g1"
        eyebrow={<h1>Transactions</h1>}
        bands={BANDS}
        kinds={kindsOf(rows)}
        rows={rows}
        cursor={null}
        self="seb"
        {...sheetProps(rows)}
      />,
    );
  }

  const item = (title: string) => screen.getByText(title).closest("li")!;

  it("says the day once, above that day's rows, rather than on every row", () => {
    renderAs(ROWS);

    const days = screen.getAllByRole("heading", { level: 2 });
    expect(days.map((day) => day.textContent)).toEqual(["Aug 13", "Aug 12"]);
    // Six rows on the 13th, under one heading and none of them repeating it.
    const thirteenth = within(days[0].closest("section")!).getAllByRole(
      "listitem",
    );
    expect(thirteenth).toHaveLength(6);
    for (const entry of thirteenth) {
      expect(entry).not.toHaveTextContent("Aug 13");
    }
  });

  it("says who paid under an expense, with the reader as You", () => {
    renderAs([
      row({ id: "mine", title: "Mine", payers: ["seb"], payerNames: ["Seb"] }),
      row({
        id: "theirs",
        title: "Theirs",
        payers: ["padi"],
        payerNames: ["Padi"],
      }),
      row({
        id: "shared",
        title: "Shared",
        payers: ["seb", "padi"],
        payerNames: ["Seb", "Padi"],
      }),
    ]);

    expect(within(item("Mine")).getByText("You paid")).toBeVisible();
    expect(within(item("Theirs")).getByText("Padi paid")).toBeVisible();
    expect(within(item("Shared")).getByText("You and Padi paid")).toBeVisible();
  });

  it("names what kind of row it is in words, where the badge used to be", () => {
    renderAs([
      row({
        kind: "settlement",
        id: "s1",
        title: "Padi paid you back",
        category: null,
        note: "Taxi",
        payers: ["padi"],
        payerNames: ["Padi"],
      }),
      row({ id: "net", title: "Internet", recurring: true }),
      row({ id: "refund", title: "Refund", revenue: true }),
    ]);

    // A repayment's title is already the two names, so what it was for goes
    // under it rather than who paid it, again.
    expect(item("Padi paid you back")).toHaveTextContent("Repayment · Taxi");
    expect(item("Padi paid you back")).not.toHaveTextContent("Padi paid ·");
    expect(item("Internet")).toHaveTextContent("Recurring · You paid");
    expect(item("Refund")).toHaveTextContent("Income · You paid");
  });

  it("puts each row's own date back when the list is sorted by amount", () => {
    renderAs(ROWS, "?sort=largest");

    expect(screen.queryByRole("heading", { level: 2 })).not.toBeInTheDocument();
    expect(item("airbnb")).toHaveTextContent("Aug 13 · You paid");
  });
});

/**
 * From `lg` the same draft is edited in a panel under More filters rather than
 * in the sheet; what it keeps and when is the sheet's, tested above, so these
 * are about where it opens and how it closes.
 */
describe("Transactions filters on a desk", () => {
  let matchMedia: typeof window.matchMedia;

  beforeEach(() => {
    matchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query === "(min-width: 64rem)",
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    })) as unknown as typeof window.matchMedia;
  });

  afterEach(() => {
    window.matchMedia = matchMedia;
  });

  const more = () => screen.getByRole("button", { name: /^More filters/ });

  async function openPanel(user: ReturnType<typeof userEvent.setup>) {
    await user.click(more());
    return within(await screen.findByRole("dialog", { name: "More filters" }));
  }

  it("opens a panel with every section, and none of the sheet's touch words", async () => {
    const user = userEvent.setup();
    renderList();

    const panel = await openPanel(user);

    for (const name of [
      "Paid by — any of",
      "With — any of",
      "Type",
      "Amount",
    ]) {
      expect(panel.getByRole("group", { name })).toBeInTheDocument();
    }
    expect(panel.getByRole("group", { name: "Category" })).toBeInTheDocument();
    expect(panel.getByRole("radiogroup", { name: "When" })).toBeInTheDocument();
    expect(screen.queryByText(/tap to open/)).not.toBeInTheDocument();
    expect(panel.queryByRole("button", { name: "Close" })).toBeNull();
  });

  it("changes nothing until the button is pressed, then hands focus back", async () => {
    const user = userEvent.setup();
    renderList();

    const panel = await openPanel(user);
    await user.click(panel.getByRole("button", { name: "From a series" }));
    expect(window.location.search).toBe("");

    await user.click(panel.getByRole("button", { name: "Show 1 transaction" }));

    expect(window.location.search).not.toBe("");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(more()).toHaveFocus();
  });

  it("drops the draft on Escape and focuses its button again", async () => {
    const user = userEvent.setup();
    renderList();

    let panel = await openPanel(user);
    await user.click(panel.getByRole("button", { name: "From a series" }));
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(more()).toHaveFocus();
    expect(window.location.search).toBe("");

    panel = await openPanel(user);
    expect(
      panel.getByRole("button", { name: "From a series" }),
    ).toHaveAttribute("aria-pressed", "false");
  });

  it("leaves adding to the side menu", () => {
    renderList();

    expect(
      screen.queryByRole("link", { name: "Add an expense" }),
    ).not.toBeInTheDocument();
  });
});
