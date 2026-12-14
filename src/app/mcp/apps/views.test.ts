// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BALANCES_HTML, ENTRY_HTML } from "./html";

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
    expect(plan.querySelector("h2")?.textContent).toBe("To settle up");
    const row = plan.querySelector("li")!;
    expect(row.querySelector(".line")?.textContent).toBe(`${HOSTILE} pays you`);
    expect(row.querySelector(".fig")?.className).toContain("positive");
    expect(row.querySelector(".fig")?.textContent).toBe("+ €12.50you get back");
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
      "To settle EUR",
      "Balances in CHF",
      "To settle CHF",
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
