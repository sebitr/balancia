import { describe, expect, it } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import {
  GroupStatistics,
  type GroupCurrencyStatsView,
  type GroupStatsView,
} from "./group-statistics";

/**
 * The group statistics island, at the level a person uses it.
 *
 * Everything here arrives already computed — the module tests cover the
 * arithmetic. What is worth asserting on this side is that the three
 * switchers actually do something: the range swaps the figures out, the metric
 * re-ranks the people, the netting toggle reaches the total and says so, and a
 * category opens onto its own subcategories rather than onto somebody else's.
 */

function currency(
  overrides: Partial<GroupCurrencyStatsView> = {},
): GroupCurrencyStatsView {
  return {
    currency: "EUR",
    totalSpent: "1248000",
    netTotalSpent: "1171800",
    entryCount: 96,
    medianEntry: "3120",
    perPersonMonth: "20800",
    netPerPersonMonth: "19530",
    flows: {
      spent: "1248000",
      spentCount: 96,
      revenue: "76200",
      revenueCount: 9,
      settled: "234000",
      settledCount: 14,
    },
    buckets: [
      { start: "2026-06-01", amount: "104300", entryCount: 8 },
      { start: "2026-07-01", amount: "98200", entryCount: 7 },
      { start: "2026-08-01", amount: "135192", entryCount: 9 },
    ],
    bucketMean: "104000",
    trendPercent: 42,
    members: [
      {
        participantId: "nora",
        name: "Nora",
        isSelf: true,
        paid: "421400",
        share: "249600",
        net: "171800",
        open: "60000",
      },
      {
        participantId: "ines",
        name: "Inès",
        isSelf: false,
        paid: "300000",
        share: "284800",
        net: "15200",
        open: "-20000",
      },
      {
        participantId: "tomas",
        name: "Tomas",
        isSelf: false,
        paid: "180000",
        share: "204100",
        net: "-24100",
        open: "-40000",
      },
    ],
    categories: [
      {
        category: "home",
        known: true,
        amount: "514200",
        percent: 41.2,
        children: [
          { subcategory: "rent", amount: "267300", percent: 52 },
          { subcategory: "electricity", amount: "71800", percent: 14 },
        ],
        remainder: "175100",
      },
      {
        category: "groceries",
        known: true,
        amount: "350700",
        percent: 28.1,
        children: [
          { subcategory: "supermarket", amount: "350700", percent: 100 },
        ],
        remainder: "0",
      },
      {
        category: "other",
        known: true,
        amount: "32400",
        percent: 2.6,
        children: [],
        remainder: "32400",
      },
    ],
    topThreePercent: 71.9,
    weekdays: [
      { weekday: 1, entryCount: 11, amount: "120000" },
      { weekday: 2, entryCount: 9, amount: "90000" },
      { weekday: 3, entryCount: 12, amount: "130000" },
      { weekday: 4, entryCount: 12, amount: "128000" },
      { weekday: 5, entryCount: 18, amount: "180000" },
      { weekday: 6, entryCount: 23, amount: "299500" },
      { weekday: 7, entryCount: 12, amount: "120500" },
    ],
    ...overrides,
  };
}

function stats(overrides: Partial<GroupStatsView> = {}): GroupStatsView {
  return {
    currencies: ["EUR"],
    memberCount: 3,
    ranges: [
      { key: "3m", granularity: "week", months: 3, currencies: [currency()] },
      { key: "1y", granularity: "month", months: 12, currencies: [currency()] },
      {
        key: "all",
        granularity: "month",
        months: 18,
        currencies: [currency()],
      },
    ],
    records: [
      {
        currency: "EUR",
        biggestEntry: {
          description: "Sofa",
          category: "home",
          subcategory: "furniture",
          date: "2025-11-14",
          amount: "42890",
          paidBy: "Nora",
        },
        longestOpen: { from: "2026-01-03", to: "2026-02-06", days: 34 },
        longestSquare: { from: "2025-04-02", to: "2025-04-25", days: 23 },
        busiestWeek: { start: "2025-12-08", entryCount: 11, amount: "61240" },
        quietestMonth: { month: "2026-02-01", entryCount: 3, amount: "9620" },
      },
    ],
    ...overrides,
  };
}

