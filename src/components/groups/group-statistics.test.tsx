import { useSyncExternalStore } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { FormatPreferencesProvider } from "@/i18n/format-context";
import type { GroupStatsEntryFact } from "@/modules/groups/group-stats";
import {
  computeSpendingReport,
  spendingReportView,
  type SpendingReportInput,
} from "@/modules/groups/spending-report";
import { GroupStatistics } from "./group-statistics";
import { scaleOf } from "./statistics/spend-chart";

/**
 * The statistics page, at the level a person uses it.
 *
 * The arithmetic is `spending-report.test.ts`'s. The reports here are computed
 * by it rather than written out, so a page cannot pass against a report the
 * server would never send.
 *
 * The page keeps its choices in the address, with `history.replaceState`, and
 * reads them back through `useSearchParams`; the stand-in below is backed by
 * the real address so that both halves are run.
 */
const listeners = new Set<() => void>();
const replaceState = window.history.replaceState.bind(window.history);
window.history.replaceState = (
  ...args: Parameters<History["replaceState"]>
) => {
  replaceState(...args);
  for (const notify of listeners) notify();
};

vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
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
}));

beforeEach(() => {
  replaceState(null, "", "/groups/g1/stats");
});

let sequence = 0;

function spend(
  expenseDate: string,
  amount: bigint,
  overrides: Partial<GroupStatsEntryFact> = {},
): GroupStatsEntryFact {
  sequence += 1;
  const third = amount / 3n;
  return {
    id: `e${sequence}`,
    description: "Groceries",
    category: "groceries",
    subcategory: null,
    direction: "out",
    expenseDate,
    createdAt: new Date(`${expenseDate}T10:00:00Z`),
    currency: "EUR",
    payers: [{ participantId: "nora", amount }],
    shares: [
      { participantId: "nora", amount: amount - third * 2n },
      { participantId: "ines", amount: third },
      { participantId: "tomas", amount: third },
    ],
    ...overrides,
  };
}

/** Eight quiet months of 2026, then a roof in July that dwarfs them. */
function house(): GroupStatsEntryFact[] {
  return [
    spend("2025-02-05", 60000n),
    ...["01", "02", "03", "04", "05", "06", "07", "08"].map((month) =>
      spend(`2026-${month}-05`, 3000n),
    ),
    spend("2026-07-14", 900000n, {
      id: "roof",
      description: "Roof",
      category: "home",
      subcategory: "repairs",
    }),
    spend("2026-07-20", 9000n, {
      category: "home",
      subcategory: "electricity",
      payers: [{ participantId: "ines", amount: 9000n }],
    }),
    spend("2026-07-21", 600n, { category: "home", subcategory: null }),
  ];
}

function open(
  facts: readonly GroupStatsEntryFact[],
  overrides: Partial<SpendingReportInput> = {},
  locale: "en" | "fr" = "en",
) {
  const input: SpendingReportInput = {
    facts,
    settlements: [],
    names: new Map([
      ["nora", "Nora"],
      ["ines", "Inès"],
      ["tomas", "Tomas"],
    ]),
    memberIds: ["nora", "ines", "tomas"],
    selfParticipantId: "nora",
    timezone: "Europe/Zurich",
    now: new Date("2026-08-21T12:00:00Z"),
    ...overrides,
  };
  return renderWithIntl(
    <FormatPreferencesProvider
      value={{
        dateFormat: "auto",
        numberFormat: "auto",
        formatLocale: locale,
        timeZone: "UTC",
      }}
    >
      <GroupStatistics
        groupId="g1"
        report={spendingReportView(computeSpendingReport(input))}
        selfParticipantId={input.selfParticipantId}
      />
    </FormatPreferencesProvider>,
    { locale },
  );
}

const card = (name: string) => screen.getByRole("region", { name });
/** The figure over the double rule. */
const total = () =>
  within(card("Spent by the group")).getByRole("heading").nextElementSibling;
const bar = (name: RegExp) => screen.getByRole("radio", { name });
const readout = () =>
  document.querySelector<HTMLElement>('[data-slot="readout"]')!;
const tip = () =>
  document.querySelector<HTMLElement>('[data-slot="chart-tip"]');
