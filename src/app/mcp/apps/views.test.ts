// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BALANCES_HTML, ENTRY_HTML, OVERVIEW_HTML } from "./html";

/**
 * The views as a host runs them: the very script each document ships, in a
 * document, talking to a stand-in host over `postMessage`.
 *
 * The host here is a fake `window.parent` that records what the view sends
 * and answers through `message` events whose `source` is itself — which is
 * the one thing the view checks before it believes a message. Everything the
 * view draws comes from the `structuredContent` the host hands it, so that is
 * where the hostile names go: a member called `<img src=x onerror=…>` has to
 * come out as those characters, and nothing else.
 */

interface Sent {
  jsonrpc: "2.0";
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
}

const HOSTILE = '<img src=x onerror="window.__pwned=1">';
const SCRIPTED = "</span><script>window.__pwned=2</script>";

function scriptOf(html: string): string {
  const match = /<script>([\s\S]*?)<\/script>/.exec(html);
  if (!match) throw new Error("no script");
  return match[1]!;
}

/** A host: what the view sent it, and a way to answer. */
function frame(html: string) {
  const sent: Sent[] = [];
  const host = { postMessage: (message: Sent) => sent.push(message) };
  Object.defineProperty(window, "parent", { value: host, configurable: true });
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("lang");
  document.body.replaceChildren();
  const main = document.createElement("main");
  main.id = "view";
  document.body.append(main);
  new Function(scriptOf(html))();

  const deliver = async (data: unknown, source: unknown = host) => {
    window.dispatchEvent(
      new MessageEvent("message", { data, source: source as Window }),
    );
    // Let the view's promise callbacks run.
    await new Promise((resolve) => setTimeout(resolve, 0));
  };

  return {
    sent,
    main,
    deliver,
    /** Answers `ui/initialize` as a host with these capabilities would. */
    async initialize(
      hostCapabilities: Record<string, unknown> = {},
      hostContext: Record<string, unknown> = {},
    ) {
      const asked = sent.find((message) => message.method === "ui/initialize");
      expect(asked).toBeDefined();
      await deliver({
        jsonrpc: "2.0",
        id: asked!.id,
        result: {
          protocolVersion: "2026-01-26",
          hostInfo: { name: "test-host", version: "0" },
          hostCapabilities,
          hostContext,
        },
      });
    },
    result(structuredContent: unknown, extra: Record<string, unknown> = {}) {
      return deliver({
        jsonrpc: "2.0",
        method: "ui/notifications/tool-result",
        params: {
          content: [{ type: "text", text: JSON.stringify(structuredContent) }],
          structuredContent,
          ...extra,
        },
      });
    },
  };
}

const TYPED_BY_MEMBERS = "Group names … typed by members.";

const GROUP = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  name: `Lisbon ${HOSTILE}`,
  archived: false,
  timezone: "Europe/Lisbon",
  baseCurrency: "EUR",
  currencyMode: "separate",
  you: { memberId: "m-ada", role: "owner" },
  members: [
    { id: "m-ada", name: "Ada" },
    { id: "m-ben", name: HOSTILE },
    { id: "m-cy", name: SCRIPTED },
  ],
  expenses: 3,
  firstExpense: "2026-12-01",
  lastExpense: "2026-12-10",
  currencies: [
    {
      currency: "EUR",
      totalSpent: "90.00 EUR",
      yourBalance: "+12.50 EUR",
      balances: [
        {
          member: "Ada",
          memberId: "m-ada",
          balance: "+12.50 EUR",
          isYou: true,
        },
        {
          member: HOSTILE,
          memberId: "m-ben",
          balance: "-12.50 EUR",
          isYou: false,
        },
        {
          member: SCRIPTED,
          memberId: "m-cy",
          balance: "0.00 EUR",
          isYou: false,
        },
      ],
      repaymentsThatSettleIt: [
        {
          from: HOSTILE,
          fromId: "m-ben",
          to: "Ada",
          toId: "m-ada",
          amount: "12.50 EUR",
        },
      ],
    },
  ],
  spending: [],
  note: "Balances: positive = owed money, negative = owes money.",
  untrustedText: TYPED_BY_MEMBERS,
};