describe("the group statistics island", () => {
  it("opens on the year and swaps the figures when the range changes", async () => {
    const user = userEvent.setup();
    renderWithIntl(
      <GroupStatistics
        stats={stats({
          ranges: [
            {
              key: "3m",
              granularity: "week",
              months: 3,
              currencies: [currency({ entryCount: 22 })],
            },
            {
              key: "1y",
              granularity: "month",
              months: 12,
              currencies: [currency({ entryCount: 96 })],
            },
            {
              key: "all",
              granularity: "month",
              months: 18,
              currencies: [currency({ entryCount: 148 })],
            },
          ],
        })}
      />,
    );

    expect(screen.getByRole("tab", { name: "1y" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByText("96")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "3m" }));

    expect(screen.getByText("22")).toBeInTheDocument();
    expect(screen.queryByText("96")).not.toBeInTheDocument();
  });

  it("nets revenue off the total only when asked, and says which it is", async () => {
    const user = userEvent.setup();
    renderWithIntl(<GroupStatistics stats={stats()} />);

    const strip = screen.getByText("Total spent").closest("div");
    expect(
      within(strip as HTMLElement).getByText("€12,480.00"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Income is not subtracted from the total spent above/),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Net of income" }));

    expect(
      within(strip as HTMLElement).getByText("€11,718.00"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/^Income is subtracted from the total spent above/),
    ).toBeInTheDocument();
  });

  /**
   * Net is what somebody put in beyond their share, a payment habit and not a
   * debt. The overview says what is owed; a red figure here for the same
   * person disagreed with it. Only Open is a balance.
   */
  describe("who carries the group: money colours", () => {
    const toneClasses = /positive|negative/;

    it("draws Net unsigned and in words, with no money colour", () => {
      renderWithIntl(<GroupStatistics stats={stats()} />);

      const panel = screen.getByRole("tabpanel", { name: "Net" });
      expect(panel.innerHTML).not.toMatch(toneClasses);
      // No sign: the direction is in the words beside the figure.
      expect(within(panel).queryByText(/[+−-]€/)).toBeNull();
      expect(within(panel).getAllByText("above share")).toHaveLength(2);
      expect(within(panel).getByText("below share")).toBeInTheDocument();
    });

    it("keeps the money colours on Open, which is a balance", async () => {
      const user = userEvent.setup();
      renderWithIntl(<GroupStatistics stats={stats()} />);

      await user.click(screen.getByRole("tab", { name: "Open" }));

      const panel = screen.getByRole("tabpanel", { name: "Open" });
      expect(panel.innerHTML).toMatch(/text-positive-ink/);
      expect(panel.innerHTML).toMatch(/text-negative-ink/);
    });

    it("shows no green zero when no income came in", () => {
      renderWithIntl(
        <GroupStatistics
          stats={stats({
            ranges: [
              {
                key: "1y",
                granularity: "month",
                months: 3,
                currencies: [
                  currency({
                    flows: {
                      spent: "1248000",
                      spentCount: 96,
                      revenue: "0",
                      revenueCount: 0,
                      settled: "0",
                      settledCount: 0,
                    },
                  }),
                ],
              },
            ],
          })}
        />,
      );

      const row = screen.getByText("Income").closest("div")!;
      expect(within(row).getByText("nothing came in")).toBeInTheDocument();
      expect(row.innerHTML).not.toMatch(/positive/);
      expect(within(row).queryByText(/€0\.00/)).toBeNull();
    });
  });

  it("draws income that came in without the gets-back green", () => {
    renderWithIntl(<GroupStatistics stats={stats()} />);

    const row = screen.getByText("Income").closest("div")!;
    expect(row.innerHTML).not.toMatch(/positive/);
    expect(row.innerHTML).toMatch(/text-foreground/);
  });

  it("keeps repayments in their own row, out of the spending", () => {
    renderWithIntl(<GroupStatistics stats={stats()} />);

    const settlements = screen.getByText("Repayments").closest("div");
    expect(
      within(settlements as HTMLElement).getByText(
        "14 repayments within the group",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /Repayments only move money between people and never count as spend/,
      ),
    ).toBeInTheDocument();
  });

  it("re-ranks the members when the metric changes", async () => {
    const user = userEvent.setup();
    renderWithIntl(<GroupStatistics stats={stats()} />);

    const names = () =>
      screen
        .getAllByRole("listitem")
        .map((row) => row.textContent ?? "")
        .filter((text) => /You|Inès|Tomas/.test(text));

    // Net: You fronted the most, Tomas the least.
    expect(names()[0]).toContain("You");
    expect(names()[2]).toContain("Tomas");

    await user.click(screen.getByRole("tab", { name: "Share" }));

    // Share: Inès carried the most.
    expect(names()[0]).toContain("Inès");
    expect(
      screen.getByText(/What the split ratios recorded on each entry made/),
    ).toBeInTheDocument();
  });

  /**
   * The two switchers are real tab lists: one Tab stop each, the arrows to
   * move, and a panel named by the chosen tab. They were buttons marked as
   * tabs, which a screen reader announced as tabs that the arrows then did
   * not move between, pointing at no panel at all.
   */
  it("moves between the ranges and the metrics with the arrow keys", async () => {
    const user = userEvent.setup();
    renderWithIntl(<GroupStatistics stats={stats()} />);

    const year = screen.getByRole("tab", { name: "1y" });
    expect(year).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("tab", { name: "3m" })).toHaveAttribute(
      "tabindex",
      "-1",
    );
    year.focus();
    await user.keyboard("{ArrowRight}");
    const all = screen.getByRole("tab", { name: "All" });
    expect(all).toHaveFocus();
    expect(all).toHaveAttribute("aria-selected", "true");
    expect(all).toHaveAttribute(
      "aria-controls",
      screen.getByRole("tabpanel", { name: "All" }).id,
    );

    const net = screen.getByRole("tab", { name: "Net" });
    net.focus();
    await user.keyboard("{End}");
    const open = screen.getByRole("tab", { name: "Open" });
    expect(open).toHaveFocus();
    expect(open).toHaveAttribute("aria-selected", "true");
    // The rows are what the metric tabs switch.
    expect(
      within(screen.getByRole("tabpanel", { name: "Open" })).getByText("You"),
    ).toBeInTheDocument();
  });

  /**
   * A five-figure balance is wider than a fixed amount column, and what a
   * fixed one does with it is put it outside the card and break the smaller
   * amounts over two lines. So the amounts sit on one `auto` track declared
   * on the list, which every row subgrids onto: wide enough for the longest
   * amount in the card, and the same width on all three rows, so the bars
   * still start and end in line.
   */
  it("sizes the amounts on one shared column, not a fixed width", () => {
    renderWithIntl(<GroupStatistics stats={stats()} />);

    const classesOf = (element: Element) => element.getAttribute("class") ?? "";
    const list = screen
      .getAllByRole("list")
      .find((candidate) => within(candidate).queryByText("You"));

    expect(list).toBeDefined();
    expect(classesOf(list!)).toMatch(/(^|\s)grid(\s|$)/);
    // Last track `auto`: as wide as the longest amount needs, and no wider.
    expect(classesOf(list!)).toMatch(/grid-cols-\[[^\]]*_auto\]/);
    expect(classesOf(list!)).toMatch(/gap-x-/);

    for (const item of within(list!).getAllByRole("listitem")) {
      expect(classesOf(item)).toContain("grid-cols-subgrid");
      expect(classesOf(item)).toContain("col-span-3");

      // Three cells, none of which fixes a width of its own.
      const cells = [...item.children];
      expect(cells).toHaveLength(3);
      for (const cell of cells) {
        expect(classesOf(cell)).not.toMatch(/(^|\s)w-/);
      }
    }
  });

  it("opens one category at a time, onto its own subcategories", async () => {
    const user = userEvent.setup();
    renderWithIntl(<GroupStatistics stats={stats()} />);

    expect(screen.queryByText("Rent")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Home/ }));
    expect(screen.getByText("Rent")).toBeInTheDocument();
    expect(screen.getByText("Electricity")).toBeInTheDocument();
    // The part of Home nobody filed any further, named rather than dropped.
    expect(
      screen.getByText(/filed under Home with no subcategory/),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Groceries/ }));
    expect(screen.queryByText("Rent")).not.toBeInTheDocument();
    expect(screen.getByText("Supermarket")).toBeInTheDocument();
  });

  /*
   * `--chart-2` is the accent — the "you" series — and the comment above the
   * chart tokens in `globals.css` keeps it off anything categorical. Both
   * statistics screens used to colour their second category with it, so a
   * reader whose accent is mint saw Groceries drawn in the colour that means
   * "gets back".
   */
  it("colours the categories from the categorical chart colours only", () => {
    const slice = (category: string, amount: string) => ({
      category,
      known: true,
      amount,
      percent: 10,
      children: [],
      remainder: amount,
    });
    const entry = currency({
      categories: [
        slice("home", "600"),
        slice("groceries", "500"),
        slice("transport", "400"),
        slice("restaurants", "300"),
        slice("health", "200"),
        slice("other", "100"),
      ],
    });
    renderWithIntl(
      <GroupStatistics
        stats={stats({
          ranges: [
            {
              key: "1y",
              granularity: "month",
              months: 12,
              currencies: [entry],
            },
          ],
        })}
      />,
    );

    const card = screen.getByText("Categories").closest("div")!.parentElement!;
    const bars = [...card.querySelectorAll<HTMLElement>("li > span > span")];
    expect(bars).toHaveLength(6);
    const colours = bars.map((bar) => bar.style.background);

    expect(colours.slice(0, 4)).toEqual([
      "var(--chart-1)",
      "var(--chart-3)",
      "var(--chart-4)",
      "var(--chart-5)",
    ]);
    // The tail shares the neutral grey rather than borrowing a fifth hue.
    expect(colours[4]).toBe(colours[5]);
    // Neither on a bar nor on the dot beside a name.
    expect(card.innerHTML).not.toContain("chart-2");
  });

  it("leaves a category with nothing under it inert", () => {
    renderWithIntl(<GroupStatistics stats={stats()} />);
    expect(screen.getByRole("button", { name: /Other/ })).toBeDisabled();
  });

  it("stacks a second currency instead of adding it to the first", () => {
    renderWithIntl(
      <GroupStatistics
        stats={stats({
          currencies: ["EUR", "CHF"],
          ranges: [
            { key: "3m", granularity: "week", months: 3, currencies: [] },
            {
              key: "1y",
              granularity: "month",
              months: 12,
              currencies: [
                currency(),
                currency({ currency: "CHF", entryCount: 7 }),
              ],
            },
            { key: "all", granularity: "month", months: 18, currencies: [] },
          ],
        })}
      />,
    );

    expect(screen.getByText("EUR")).toBeInTheDocument();
    expect(screen.getByText("CHF")).toBeInTheDocument();
    expect(screen.getByText("96")).toBeInTheDocument();
    expect(screen.getByText("7")).toBeInTheDocument();
  });

  it("says so when a window holds nothing", () => {
    renderWithIntl(
      <GroupStatistics
        stats={stats({
          ranges: [
            { key: "3m", granularity: "week", months: 3, currencies: [] },
            { key: "1y", granularity: "month", months: 12, currencies: [] },
            { key: "all", granularity: "month", months: 18, currencies: [] },
          ],
        })}
      />,
    );

    expect(screen.getByText("Nothing to report yet")).toBeInTheDocument();
  });

  // `definition-list` and `dlitem` in axe: a term or a value belongs to the
  // list itself or to one group directly inside it, with nothing else there.
  it("nests every term and value the way a definition list allows", () => {
    const { container } = renderWithIntl(<GroupStatistics stats={stats()} />);

    for (const list of container.querySelectorAll("dl")) {
      for (const group of list.children) {
        expect(group.tagName).toBe("DIV");
        for (const child of group.children) {
          expect(["DT", "DD"]).toContain(child.tagName);
        }
      }
    }
  });

  // A group a week old has one bucket, which must not fill the card and
  // whose label belongs under it rather than at the left edge.
  it("keeps a single bucket narrow and labels it in the middle", () => {
    const one = currency({
      buckets: [{ start: "2026-07-01", amount: "1000", entryCount: 1 }],
      bucketMean: "1000",
      trendPercent: null,
    });
    const { container } = renderWithIntl(
      <GroupStatistics
        stats={stats({
          ranges: [
            { key: "1y", granularity: "month", months: 1, currencies: [one] },
          ],
        })}
      />,
    );

    const line = container.querySelector('[data-slot="mean-line"]')!;
    expect(line.nextElementSibling?.firstElementChild).toHaveClass("max-w-14");
    const axis = line.closest('[role="img"]')!.parentElement!.parentElement!;
    expect(axis.querySelector(".justify-around")?.children).toHaveLength(1);
  });

  it("reports the all-time records under their own heading", () => {
    renderWithIntl(<GroupStatistics stats={stats()} />);

    expect(screen.getByText("Records")).toBeInTheDocument();
    expect(screen.getByText("Biggest single bill")).toBeInTheDocument();
    expect(screen.getByText(/paid by Nora/)).toBeInTheDocument();
    expect(screen.getByText("34 days")).toBeInTheDocument();
    expect(screen.getByText("23 days")).toBeInTheDocument();
  });
});

/**
 * From `lg` up the cards stand two to a row under the four figures. The grid
 * is the same cards in the same order, so all a test can usefully hold is that
 * the screen is asked for the room, and that nothing is laid out side by side
 * below `lg` — the phone's column is the one every other test here reads.
 */
describe("the group statistics at a desk's width", () => {
  it("asks for the wide column and keeps every grid for lg and up", () => {
    const { container } = renderWithIntl(<GroupStatistics stats={stats()} />);

    const section = container.querySelector<HTMLElement>(
      'section[data-layout="wide"]',
    );
    expect(section).not.toBeNull();

    const figures = screen.getByText("Total spent").closest("dl")!;
    const block = figures.parentElement!;
    // Two figures to a row on a phone, four from `lg`.
    expect(figures.className).toMatch(/(^|\s)grid-cols-2(\s|$)/);
    expect(figures.className).toMatch(/(^|\s)lg:grid-cols-4(\s|$)/);
    // The block is one column on a phone; its grid waits for `lg`.
    expect(block.className).toMatch(/(^|\s)flex-col(\s|$)/);
    for (const name of block.className.split(/\s+/)) {
      if (name.includes("grid")) expect(name).toMatch(/^lg:/);
    }
  });
});