/** A link's path and its query, whatever order the query is written in. */
function target(link: HTMLElement) {
  const url = new URL(link.getAttribute("href")!, "http://x");
  return {
    path: url.pathname,
    query: Object.fromEntries(url.searchParams),
  };
}

describe("the period", () => {
  it("opens on twelve months, says which days, and keeps a choice in the address", async () => {
    const user = userEvent.setup();
    open(house());

    expect(
      screen.getByText("From September 1, 2025 to August 21, 2026"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "12 months" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await user.click(screen.getByRole("button", { name: "All" }));
    expect(window.location.search).toBe("?period=all");
    expect(
      screen.getByText("From February 5, 2025 to August 21, 2026"),
    ).toBeInTheDocument();

    // The default is the bare address.
    await user.click(screen.getByRole("button", { name: "12 months" }));
    expect(window.location.search).toBe("");
  });

  it("reads the address, and falls back when it names nothing here", () => {
    replaceState(null, "", "/groups/g1/stats?period=2025");
    const first = open(house());
    expect(total()).toHaveTextContent("€600.00");
    expect(screen.getByText("1 expense.")).toBeInTheDocument();
    first.unmount();

    replaceState(null, "", "/groups/g1/stats?period=1997&currency=XXX&bar=x");
    open(house());
    expect(screen.getByRole("button", { name: "12 months" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("offers every year with spending in it", async () => {
    const user = userEvent.setup();
    open(house());
    await user.click(
      screen.getByRole("button", { name: "2026, choose a year" }),
    );
    await user.click(
      await screen.findByRole("menuitemradio", { name: "2025" }),
    );
    expect(window.location.search).toBe("?period=2025");
  });

  it("says the year once when both ends are in it", () => {
    replaceState(null, "", "/groups/g1/stats?period=2026");
    open(house());
    expect(
      screen.getByText("From January 1 to August 21, 2026"),
    ).toBeInTheDocument();
  });
});

describe("the total", () => {
  it("says what made it that much, and how it compares", () => {
    replaceState(null, "", "/groups/g1/stats?period=2026");
    open(house());
    expect(total()).toHaveTextContent("€9,336.00");
    expect(
      screen.getByText("July makes up 98% of the total."),
    ).toBeInTheDocument();
  });

  it("compares in times, not in thousands of percent", () => {
    replaceState(null, "", "/groups/g1/stats?period=2026");
    open([spend("2025-01-02", 60000n), ...house()]);
    expect(
      screen.getByText(
        /That is 7.8 times what it was by the same date in 2025/,
      ),
    ).toBeInTheDocument();
  });

  it("leaves out the reader's figures when they are not in the group", () => {
    open(house(), { selfParticipantId: null });
    expect(screen.queryByText("Your share")).toBeNull();
    expect(screen.queryByText("You")).toBeNull();
  });

  it("opens what the reader paid", () => {
    replaceState(null, "", "/groups/g1/stats?period=2026");
    open(house());
    const paid = screen.getByRole("link", { name: /^You paid/ });
    expect(target(paid)).toEqual({
      path: "/groups/g1/expenses",
      query: {
        kind: "expense",
        by: "nora",
        when: "custom",
        from: "2026-01-01",
        to: "2026-08-21",
      },
    });
  });
});

it("writes the second of two months small where the language does", () => {
  replaceState(null, "", "/groups/g1/stats?period=2026");
  open([...house(), spend("2026-05-09", 920000n)], {}, "fr");
  expect(
    screen.getByText(/^Mai et juillet font 9\d\s% du total\./),
  ).toBeInTheDocument();
});

describe("the chart", () => {
  it("shows a tooltip under a mouse and takes it away again", async () => {
    const user = userEvent.setup();
    open(house());
    expect(tip()).toBeNull();

    await user.hover(bar(/^July 2026/));
    expect(tip()).toHaveTextContent("July 2026, 4 expenses");
    expect(tip()).toHaveTextContent("€9,126.00");
    expect(tip()).toHaveTextContent("Mostly: Roof");
    // Looking is not choosing.
    expect(window.location.search).toBe("");

    await user.unhover(bar(/^July 2026/));
    expect(tip()).toBeNull();
  });

  it("shows it to the keyboard, which moves between the bars", async () => {
    const user = userEvent.setup();
    open(house());
    const july = bar(/^July 2026/);
    // The pressed bar is the chart's one stop on the Tab key.
    expect(july).toHaveAttribute("tabindex", "0");
    expect(bar(/^June 2026/)).toHaveAttribute("tabindex", "-1");

    act(() => july.focus());
    expect(tip()).toHaveTextContent("July 2026");
    await user.keyboard("{ArrowLeft}");
    expect(bar(/^June 2026/)).toHaveFocus();
    expect(tip()).toHaveTextContent("June 2026");
    await user.keyboard("{Escape}");
    expect(tip()).toBeNull();
  });

  it("shows a finger the line under the chart and no tooltip", () => {
    open(house());
    const june = bar(/^June 2026/);
    fireEvent.pointerDown(june, { pointerType: "touch" });
    fireEvent.pointerEnter(june, { pointerType: "touch" });
    fireEvent.focus(june);
    fireEvent.click(june);
    expect(tip()).toBeNull();
    expect(readout()).toHaveTextContent("June 2026");
  });

  it("starts on the highest bar, and a pressed one opens its own expenses", async () => {
    const user = userEvent.setup();
    open(house());
    expect(readout()).toHaveTextContent("July 2026");
    expect(readout()).toHaveTextContent("Mostly: Roof");

    await user.click(bar(/^August 2026/));
    expect(bar(/^August 2026/)).toBeChecked();
    expect(window.location.search).toBe("?bar=2026-08-01");
    // One entry is named without being called most of itself.
    expect(readout()).toHaveTextContent("Groceries");
    expect(readout()).not.toHaveTextContent("Mostly");

    const link = within(readout()).getByRole("link", {
      name: "See the expense",
    });
    // The month as far as the period goes: today, not the 31st.
    expect(target(link).query).toEqual({
      kind: "expense",
      when: "custom",
      from: "2026-08-01",
      to: "2026-08-21",
    });
  });

  it("offers no list for a month with nothing in it", async () => {
    const user = userEvent.setup();
    open(house());
    await user.click(bar(/^October 2025/));
    expect(readout()).toHaveTextContent("October 2025");
    expect(within(readout()).queryByRole("link")).toBeNull();
  });

  it("names each bar with its amount and its count for a screen reader", () => {
    open(house());
    expect(
      screen.getByRole("radio", { name: "July 2026, €9,126.00, 4 expenses" }),
    ).toBeInTheDocument();
  });

  it("draws one to four lines, at round amounts, in any currency", () => {
    const at = (amount: string, currency: string) =>
      scaleOf([{ amount }], currency).ticks.map(String);
    expect(at("10487450", "CHF")).toEqual(["5000000", "10000000"]);
    expect(at("912600", "EUR")).toEqual([
      "200000",
      "400000",
      "600000",
      "800000",
    ]);
    expect(at("29000", "JPY")).toEqual(["10000", "20000", "30000"]);
    expect(at("40", "EUR")).toEqual([]);
    expect(at("0", "EUR")).toEqual([]);
  });
});

describe("where the money goes", () => {
  it("opens a category that is nearly everything, and folds the rest", async () => {
    const user = userEvent.setup();
    replaceState(null, "", "/groups/g1/stats?period=2026");
    open([
      ...house(),
      spend("2026-07-22", 200n, { category: "transport" }),
      spend("2026-07-22", 1n, { category: null }),
    ]);
    const where = card("Where the money goes");

    expect(
      within(where).getByRole("button", { name: /^Home/ }),
    ).toHaveAttribute("aria-expanded", "true");
    const repairs = within(where).getByRole("link", { name: /^Repairs/ });
    expect(target(repairs).query).toMatchObject({
      kind: "expense",
      sub: "home.repairs",
    });
    expect(within(where).getByText("No subcategory")).toBeInTheDocument();
    expect(
      target(within(where).getByRole("link", { name: "Everything in Home" }))
        .query,
    ).toMatchObject({ cat: "home" });

    expect(within(where).queryByText("Transport")).toBeNull();
    await user.click(
      within(where).getByRole("button", { name: /^The rest, 3 categories/ }),
    );
    // A real amount is never 0%.
    const unfiled = within(where).getByRole("link", { name: /^Not filed/ });
    expect(unfiled).toHaveTextContent("< 0.1%");
    // Expenses only: repayments have no category either.
    expect(target(unfiled).query).toMatchObject({ cat: "", kind: "expense" });
  });

  it("ranks them on bars when no one category is the story", () => {
    replaceState(null, "", "/groups/g1/stats?period=2025");
    open([
      spend("2025-02-05", 60000n),
      spend("2025-02-06", 30000n, { category: "home", subcategory: "rent" }),
      spend("2026-08-01", 1n),
    ]);
    const where = card("Where the money goes");
    const bars = [
      ...where.querySelectorAll<HTMLElement>('[data-slot="category-bar"]'),
    ].map((one) => one.style.width);
    expect(bars).toEqual(["100%", "50%"]);
    expect(
      within(where).getByRole("button", { name: /^Home/ }),
    ).toHaveAttribute("aria-expanded", "false");
    expect(
      target(within(where).getByRole("link", { name: /^Groceries/ })),
    ).toMatchObject({ query: { cat: "groceries" } });
  });
});

describe("who paid", () => {
  it("says how far each is from their share, in words and with no money colour", () => {
    replaceState(null, "", "/groups/g1/stats?period=2026");
    open(house());
    const who = card("Who paid");
    const rows = within(who).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("You");
    expect(rows[0]).toHaveTextContent("more than your share");
    expect(rows[1]).toHaveTextContent("Inès");
    expect(rows[1]).toHaveTextContent("less than their share");
    expect(who.innerHTML).not.toMatch(/positive|negative/);
    expect(who).not.toHaveTextContent(/[+−-]\s?\d/);

    expect(target(within(rows[1]).getByRole("link")).path).toBe(
      "/groups/g1/members/ines",
    );
    expect(
      target(within(who).getByRole("link", { name: "See who owes what today" }))
        .path,
    ).toBe("/groups/g1");
  });

  it("closes on the total, which is the page's", () => {
    replaceState(null, "", "/groups/g1/stats?period=2026");
    open(house());
    expect(within(card("Who paid")).getByText("€9,336.00")).toBeInTheDocument();
  });

  it("keeps the reader in sight in a crowd", async () => {
    const user = userEvent.setup();
    const crowd = Array.from({ length: 12 }, (_, index) => `p${index}`);
    open(
      [
        ...house(),
        ...crowd.map((participantId, index) =>
          spend("2026-07-01", 10000n + BigInt(index), {
            payers: [{ participantId, amount: 10000n + BigInt(index) }],
          }),
        ),
      ],
      {
        memberIds: ["tomas", "nora", "ines", ...crowd],
        names: new Map(
          ["tomas", "nora", "ines", ...crowd].map((id) => [id, `Name ${id}`]),
        ),
        selfParticipantId: "tomas",
      },
    );
    const who = card("Who paid");
    expect(within(who).getAllByRole("listitem")).toHaveLength(6);
    expect(within(who).getByText("You")).toBeInTheDocument();
    await user.click(
      within(who).getByRole("button", { name: "Show all 15 people" }),
    );
    expect(within(who).getAllByRole("listitem")).toHaveLength(15);
  });
});

describe("the largest expenses", () => {
  it("opens each one, and the whole list largest first", () => {
    replaceState(null, "", "/groups/g1/stats?period=2026");
    open(house());
    const largest = card("Largest expenses");
    const [roof] = within(largest).getAllByRole("listitem");
    expect(roof).toHaveTextContent("Roof");
    expect(roof).toHaveTextContent("Home, Repairs · paid by you");
    expect(target(within(roof).getByRole("link")).path).toBe(
      "/groups/g1/expenses/roof",
    );
    expect(
      target(
        within(largest).getByRole("link", {
          name: "See all 11, largest first",
        }),
      ).query,
    ).toMatchObject({ sort: "largest", from: "2026-01-01" });
  });
});

describe("a trip with a handful of expenses", () => {
  it("is a total, the categories and the people", () => {
    open([
      spend("2024-06-12", 24000n, { category: "lodging" }),
      spend("2024-06-13", 9600n),
      spend("2024-06-14", 5400n),
    ]);
    expect(
      screen.getByText("3 expenses, from June 12 to June 14, 2024."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Period" })).toBeNull();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.queryByText("Per person and month")).toBeNull();
    expect(screen.queryByText("Largest expenses")).toBeNull();
    expect(card("Where the money goes")).toBeInTheDocument();
    expect(card("Who paid")).toBeInTheDocument();
  });
});

it("says since when, for a group still at it", () => {
  open([spend("2026-08-12", 24000n), spend("2026-08-13", 9600n)]);
  expect(
    screen.getByText("2 expenses since August 12, 2026."),
  ).toBeInTheDocument();
});

describe("several currencies", () => {
  const both = () => [
    ...house(),
    ...house().map((fact) => ({
      ...fact,
      id: `${fact.id}-yen`,
      currency: "JPY",
      payers: fact.payers.map((one) => ({ ...one, amount: one.amount * 2n })),
    })),
  ];

  it("shows one at a time, and every total", async () => {
    const user = userEvent.setup();
    replaceState(null, "", "/groups/g1/stats?period=2026");
    open(both(), { leadCurrency: "EUR" });
    const choice = screen.getByRole("radiogroup", { name: "Currency" });
    expect(choice).toHaveTextContent("€9,336.00");
    expect(choice).toHaveTextContent("¥1,867,200");
    expect(card("Spent by the group")).not.toHaveTextContent("¥");

    await user.click(within(choice).getByRole("radio", { name: /^JPY/ }));
    expect(card("Spent by the group")).toHaveTextContent("¥1,867,200");
    expect(card("Spent by the group")).not.toHaveTextContent("€");
    expect(window.location.search).toBe("?period=2026&currency=JPY");
  });

  it("promises no number of expenses, since the list holds both", () => {
    open(both(), { leadCurrency: "EUR" });
    expect(within(readout()).getByRole("link")).toHaveTextContent(
      "See the expenses",
    );
    expect(
      screen.getByRole("link", { name: "See them all, largest first" }),
    ).toBeInTheDocument();
  });
});

it("opens income and repayments, and shows neither when there is none", () => {
  const { unmount } = open(house());
  expect(screen.queryByText("Income")).toBeNull();
  expect(screen.queryByText("Repayments")).toBeNull();
  unmount();

  open([...house(), spend("2026-07-01", 500n, { direction: "in" })], {
    settlements: [
      {
        id: "s1",
        settledOn: "2026-07-02",
        createdAt: new Date("2026-07-02T10:00:00Z"),
        currency: "EUR",
        fromParticipantId: "ines",
        toParticipantId: "nora",
        amount: 700n,
      },
    ],
  });
  expect(
    target(screen.getByRole("link", { name: /^Income/ })).query,
  ).toMatchObject({ kind: "revenue" });
  expect(
    target(screen.getByRole("link", { name: /^Repayments/ })).query,
  ).toMatchObject({ kind: "settlement" });
});

it("says so when nothing has been spent", () => {
  open([]);
  expect(screen.getByText("Nothing to report yet")).toBeInTheDocument();
});

// `definition-list` and `dlitem` in axe: a term or a value belongs to the list
// itself or to one group directly inside it, with nothing else there.
it("nests every term and value the way a definition list allows", () => {
  const { container } = open(house());
  const lists = container.querySelectorAll("dl");
  expect(lists.length).toBeGreaterThan(0);
  for (const list of lists) {
    for (const group of list.children) {
      expect(group.tagName).toBe("DIV");
      for (const child of group.children) {
        expect(["DT", "DD"]).toContain(child.tagName);
      }
    }
  }
});

it.each(["fr", "de"] as const)(
  "reads in %s without a missing string",
  (locale) => {
    const report = spendingReportView(
      computeSpendingReport({
        facts: house(),
        settlements: [],
        names: new Map([["nora", "Nora"]]),
        memberIds: ["nora"],
        selfParticipantId: "nora",
        timezone: "Europe/Zurich",
        now: new Date("2026-08-21T12:00:00Z"),
      }),
    );
    const { container } = renderWithIntl(
      <GroupStatistics groupId="g1" report={report} selfParticipantId="nora" />,
      { locale, area: "group" },
    );
    expect(container.textContent).not.toMatch(/groupStats\.|expenses\.cat/);
  },
);