const EXPENSE = {
  group: {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    name: `Flat ${HOSTILE}`,
  },
  created: {
    id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    description: `Dinner ${SCRIPTED}`,
    amount: "63.90 EUR",
    date: "2026-12-14",
    category: "restaurants",
    paidBy: [{ member: HOSTILE, memberId: "m-ben", amount: "63.90 EUR" }],
    splitMethod: "equal",
    sharedBy: [
      { member: "Ada", memberId: "m-ada", owes: "31.95 EUR" },
      { member: HOSTILE, memberId: "m-ben", owes: "31.95 EUR" },
    ],
  },
  groupNotified: true,
  undo: 'balancia_delete_entry with kind "expense" and id eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  untrustedText: TYPED_BY_MEMBERS,
};

const REPAYMENT = {
  group: { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", name: "Flat" },
  created: {
    id: "rrrrrrrr-rrrr-4rrr-8rrr-rrrrrrrrrrrr",
    kind: "repayment",
    from: HOSTILE,
    fromId: "m-ben",
    to: "Ada",
    toId: "m-ada",
    amount: "20.00 EUR",
    date: "2026-12-14",
    paymentMethod: "cash",
  },
  recipientNotified: true,
  undo: "…",
  untrustedText: TYPED_BY_MEMBERS,
};

const OVERVIEW = {
  groups: [
    {
      id: "g-flat",
      name: `Flat ${HOSTILE}`,
      status: "owes",
      balances: ["-750.00 EUR"],
      owesTo: "Clémence",
      members: 3,
      yourRole: "member",
      baseCurrency: "EUR",
      lastActivity: "2026-12-10T09:00:00.000Z",
      icon: "house",
      iconColor: "blue",
      settleWith: [
        { member: "Clémence", memberId: "m-cl", balance: "-750.00 EUR" },
      ],
      settleWithMore: 0,
      expenses: 4,
      totalSpent: ["2250.00 EUR"],
    },
    {
      id: "g-lisbon",
      name: "Lisbon",
      status: "owed",
      balances: ["+42.00 EUR"],
      owesTo: null,
      members: 5,
      yourRole: "owner",
      baseCurrency: "EUR",
      lastActivity: "2026-12-09T09:00:00.000Z",
      icon: "plane",
      iconColor: "not-a-colour",
      settleWith: [
        { member: SCRIPTED, memberId: "m-ben", balance: "+30.00 EUR" },
        { member: "Ravi", memberId: "m-ravi", balance: "+8.00 EUR" },
        { member: "Jonas", memberId: "m-jo", balance: "+4.00 EUR" },
      ],
      settleWithMore: 1,
      expenses: 12,
      totalSpent: ["610.00 EUR"],
    },
    {
      id: "g-dinner",
      name: "Dinner",
      status: "settled",
      balances: [],
      owesTo: null,
      members: 2,
      yourRole: "owner",
      baseCurrency: "EUR",
      lastActivity: "2026-11-02T09:00:00.000Z",
      icon: null,
      iconColor: null,
      settleWith: [],
      settleWithMore: 0,
      expenses: 2,
      totalSpent: ["90.00 EUR"],
    },
  ],
  note: "Balances: positive = you are owed, negative = you owe.",
  untrustedText: TYPED_BY_MEMBERS,
};

/** Nothing a member typed may have become an element or run. */
function expectNoMarkupFromMembers(main: HTMLElement) {
  expect(main.querySelector("img, script, iframe, object")).toBeNull();
  expect(document.querySelector("img")).toBeNull();
  expect((window as unknown as { __pwned?: unknown }).__pwned).toBeUndefined();
  for (const element of main.querySelectorAll("*")) {
    for (const attribute of element.getAttributeNames()) {
      expect(attribute).toMatch(/^(class|type|role|disabled)$/);
    }
  }
}

beforeEach(() => {
  delete (window as unknown as { __pwned?: unknown }).__pwned;
});
afterEach(() => {
  document.body.replaceChildren();
});

describe("the conversation with the host", () => {
  it("asks to initialise, then says it has, as the extension orders it", async () => {
    const view = frame(BALANCES_HTML);
    expect(view.sent[0]).toMatchObject({
      jsonrpc: "2.0",
      method: "ui/initialize",
      params: { protocolVersion: "2026-01-26", appCapabilities: {} },
    });
    expect(
      view.sent.some((m) => m.method === "ui/notifications/initialized"),
    ).toBe(false);
    await view.initialize();
    expect(
      view.sent.filter((m) => m.method === "ui/notifications/initialized"),
    ).toHaveLength(1);
  });

  it("believes only the window that framed it", async () => {
    const view = frame(BALANCES_HTML);
    await view.initialize();
    const stranger = { postMessage: () => {} };
    await view.deliver(
      {
        jsonrpc: "2.0",
        method: "ui/notifications/tool-result",
        params: { structuredContent: GROUP },
      },
      stranger,
    );
    expect(view.main.textContent).toBe("");
  });

  it("answers the host's teardown", async () => {
    const view = frame(BALANCES_HTML);
    await view.initialize();
    await view.deliver({
      jsonrpc: "2.0",
      id: 99,
      method: "ui/resource-teardown",
      params: { reason: "closed" },
    });
    expect(view.sent).toContainEqual({ jsonrpc: "2.0", id: 99, result: {} });
  });

  it("takes the host's theme when it gives one", async () => {
    const view = frame(BALANCES_HTML);
    await view.initialize({}, { theme: "dark" });
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    await view.deliver({
      jsonrpc: "2.0",
      method: "ui/notifications/host-context-changed",
      params: { theme: "light" },
    });
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });

  it("draws from structuredContent and never from the text block", async () => {
    const view = frame(BALANCES_HTML);
    await view.initialize();
    await view.deliver({
      jsonrpc: "2.0",
      method: "ui/notifications/tool-result",
      params: { content: [{ type: "text", text: JSON.stringify(GROUP) }] },
    });
    expect(view.main.textContent).not.toContain("Lisbon");
    expect(view.main.textContent).toMatch(/Nothing to show/);
  });
});

describe("the balances view", () => {
  it("writes every name as the characters typed, never as markup", async () => {
    const view = frame(BALANCES_HTML);
    await view.initialize();
    await view.result(GROUP);
    expectNoMarkupFromMembers(view.main);
    expect(view.main.querySelector("h1")?.textContent).toBe(GROUP.name);
    const names = [...view.main.querySelectorAll(".name")].map(
      (node) => node.textContent,
    );
    expect(names).toContain(HOSTILE);
    expect(names).toContain(SCRIPTED);
  });

  it("gives every balance a sign, a word and its tone", async () => {
    const view = frame(BALANCES_HTML);
    await view.initialize();
    await view.result(GROUP);
    const rows = [
      ...view.main.querySelectorAll("section")[0]!.querySelectorAll("li"),
    ];

    const ada = rows[0]!.querySelector(".fig")!;
    expect(ada.className).toContain("positive");
    expect(ada.textContent).toBe("+ €12.50gets back");

    const ben = rows[1]!.querySelector(".fig")!;
    expect(ben.className).toContain("negative");
    expect(ben.textContent).toBe("− €12.50owes");

    const settled = rows[2]!.querySelector(".fig")!;
    expect(settled.className).toContain("neutral");
    expect(settled.textContent).toBe("Settled up");
  });

  it("marks the connected account, and only it, as you", async () => {
    const view = frame(BALANCES_HTML);
    await view.initialize();
    await view.result(GROUP);
    const pills = [...view.main.querySelectorAll(".you")];
    expect(pills).toHaveLength(1);
    expect(pills[0]!.closest("li")?.querySelector(".name")?.textContent).toBe(
      "Ada",
    );
  });

  it("says the repayments that settle it as sentences, from the reader's side", async () => {
    const view = frame(BALANCES_HTML);
    await view.initialize();
    await view.result(GROUP);
    const plan = view.main.querySelectorAll("section")[1]!;
    expect(plan.querySelector("h2")?.textContent).toBe("Suggested repayments");
    const row = plan.querySelector("li")!;
    expect(row.querySelector(".line")?.textContent).toBe(
      `${HOSTILE} pays you back`,
    );
    // The name a member typed is an element of its own, never markup.
    expect(row.querySelector(".line .name")?.textContent).toBe(HOSTILE);
    expect(row.querySelector(".fig")?.className).toContain("positive");
    expect(row.querySelector(".fig")?.textContent).toBe("+ €12.50You get back");
  });

  it("names each currency when there are several, and never adds them up", async () => {
    const view = frame(BALANCES_HTML);
    await view.initialize();
    await view.result({
      ...GROUP,
      currencies: [
        GROUP.currencies[0],
        {
          ...GROUP.currencies[0],
          currency: "CHF",
          balances: [
            {
              member: "Ada",
              memberId: "m-ada",
              balance: "-5.00 CHF",
              isYou: true,
            },
          ],
          repaymentsThatSettleIt: [],
        },
      ],
    });
    const headings = [...view.main.querySelectorAll("h2")].map(
      (node) => node.textContent,
    );
    expect(headings).toEqual([
      "Balances in EUR",
      "Suggested repayments in EUR",
      "Balances in CHF",
      "Suggested repayments in CHF",
    ]);
  });
});

describe("the entry card", () => {
  it("writes what was recorded, names as typed and never as markup", async () => {
    const view = frame(ENTRY_HTML);
    await view.initialize();
    await view.result(EXPENSE);
    expectNoMarkupFromMembers(view.main);
    expect(view.main.querySelector("h1")?.textContent).toBe(
      EXPENSE.created.description,
    );
    expect(view.main.textContent).toContain(
      `Expense added to ${EXPENSE.group.name}`,
    );
    expect(view.main.querySelector(".big")?.textContent).toBe("€63.90");
    const payer = view.main.querySelector(".av.payer")!.closest("li")!;
    expect(payer.querySelector(".name")?.textContent).toBe(HOSTILE);
    expect(payer.querySelector(".fig")?.className).toContain("paid");
  });

  it("offers no Undo when the host cannot call tools for it", async () => {
    const view = frame(ENTRY_HTML);
    await view.initialize({});
    await view.result(EXPENSE);
    expect(view.main.querySelector("button")).toBeNull();
  });

  it("asks the host to delete exactly this entry when Undo is pressed, and nothing else", async () => {
    const view = frame(ENTRY_HTML);
    await view.initialize({
      serverTools: {},
      updateModelContext: { text: {} },
    });
    await view.result(EXPENSE);
    const button = view.main.querySelector("button")!;
    expect(button.textContent).toBe("Undo");

    button.click();
    const call = view.sent.find((m) => m.method === "tools/call")!;
    expect(call.params).toEqual({
      name: "balancia_delete_entry",
      arguments: {
        group: EXPENSE.group.id,
        kind: "expense",
        id: EXPENSE.created.id,
      },
    });
    expect(button.disabled).toBe(true);

    await view.deliver({
      jsonrpc: "2.0",
      id: call.id,
      result: {
        content: [{ type: "text", text: "{}" }],
        structuredContent: {
          group: EXPENSE.group,
          deleted: { kind: "expense", id: EXPENSE.created.id },
          undo: "…",
          untrustedText: TYPED_BY_MEMBERS,
        },
      },
    });
    expect(view.main.querySelector("button")).toBeNull();
    expect(view.main.textContent).toMatch(/Undone/);

    const told = view.sent.find((m) => m.method === "ui/update-model-context");
    const said = JSON.stringify(told?.params);
    expect(said).toContain(EXPENSE.created.id);
    // Ids only: the model is never handed member-typed text by the view.
    expect(said).not.toContain("Dinner");
    expect(said).not.toContain("img");
    const methods = view.sent.map((m) => m.method).filter(Boolean);
    expect(methods.filter((m) => m === "tools/call")).toHaveLength(1);
  });

  it("says so when the server refuses, and offers Undo again", async () => {
    const view = frame(ENTRY_HTML);
    await view.initialize({ serverTools: {} });
    await view.result(EXPENSE);
    const button = view.main.querySelector("button")!;
    button.click();
    const call = view.sent.find((m) => m.method === "tools/call")!;
    await view.deliver({
      jsonrpc: "2.0",
      id: call.id,
      result: {
        isError: true,
        content: [
          {
            type: "text",
            text: `Nothing was changed: the person declined. ${HOSTILE}`,
          },
        ],
      },
    });
    expect(button.disabled).toBe(false);
    expect(view.main.textContent).toMatch(/Not undone\. Nothing was changed/);
    expectNoMarkupFromMembers(view.main);
  });

  it("draws a repayment as who paid whom, and undoes it as a repayment", async () => {
    const view = frame(ENTRY_HTML);
    await view.initialize({ serverTools: {} });
    await view.result(REPAYMENT);
    expectNoMarkupFromMembers(view.main);
    expect(view.main.querySelector(".line")?.textContent).toBe(
      `${HOSTILE} paid Ada`,
    );
    view.main.querySelector("button")!.click();
    const call = view.sent.find((m) => m.method === "tools/call")!;
    expect(call.params).toMatchObject({
      name: "balancia_delete_entry",
      arguments: { kind: "repayment", id: REPAYMENT.created.id },
    });
  });
});

describe("the groups overview", () => {
  const cardsOf = (main: HTMLElement) => [...main.querySelectorAll(".card")];
  /** What is read, with the no-break spaces the figures carry as spaces. */
  const said = (node: Element | null | undefined) =>
    node?.textContent?.replace(/\u00a0/g, " ");

  it("draws a card per group, names as typed and never as markup", async () => {
    const view = frame(OVERVIEW_HTML);
    await view.initialize();
    await view.result(OVERVIEW);
    expect(view.main.querySelector("h1")?.textContent).toBe("Your groups");
    const cards = cardsOf(view.main);
    expect(cards).toHaveLength(3);
    expect(
      cards.map((card) => card.querySelector(".gname")?.textContent),
    ).toEqual(OVERVIEW.groups.map((group) => group.name));
    expect(cards[0]!.querySelector(".sub")?.textContent).toBe("3 people");

    // The tiles are the one place the view draws SVG, from its own table.
    expect(view.main.querySelector("img, script, iframe, object")).toBeNull();
    expect(
      (window as unknown as { __pwned?: unknown }).__pwned,
    ).toBeUndefined();
    for (const element of view.main.querySelectorAll("*")) {
      const allowed = element.closest("svg")
        ? /^(viewBox|d|cx|cy|r|x|y|width|height|rx|fill)$/
        : /^(class|aria-hidden)$/;
      for (const attribute of element.getAttributeNames()) {
        expect(attribute).toMatch(allowed);
      }
    }
    const names = [...view.main.querySelectorAll(".name")].map(
      (node) => node.textContent,
    );
    expect(names).toContain(SCRIPTED);
  });

  it("says what the reader owes with a minus, a word and the owing ink", async () => {
    const view = frame(OVERVIEW_HTML);
    await view.initialize();
    await view.result(OVERVIEW);
    const flat = cardsOf(view.main)[0]!;
    const pill = flat.querySelector(".pill")!;
    expect(pill.textContent).toBe("You owe");
    expect(pill.className).toContain("negative");
    const amount = flat.querySelector(".amount")!;
    expect(amount.className).toContain("negative");
    expect(said(amount)).toBe("− €750.00");
    const row = flat.querySelector("li")!;
    expect(row.querySelector(".line")?.textContent).toBe("You owe Clémence");
    expect(row.querySelector(".fig")?.className).toContain("negative");
    expect(said(row.querySelector(".fig"))).toBe("− €750.00");
    // The group's chosen icon, in its own colour: content, not a figure.
    expect(flat.querySelector(".tile")?.className).toBe("tile blue");
    expect(flat.querySelector(".tile svg path")).not.toBeNull();
  });

  it("says what the reader is owed with a plus, a word and the owed ink", async () => {
    const view = frame(OVERVIEW_HTML);
    await view.initialize();
    await view.result(OVERVIEW);
    const lisbon = cardsOf(view.main)[1]!;
    const pill = lisbon.querySelector(".pill")!;
    expect(pill.textContent).toBe("You are owed");
    expect(pill.className).toContain("positive");
    expect(said(lisbon.querySelector(".amount"))).toBe("+ €42.00");
    const rows = [...lisbon.querySelectorAll("li")];
    expect(rows[0]!.querySelector(".line")?.textContent).toBe(
      `${SCRIPTED} owes you`,
    );
    expect(rows[0]!.querySelector(".fig")?.className).toContain("positive");
    expect(said(rows[0]!.querySelector(".fig"))).toBe("+ €30.00");
    expect(rows[3]!.textContent).toBe("and 1 other");
    // A colour the catalogue does not have falls back to the default one.
    expect(lisbon.querySelector(".tile")?.className).toBe("tile coral");
  });

  it("says a settled group in words, with what it spent, and no figure in a tone", async () => {
    const view = frame(OVERVIEW_HTML);
    await view.initialize();
    await view.result(OVERVIEW);
    const dinner = cardsOf(view.main)[2]!;
    const pill = dinner.querySelector(".pill")!;
    expect(pill.textContent).toBe("Settled");
    expect(pill.className).toBe("pill");
    expect(dinner.querySelector(".amount")).toBeNull();
    expect([...dinner.querySelectorAll("li")].map((li) => said(li))).toEqual([
      "2 expenses",
      "€90.00 spent",
    ]);
    expect(dinner.querySelector(".positive, .negative")).toBeNull();
    // No icon chosen: the initial, on a quiet tile.
    expect(dinner.querySelector(".tile")?.className).toBe("tile");
    expect(dinner.querySelector(".tile")?.textContent).toBe("D");
  });

  it("tells a group with nothing in it from a settled one, and an archived one from both", async () => {
    const view = frame(OVERVIEW_HTML);
    await view.initialize();
    const [, , dinner] = OVERVIEW.groups;
    await view.result({
      ...OVERVIEW,
      groups: [
        { ...dinner, expenses: 0, totalSpent: [] },
        { ...dinner, status: "archived", expenses: null, totalSpent: [] },
      ],
    });
    const pills = [...view.main.querySelectorAll(".pill")].map(
      (pill) => pill.textContent,
    );
    expect(pills).toEqual(["No expenses yet", "Archived"]);
    expect(view.main.querySelector("li")).toBeNull();
  });

  it("never says You owe over a figure that is owed, and words each figure", async () => {
    const view = frame(OVERVIEW_HTML);
    await view.initialize();
    const [flat] = OVERVIEW.groups;
    await view.result({
      ...OVERVIEW,
      groups: [{ ...flat, balances: ["-750.00 EUR", "+20.00 CHF"] }],
    });
    expect(view.main.querySelector(".pill")?.textContent).toBe("Needs you");
    const amounts = [...view.main.querySelectorAll(".amount")];
    expect(amounts.map(said)).toEqual([
      "− €750.00you owe",
      "+ CHF 20.00you are owed",
    ]);
  });

  it("formats figures in the host's locale", async () => {
    const view = frame(OVERVIEW_HTML);
    await view.initialize({}, { locale: "fr-FR" });
    await view.result(OVERVIEW);
    const figure = said(view.main.querySelector(".amount")) ?? "";
    expect(figure.startsWith("−")).toBe(true);
    expect(figure.replace(/\s/g, " ")).toMatch(/750,00 €$/);
  });

  it("says so when there is no group", async () => {
    const view = frame(OVERVIEW_HTML);
    await view.initialize();
    await view.result({ ...OVERVIEW, groups: [] });
    expect(view.main.querySelector(".card")).toBeNull();
    expect(view.main.querySelector(".empty")?.textContent).toBe(
      "Nothing here yet",
    );
  });
});

describe("in the host's language", () => {
  /** What is read, every kind of space a figure carries as a plain one. */
  const said = (node: Element | null | undefined) =>
    node?.textContent?.replace(/[  ]/g, " ");
  const headings = (main: HTMLElement) =>
    [...main.querySelectorAll("h2")].map((node) => node.textContent);

  it("draws the balances in French, names still as typed", async () => {
    const view = frame(BALANCES_HTML);
    await view.initialize({}, { locale: "fr-FR" });
    await view.result(GROUP);
    expect(document.documentElement.lang).toBe("fr");
    expect(view.main.querySelector(".sub")?.textContent).toBe("3 personnes");
    expect(headings(view.main)).toEqual(["Soldes", "Remboursements proposés"]);
    const rows = [
      ...view.main.querySelectorAll("section")[0]!.querySelectorAll("li"),
    ];
    expect(rows[0]!.querySelector(".you")?.textContent).toBe("toi");
    expect(said(rows[0]!.querySelector(".fig"))).toBe("+ 12,50 €récupère");
    expect(said(rows[1]!.querySelector(".fig"))).toBe("− 12,50 €doit");
    expect(rows[2]!.querySelector(".fig")?.textContent).toBe("Soldé");
    const plan = view.main.querySelectorAll("section")[1]!;
    expect(plan.querySelector(".line")?.textContent).toBe(
      `${HOSTILE} te rembourse`,
    );
    expect(said(plan.querySelector(".fig"))).toBe("+ 12,50 €Tu récupères");
    expectNoMarkupFromMembers(view.main);
  });

  it("draws the balances in German", async () => {
    const view = frame(BALANCES_HTML);
    await view.initialize({}, { locale: "de-DE" });
    await view.result({ ...GROUP, archived: true });
    expect(view.main.querySelector(".sub")?.textContent).toBe(
      "3 Personen · Archiviert",
    );
    expect(headings(view.main)).toEqual([
      "Offene Beträge",
      "Vorgeschlagene Rückzahlungen",
    ]);
    expect(view.main.querySelector(".line")?.textContent).toBe(
      `${HOSTILE} zahlt dir zurück`,
    );
  });

  it("draws an expense card in French, with the date in the host's locale", async () => {
    const view = frame(ENTRY_HTML);
    await view.initialize({ serverTools: {} }, { locale: "fr-FR" });
    await view.result(EXPENSE);
    expect(view.main.querySelector("header .sub")?.textContent).toBe(
      `Dépense ajoutée au groupe ${EXPENSE.group.name}`,
    );
    expect(said(view.main.querySelector(".big"))).toBe("63,90 €");
    expect(view.main.querySelector(".total .sub")?.textContent).toBe(
      "14 déc. 2026",
    );
    expect(headings(view.main)).toEqual(["Payé par", "Partagé entre"]);
    const button = view.main.querySelector("button")!;
    expect(button.textContent).toBe("Annuler");
    button.click();
    expect(view.main.querySelector("[role=status]")?.textContent).toBe(
      "Annulation…",
    );
    expectNoMarkupFromMembers(view.main);
  });

  it("draws a repayment card in German, and says Undo failed in German", async () => {
    const view = frame(ENTRY_HTML);
    await view.initialize({ serverTools: {} }, { locale: "de-CH" });
    await view.result(REPAYMENT);
    expect(view.main.querySelector("h1")?.textContent).toBe("Rückzahlung");
    expect(view.main.querySelector("header .sub")?.textContent).toBe(
      "Rückzahlung in Flat erfasst",
    );
    expect(headings(view.main)).toEqual(["Von → an"]);
    expect(view.main.querySelector(".line")?.textContent).toBe(
      `${HOSTILE} hat an Ada zurückgezahlt`,
    );
    const button = view.main.querySelector("button")!;
    expect(button.textContent).toBe("Rückgängig");
    button.click();
    const call = view.sent.find((m) => m.method === "tools/call")!;
    await view.deliver({
      jsonrpc: "2.0",
      id: call.id,
      error: { code: -32000, message: "gone" },
    });
    expect(view.main.querySelector("[role=status]")?.textContent).toBe(
      "Nicht rückgängig gemacht. Bitte den Assistenten, den Eintrag zu löschen.",
    );
  });

  it("tells the model in English whatever the card is written in", async () => {
    const view = frame(ENTRY_HTML);
    await view.initialize(
      { serverTools: {}, updateModelContext: { text: {} } },
      { locale: "fr-FR" },
    );
    await view.result(EXPENSE);
    view.main.querySelector("button")!.click();
    const call = view.sent.find((m) => m.method === "tools/call")!;
    await view.deliver({
      jsonrpc: "2.0",
      id: call.id,
      result: {
        content: [{ type: "text", text: "{}" }],
        structuredContent: {
          group: EXPENSE.group,
          deleted: { kind: "expense", id: EXPENSE.created.id },
        },
      },
    });
    expect(view.main.querySelector("[role=status]")?.textContent).toBe(
      "Annulé. Si c’était une erreur, l’assistant peut rétablir la transaction.",
    );
    const told = view.sent.find((m) => m.method === "ui/update-model-context");
    expect(JSON.stringify(told?.params)).toContain("The person pressed Undo");
  });

  it("draws the overview in French, plurals and all", async () => {
    const view = frame(OVERVIEW_HTML);
    await view.initialize({}, { locale: "fr-FR" });
    const [flat, lisbon, dinner] = OVERVIEW.groups;
    await view.result({
      ...OVERVIEW,
      groups: [flat, { ...lisbon, members: 1, settleWithMore: 2 }, dinner],
    });
    expect(view.main.querySelector("h1")?.textContent).toBe("Tes groupes");
    const cards = [...view.main.querySelectorAll(".card")];
    expect(
      cards.map((card) => card.querySelector(".pill")?.textContent),
    ).toEqual(["Tu dois", "On te doit", "Soldé"]);
    expect(cards[0]!.querySelector(".sub")?.textContent).toBe("3 personnes");
    expect(cards[0]!.querySelector(".line")?.textContent).toBe(
      "Tu dois de l’argent à Clémence",
    );
    expect(cards[1]!.querySelector(".sub")?.textContent).toBe("1 personne");
    expect(cards[1]!.querySelector(".line")?.textContent).toBe(
      `${SCRIPTED} te doit de l’argent`,
    );
    expect(cards[1]!.querySelector("li.sub")?.textContent).toBe("et 2 autres");
    expect([...cards[2]!.querySelectorAll("li")].map(said)).toEqual([
      "2 dépenses",
      "90,00 € dépensés",
    ]);
  });

  it("draws the overview in German, one and many", async () => {
    const view = frame(OVERVIEW_HTML);
    await view.initialize({}, { locale: "de" });
    const [flat, lisbon, dinner] = OVERVIEW.groups;
    await view.result({
      ...OVERVIEW,
      groups: [
        { ...flat, balances: ["-750.00 EUR", "+20.00 CHF"] },
        lisbon,
        { ...dinner, expenses: 1 },
      ],
    });
    expect(view.main.querySelector("h1")?.textContent).toBe("Deine Gruppen");
    const cards = [...view.main.querySelectorAll(".card")];
    expect(cards[0]!.querySelector(".pill")?.textContent).toBe("Braucht dich");
    expect(
      [...cards[0]!.querySelectorAll(".amount .word")].map(
        (word) => word.textContent,
      ),
    ).toEqual(["Du schuldest", "dir geschuldet"]);
    expect(cards[1]!.querySelector("li.sub")?.textContent).toBe(
      "und 1 weitere Person",
    );
    expect(cards[2]!.querySelector("li")?.textContent).toBe("1 Ausgabe");
  });

  it("maps a regional tag to its language", async () => {
    const view = frame(OVERVIEW_HTML);
    await view.initialize({}, { locale: "fr-CH" });
    await view.result(OVERVIEW);
    expect(document.documentElement.lang).toBe("fr");
    expect(view.main.querySelector("h1")?.textContent).toBe("Tes groupes");
    // The figure keeps the region: Swiss French writes the euro its own way.
    expect(said(view.main.querySelector(".amount"))).toBe(
      `− ${new Intl.NumberFormat("fr-CH", { style: "currency", currency: "EUR" }).format(750).replace(/[  ]/g, " ")}`,
    );
  });

  it("falls back to English for a language the app does not ship", async () => {
    const view = frame(OVERVIEW_HTML);
    await view.initialize({}, { locale: "ja-JP" });
    await view.result(OVERVIEW);
    expect(document.documentElement.lang).toBe("en");
    expect(view.main.querySelector("h1")?.textContent).toBe("Your groups");
    expect(view.main.querySelector(".pill")?.textContent).toBe("You owe");
  });

  it("redraws in the new language when the host changes it", async () => {
    const view = frame(BALANCES_HTML);
    await view.initialize({}, { locale: "en-GB" });
    await view.result(GROUP);
    expect(headings(view.main)[0]).toBe("Balances");
    await view.deliver({
      jsonrpc: "2.0",
      method: "ui/notifications/host-context-changed",
      params: { locale: "de-DE" },
    });
    expect(document.documentElement.lang).toBe("de");
    expect(headings(view.main)[0]).toBe("Offene Beträge");
  });

  it("says there is nothing to show in the host's language", async () => {
    const view = frame(ENTRY_HTML);
    await view.initialize({}, { locale: "fr" });
    await view.result(EXPENSE, { isError: true });
    expect(said(view.main.querySelector(".empty"))).toBe(
      "Rien à afficher ici : l’assistant a le détail.",
    );
  });
});
