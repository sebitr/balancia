import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactElement } from "react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { LiveGroupProvider } from "@/components/live/live-group";
import { DeviceActorProvider } from "@/components/offline/device-actor";
import type { listenToGroup } from "@/lib/live/listen";
import type { EntryShare } from "@/lib/live/share-entry";
import type { LiveEntry } from "@/modules/live/entry-shape";
import type { DeviceActor } from "@/lib/offline/owner";
import { AddEntryDrawer } from "./add-entry-drawer";
import { forgetCloudConsent, writeCloudConsent } from "./voice-consent";

/**
 * What the screen does, from the outside.
 *
 * These assert the behaviours the rework is *for*: the amount is typed into
 * the figure itself, the split is one row until you open it, an empty split
 * stays empty, the type switch keeps what it can and drops what it must, and
 * the primary button says what it will do.
 *
 * Rendered as the drawer rather than as the bare form, because that is what
 * ships — the title, the close and the one footer button are all part of the
 * sheet, and a form tested outside one would not have them.
 *
 * Server actions are mocked. Whether an expense is stored correctly is the
 * service layer's problem and is tested there; this is about the form.
 */

/**
 * The idempotency key every save carries, whichever way it goes out.
 *
 * Asserted by shape rather than ignored, because the shape is load-bearing:
 * the server refuses a key that is not a UUID, and a save whose key is
 * refused is a save that can be written twice if its answer goes missing. A
 * bare `expect.anything()` here would pass just as happily on `undefined`.
 */
const CLIENT_KEY = expect.stringMatching(
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
);

/**
 * What the browser reports about the network.
 *
 * `navigator.onLine` is read-only and jsdom leaves it at true, so it is
 * redefined rather than assigned. The form only ever reads it to pick which
 * path to try first — see the offline tests at the foot of this file.
 */
function setOnline(online: boolean): void {
  Object.defineProperty(navigator, "onLine", {
    value: online,
    configurable: true,
  });
}

const {
  createExpense,
  createSettlement,
  createRecurring,
  updateRecurring,
  updateExpense,
  updateSettlement,
  toSettlement,
  toExpense,
  deleteExpense,
  deleteSettlement,
  restoreExpense,
  restoreSettlement,
  upload,
  enqueue,
  success,
  failure,
  push,
  replace,
  back,
} = vi.hoisted(() => ({
  createExpense: vi.fn(),
  createSettlement: vi.fn(),
  createRecurring: vi.fn(),
  updateRecurring: vi.fn(),
  updateExpense: vi.fn(),
  updateSettlement: vi.fn(),
  toSettlement: vi.fn(),
  toExpense: vi.fn(),
  deleteExpense: vi.fn(),
  deleteSettlement: vi.fn(),
  restoreExpense: vi.fn(),
  restoreSettlement: vi.fn(),
  upload: vi.fn(),
  enqueue: vi.fn(),
  success: vi.fn(),
  failure: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
}));

const live = vi.hoisted(() => ({
  listen: vi.fn<typeof listenToGroup>(() => () => {}),
  tell: vi.fn<EntryShare["tell"]>(),
  end: vi.fn<EntryShare["end"]>(),
}));
vi.mock("@/lib/live/listen", () => ({ listenToGroup: live.listen }));
vi.mock("@/lib/live/share-entry", () => ({
  shareEntry: () => ({ tell: live.tell, end: live.end }),
}));

vi.mock("@/modules/expenses/actions", () => ({
  createExpenseAction: createExpense,
  createSettlementAction: createSettlement,
  updateExpenseAction: updateExpense,
  updateSettlementAction: updateSettlement,
  convertExpenseToSettlementAction: toSettlement,
  convertSettlementToExpenseAction: toExpense,
  deleteExpenseAction: deleteExpense,
  deleteSettlementAction: deleteSettlement,
  restoreExpenseAction: restoreExpense,
  restoreSettlementAction: restoreSettlement,
}));
const { stay, leaveRow, markSaved } = vi.hoisted(() => {
  const stay = vi.fn();
  return {
    stay,
    leaveRow: vi.fn<(id: string) => () => void>(() => stay),
    markSaved: vi.fn<(id: string) => void>(),
  };
});
vi.mock("@/components/motion/row-motion", () => ({ leaveRow }));
vi.mock("./just-saved", () => ({ markSaved }));

vi.mock("@/modules/recurring/actions", () => ({
  createRecurringAction: createRecurring,
  updateRecurringAction: updateRecurring,
}));
vi.mock("@/lib/offline/outbox", () => ({
  enqueueEntry: enqueue,
  enqueueEdit: queueEdit,
  enqueueRepayment: queueRepayment,
}));
const { queueEdit, queueRepayment } = vi.hoisted(() => ({
  queueEdit: vi.fn<(change: unknown) => Promise<void>>(async () => {}),
  queueRepayment: vi.fn<(change: unknown) => Promise<void>>(async () => {}),
}));
// jsdom has no IndexedDB, so the real ones would answer without doing
// anything. What matters here is when they are asked, and in what order.
const { saveDraft, discardDraft } = vi.hoisted(() => ({
  saveDraft: vi.fn(async () => {}),
  discardDraft: vi.fn(async () => {}),
}));
vi.mock("@/lib/offline/drafts", async (original) => ({
  ...(await original<typeof import("@/lib/offline/drafts")>()),
  saveDraft,
  discardDraft,
}));
vi.mock("@/components/expenses/upload-receipt", () => ({
  uploadReceipt: upload,
}));
// Nothing here stands in for the URL. What the drawer reads off it — a debt to
// open on, the filters of the list the reader came from — is a fact about the
// route it was opened at, and it reads it from the real `location`, which
// `renderForm` sets; a mock returning a fixed set would test nothing about
// that.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace, back, refresh: vi.fn() }),
  unstable_rethrow: () => {},
}));
// The confirmation is a toast now, and a toast needs a `<Toaster />` mounted
// somewhere above it to render. What matters here is that it was raised, and
// with what.
vi.mock("sonner", () => ({
  toast: {
    success: (...args: unknown[]) => success(...args),
    error: (...args: unknown[]) => failure(...args),
  },
}));
// The classifier reaches for a web worker and WebAssembly; neither exists in
// jsdom, and none of these tests are about categorisation.
vi.mock("@/components/expenses/use-category-suggestion", () => ({
  useCategorySuggestion: () => null,
}));

const MEMBERS = [
  { id: "seb", displayName: "Seb" },
  { id: "herve", displayName: "Hervé" },
  { id: "cyril", displayName: "Cyril" },
];

const OUTSTANDING = [
  {
    fromParticipantId: "herve",
    fromName: "Hervé",
    toParticipantId: "seb",
    toName: "Seb",
    amountMinor: "12840",
    currency: "CHF",
    amountFormatted: "CHF 128.40",
  },
];

function renderForm(
  overrides: Partial<Parameters<typeof AddEntryDrawer>[0]> = {},
  /** The route the drawer was opened at, when a test cares which list it was. */
  url = "/groups/g1/expenses/e1/edit",
  /** Who the group layout says is typing, when a test cares. */
  actor?: DeviceActor,
) {
  window.history.replaceState(null, "", url);
  // Module mocks are shared across the file; without this a "was not called"
  // assertion would be reading the previous test's call.
  for (const action of [
    createExpense,
    createSettlement,
    createRecurring,
    updateExpense,
    updateSettlement,
    toSettlement,
    toExpense,
    deleteExpense,
    deleteSettlement,
    restoreExpense,
    restoreSettlement,
    upload,
    enqueue,
    queueEdit,
    queueRepayment,
    success,
    failure,
    push,
    replace,
    back,
    stay,
    leaveRow,
    markSaved,
    saveDraft,
    discardDraft,
  ]) {
    action.mockClear();
  }

  createExpense.mockResolvedValue({ ok: true, data: { expenseId: "e1" } });
  createSettlement.mockResolvedValue({
    ok: true,
    data: { settlementId: "s1" },
  });
  createRecurring.mockResolvedValue({
    ok: true,
    data: { id: "r1", added: 1, addedFrom: "2026-10-05", next: "2026-11-05" },
  });
  updateExpense.mockResolvedValue({ ok: true, data: undefined });
  updateSettlement.mockResolvedValue({ ok: true, data: undefined });
  toSettlement.mockResolvedValue({ ok: true, data: { settlementId: "s2" } });
  toExpense.mockResolvedValue({ ok: true, data: { expenseId: "e2" } });
  deleteExpense.mockResolvedValue({ ok: true, data: undefined });
  deleteSettlement.mockResolvedValue({ ok: true, data: undefined });
  restoreExpense.mockResolvedValue({ ok: true, data: undefined });
  restoreSettlement.mockResolvedValue({ ok: true, data: undefined });
  upload.mockResolvedValue({
    ok: true,
    file: { id: "att-1", fileName: "bill.pdf" },
  });
  enqueue.mockResolvedValue(undefined);
  // Every test but the offline ones runs with a network, which is what the
  // browser reports unless a test says otherwise.
  setOnline(true);

  const drawer = (
    <AddEntryDrawer
      dismissTo="back"
      groupId="g1"
      members={MEMBERS}
      selfId="seb"
      currencyMode="converted"
      baseCurrency="CHF"
      defaultCurrency="CHF"
      timezone="Europe/Zurich"
      outstanding={OUTSTANDING}
      {...overrides}
    />
  );
  return renderWithIntl(
    actor ? (
      <DeviceActorProvider {...actor}>{drawer}</DeviceActorProvider>
    ) : (
      drawer
    ),
  );
}

/** Types an amount into the figure, one character at a time. */
async function enterAmount(
  user: ReturnType<typeof userEvent.setup>,
  digits: string,
  label = "Amount",
) {
  await user.type(screen.getByRole("textbox", { name: label }), digits);
}

/** The sheet that is open over the drawer, by its own title. */
function sheet(name: string) {
  return within(screen.getByRole("dialog", { name }));
}

/**
 * Opens the split editor from the summary row.
 *
 * Found by its two headings rather than by a sentence: the row states who paid
 * and who it is split between as a picture, so `Paid by … Seb` is what a
 * reader hears and there is no "Seb paid" to match.
 */
async function openSplit(
  user: ReturnType<typeof userEvent.setup>,
  who = /^Paid by/,
) {
  await user.click(screen.getByRole("button", { name: who }));
}

/**
 * The attach control's own input.
 *
 * It is deliberately `aria-hidden` — the button beside it is the control a
 * reader gets — so there is no accessible name to find it by.
 */
function fileInput(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error("no file input on the form");
  return input;
}

describe("the drawer", () => {
  /**
   * The field a new entry starts in. Left to the focus scope this was the
   * close button, so the most repeated action in the app opened on the one
   * control that records nothing.
   */
  it("opens on the amount", async () => {
    renderForm();

    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Amount" })).toHaveFocus(),
    );
  });

  it("marks the description field with a decorative glyph", () => {
    renderForm();

    const description = screen.getByRole("textbox", { name: "Description" });
    const glyph = description.previousElementSibling;

    expect(glyph?.tagName).toBe("svg");
    expect(glyph).toHaveAttribute("aria-hidden", "true");
  });

  it("is titled by what it is about to add", async () => {
    const user = userEvent.setup();
    renderForm();

    expect(
      screen.getByRole("heading", { name: "Add expense" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Repayment" }));
    expect(
      screen.getByRole("heading", { name: "Record repayment" }),
    ).toBeInTheDocument();
  });

  /** One way forward, and the ways out cost no room: X, scrim, swipe. */
  it("carries one primary button and no Cancel", () => {
    renderForm();

    expect(
      screen.getByRole("button", { name: "Add expense" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Cancel" }),
    ).not.toBeInTheDocument();
  });

  it("closes from the X", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(
      screen.queryByRole("heading", { name: "Add expense" }),
    ).not.toBeInTheDocument();
  });

  /**
   * That the drawer keeps two independent limits on its height.
   *
   * jsdom does no layout, so what is checked here is what reaches the element
   * rather than what it measures — which is the part that has broken twice.
   * A height is one declaration: an engine that cannot parse any piece of it
   * drops the whole thing and leaves the sheet at its content's height, and a
   * sheet anchored to the bottom edge grows off the *top*, taking its close
   * button with it. So the backstop must say the same thing without the two
   * newest pieces, `dvh` and `min()`, and both must survive the class merge —
   * a height added to `SheetContent`'s own base classes would otherwise
   * silently eat the one passed in here.
   */
  it("limits its height twice, and the backstop needs no modern units", () => {
    renderForm();
    const classes = screen.getByRole("dialog").className.split(" ");

    const height = classes.find((name) => name.startsWith("h-["));
    const backstop = classes.find((name) => name.startsWith("max-h-["));

    // Both leave the island its room, or the header sits underneath it.
    expect(height).toContain("env(safe-area-inset-top)");
    expect(backstop).toContain("env(safe-area-inset-top)");

    expect(backstop).not.toContain("dvh");
    expect(backstop).not.toContain("min(");
  });

  /**
   * The date row is a `<span>` reading "Today" with an invisible
   * `<input type="date">` laid over it. A phone opens its calendar for a tap
   * anywhere on that field, so the row worked there and looked finished. A
   * desktop browser opens the calendar only for the indicator at the field's
   * right edge — invisible here along with the rest of the control — so the
   * click landed on nothing and the date could not be changed without a
   * keyboard.
   *
   * jsdom has no picker of any kind, so the method the fix calls has to be put
   * on the prototype before there is anything to assert on. That is also why
   * this is worth a test: nothing else in the suite would notice the handler
   * going away.
   */
  it("opens the platform's calendar from a click on the date row", async () => {
    const showPicker = vi.fn();
    // `lib.dom` declares `showPicker` as required, so the prototype has to be
    // seen through a shape that admits its absence before it can be removed.
    const prototype = window.HTMLInputElement.prototype as unknown as {
      showPicker?: () => void;
    };
    const original = Object.getOwnPropertyDescriptor(prototype, "showPicker");
    Object.defineProperty(prototype, "showPicker", {
      configurable: true,
      writable: true,
      value: showPicker,
    });

    try {
      const user = userEvent.setup();
      renderForm();

      await user.click(screen.getByLabelText("Date"));

      expect(showPicker).toHaveBeenCalledTimes(1);
    } finally {
      if (original) Object.defineProperty(prototype, "showPicker", original);
      else delete prototype.showPicker;
    }
  });

  /**
   * Safari only learned `showPicker` in 16, and it throws rather than returns
   * a failure — `NotAllowedError` without a user gesture. Either way the
   * calendar stays shut, which is where the reader already was, and the field
   * still takes a typed date. What must not happen is the click throwing.
   */
  it("says nothing when the platform has no picker to open", async () => {
    // `lib.dom` declares `showPicker` as required, so the prototype has to be
    // seen through a shape that admits its absence before it can be removed.
    const prototype = window.HTMLInputElement.prototype as unknown as {
      showPicker?: () => void;
    };
    const original = Object.getOwnPropertyDescriptor(prototype, "showPicker");
    // jsdom ships without it, so this is the older-Safari case as it stands.
    if (original) delete prototype.showPicker;

    try {
      const user = userEvent.setup();
      renderForm();

      await expect(
        user.click(screen.getByLabelText("Date")),
      ).resolves.toBeUndefined();
    } finally {
      if (original) Object.defineProperty(prototype, "showPicker", original);
    }
  });
});

/**
 * The button that saves, and every sheet's button, kept in reach on a phone.
 *
 * Each was the last thing inside the part that scrolls. On a 375×812 screen
 * with nothing typed the drawer's button already sat half below the edge, and
 * the amount takes focus as it opens, so the keyboard covered the rest; the
 * split sheet's Done went the same way as soon as an exact amount was typed.
 * They are pinned under the body now, beside it rather than over it.
 *
 * jsdom does no layout, so what is pinned here is the structure that makes it
 * true on a phone: the button is outside the element that scrolls, and the
 * footer holding it is that element's sibling rather than something laid on
 * top of it.
 */
describe("the buttons that finish a sheet", () => {
  /** The scrolling body of a dialog, and the footer pinned under it. */
  function regions(dialog: HTMLElement) {
    const body = dialog.querySelector<HTMLElement>('[data-slot="sheet-body"]');
    const actions = dialog.querySelector<HTMLElement>(
      '[data-slot="sheet-actions"]',
    );
    if (!body || !actions) throw new Error("no pinned footer on this sheet");
    return { body, actions };
  }

  /** That `button` is pinned in `dialog`'s footer and not in its body. */
  function expectPinned(dialog: HTMLElement, button: HTMLElement) {
    const { body, actions } = regions(dialog);
    expect(body.className).toContain("overflow-y-auto");
    expect(body).not.toContainElement(button);
    expect(actions).toContainElement(button);
    // Beside the body, not inside it and not laid over it.
    expect(actions.parentElement).toBe(body.parentElement);
    expect(actions.className).not.toMatch(/\b(?:absolute|fixed|sticky)\b/);
  }

  const EDITING = {
    kind: "expense" as const,
    id: "e1",
    type: "expense" as const,
    amountText: "84.60",
    currency: "CHF",
    exchangeRate: "",
    date: "2026-08-12",
    description: "Migros",
    category: "groceries",
    subcategory: "",
    notes: "",
    payerId: "seb",
    settleTo: null,
    includedIds: ["seb", "herve"],
    splitMethod: "equal" as const,
    splitValues: {},
    paymentMethod: "",
  };

  it("keeps the drawer's button out of the body on every tab", async () => {
    const user = userEvent.setup();
    renderForm();
    const drawer = screen.getByRole("dialog");

    for (const [tab, action] of [
      ["Expense", "Add expense"],
      ["Income", "Add income"],
      ["Repayment", "Record repayment"],
    ]) {
      await user.click(screen.getByRole("tab", { name: tab }));
      // The body is the panel the tabs switch; the button is not part of it.
      expect(screen.getByRole("tabpanel", { name: tab })).toBe(
        regions(drawer).body,
      );
      expectPinned(drawer, screen.getByRole("button", { name: action }));
    }
  });

  it("keeps it there when the entry repeats", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByRole("switch", { name: "Repeats" }));

    expectPinned(
      screen.getByRole("dialog"),
      screen.getByRole("button", { name: "Save recurring expense" }),
    );
  });

  /**
   * Delete is not the way forward, so it stays last in the body, where it
   * was: pinned beside Save it would sit a slip away from the button pressed
   * every time.
   */
  it("pins Save changes on an edit, and leaves Delete in the body", () => {
    renderForm({ editing: EDITING });
    const drawer = screen.getByRole("dialog");

    expectPinned(drawer, screen.getByRole("button", { name: "Save changes" }));
    expect(regions(drawer).body).toContainElement(
      screen.getByRole("button", { name: "Delete this entry" }),
    );
  });

  /**
   * The footer is the bottom edge now, so it is the one that clears the home
   * indicator — and stops clearing it on the keyboard, which is over the
   * indicator, so the room would only be a gap above the keys.
   */
  it("clears the home indicator, except while riding on the keyboard", () => {
    renderForm();
    const { body, actions } = regions(screen.getByRole("dialog"));

    expect(actions.className).toContain("env(safe-area-inset-bottom)");
    expect(actions.className).toContain("in-data-[keyboard]:");
    expect(body.className).not.toContain("safe-area");
  });

  it("pins the split sheet's Done, exact amounts and all", async () => {
    const user = userEvent.setup();
    renderForm();
    await enterAmount(user, "90");
    await openSplit(user);

    const split = screen.getByRole("dialog", { name: "Payment and split" });
    await user.click(within(split).getByRole("button", { name: "Exact" }));

    const { body } = regions(split);
    expect(within(body).getAllByRole("textbox").length).toBeGreaterThan(0);
    expectPinned(split, within(split).getByRole("button", { name: "Done" }));
  });

  it("pins the button on the sheet that names a pair by hand", async () => {
    const user = userEvent.setup();
    renderForm();
    await user.click(screen.getByRole("tab", { name: "Repayment" }));
    await user.click(screen.getByRole("button", { name: "Someone else" }));

    const pair = screen.getByRole("dialog", { name: "Pay someone else" });
    expectPinned(
      pair,
      within(pair).getByRole("button", { name: "Use this pair" }),
    );
  });

  it("pins the repeat sheet's Done, and its way out", async () => {
    const user = userEvent.setup();
    renderForm();
    await user.click(screen.getByRole("switch", { name: "Repeats" }));
    await user.click(
      screen.getByRole("button", { name: /Every month on the/ }),
    );

    const repeat = screen.getByRole("dialog", { name: "Repeat" });
    expectPinned(repeat, within(repeat).getByRole("button", { name: "Done" }));
    expectPinned(
      repeat,
      within(repeat).getByRole("button", { name: "Don’t repeat this entry" }),
    );
  });
});

/**
 * The day a new entry starts on, which is today *where the group is*.
 *
 * It used to be today in UTC, so a dinner in New York at half past eleven was
 * filed on the next day, and a coffee in Auckland at nine in the morning on
 * the day before — each in the wrong month on the edge of one, and each with
 * the wrong day's exchange rate. Only `Date` is faked, so the typing below
 * still has its timers.
 */
describe("the date a new entry starts on", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is today in New York when UTC has already moved on", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // Half past eleven at night on the 14th, on summer time since the 9th.
    vi.setSystemTime(new Date("2025-03-15T03:30:00Z"));
    renderForm({ timezone: "America/New_York" });

    expect(screen.getByLabelText("Date")).toHaveValue("2025-03-14");
    expect(screen.getByText("Today")).toBeInTheDocument();
  });

  it("is today in Auckland while UTC is still on yesterday", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // Nine in the morning on the 15th.
    vi.setSystemTime(new Date("2025-03-14T20:00:00Z"));
    renderForm({ timezone: "Pacific/Auckland" });

    expect(screen.getByLabelText("Date")).toHaveValue("2025-03-15");
    expect(screen.getByText("Today")).toBeInTheDocument();
  });

  it("stops being called today once the group's midnight has passed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2025-03-15T03:30:00Z"));
    const user = userEvent.setup();
    renderForm({ timezone: "America/New_York" });
    expect(screen.getByText("Today")).toBeInTheDocument();

    // Half past midnight in New York, with the drawer still open. The entry
    // keeps the day it was started on; the row just stops calling it today.
    vi.setSystemTime(new Date("2025-03-15T04:30:00Z"));
    await enterAmount(user, "12");

    expect(screen.getByLabelText("Date")).toHaveValue("2025-03-14");
    expect(screen.queryByText("Today")).not.toBeInTheDocument();
  });
});

describe("the default expense path", () => {
  it("takes an amount and shows the computed share", async () => {
    const user = userEvent.setup();
    renderForm();

    await enterAmount(user, "84.60");

    // The row states the split as a picture — who paid on one side, who it is
    // split between on the other — with the per-person figure underneath.
    const row = screen.getByRole("button", { name: /^Paid by/ });
    expect(row).toHaveTextContent("Split between");
    expect(row).toHaveTextContent("Everyone");
    expect(
      screen.getByText(/Split equally between 3 · CHF 28\.20 each/),
    ).toBeInTheDocument();
    // And states the total once, in the amount card above, rather than twice.
    expect(row).not.toHaveTextContent("84.60");
  });

  /**
   * CHF 100 three ways is 33.34 beside two 33.33s. The row used to say
   * "CHF 33.34 each", which is true of one person in three.
   */
  it("says about when the shares are a cent apart", async () => {
    const user = userEvent.setup();
    renderForm();

    await enterAmount(user, "100");

    expect(
      screen.getByText(/Split equally between 3 · about CHF 33\.33 each/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/33\.34 each/)).not.toBeInTheDocument();
  });

  it("will not save until there is an amount", async () => {
    const user = userEvent.setup();
    renderForm();

    expect(screen.getByRole("button", { name: "Add expense" })).toBeDisabled();
    await enterAmount(user, "20");
    expect(
      screen.getByRole("button", { name: "Add expense" }),
    ).not.toBeDisabled();
  });

  it("records the entry as spending", async () => {
    const user = userEvent.setup();
    renderForm();

    await enterAmount(user, "84.60");
    await user.type(screen.getByLabelText("Description"), "Dinner");
    await user.click(screen.getByRole("button", { name: "Add expense" }));

    expect(createExpense).toHaveBeenCalledWith(
      "g1",
      expect.objectContaining({
        direction: "out",
        description: "Dinner",
        amount: "8460",
        currency: "CHF",
      }),
      CLIENT_KEY,
    );
    expect(success).toHaveBeenCalledWith("Expense added", expect.anything());
  });

  it("asks for a description before saving", async () => {
    const user = userEvent.setup();
    renderForm();

    await enterAmount(user, "84.60");
    await user.click(screen.getByRole("button", { name: "Add expense" }));

    expect(createExpense).not.toHaveBeenCalled();
    expect(
      screen.getByText("Give this entry a description."),
    ).toBeInTheDocument();
  });
});

describe("the split sheet", () => {
  it("opens from the summary row and closes again", async () => {
    const user = userEvent.setup();
    renderForm();
    await enterAmount(user, "84.60");

    await openSplit(user);
    expect(
      screen.getByRole("heading", { name: "Payment and split" }),
    ).toBeInTheDocument();

    await user.click(
      sheet("Payment and split").getByRole("button", { name: "Done" }),
    );
    expect(
      screen.queryByRole("heading", { name: "Payment and split" }),
    ).not.toBeInTheDocument();
  });

  it("drops someone from the split and re-divides", async () => {
    const user = userEvent.setup();
    renderForm();
    await enterAmount(user, "84.60");
    await openSplit(user);

    const split = sheet("Payment and split");
    await user.click(
      split.getByRole("button", { name: "Include Cyril in the split" }),
    );
    await user.click(split.getByRole("button", { name: "Done" }));

    expect(
      screen.getByText(/Split equally between 2 · CHF 42\.30 each/),
    ).toBeInTheDocument();
  });

  it("offers per-person inputs only on the methods that need them", async () => {
    const user = userEvent.setup();
    renderForm();
    await enterAmount(user, "84.60");
    await openSplit(user);

    const split = sheet("Payment and split");
    expect(split.queryByLabelText("Your shares")).not.toBeInTheDocument();
    await user.click(split.getByRole("button", { name: "Shares" }));
    expect(split.getByLabelText("Your shares")).toBeInTheDocument();
  });

  it("keeps what was typed when the chosen method is pressed again", async () => {
    const user = userEvent.setup();
    renderForm();
    await enterAmount(user, "30.00");
    await openSplit(user);

    const split = sheet("Payment and split");
    await user.click(split.getByRole("button", { name: "Shares" }));
    const yours = split.getByLabelText("Your shares");
    await user.clear(yours);
    await user.type(yours, "2");

    await user.click(split.getByRole("button", { name: "Shares" }));
    expect(split.getByLabelText("Your shares")).toHaveValue("2");

    await user.click(split.getByRole("button", { name: "Percent" }));
    const percent = split.getByLabelText("Your percentage");
    await user.clear(percent);
    await user.type(percent, "50");

    await user.click(split.getByRole("button", { name: "Percent" }));
    expect(split.getByLabelText("Your percentage")).toHaveValue("50");
  });

  it("prints an exact amount once, in the field it was typed into", async () => {
    const user = userEvent.setup();
    renderForm();
    await enterAmount(user, "84.60");
    await openSplit(user);

    const split = sheet("Payment and split");
    const rowFor = (name: string) => {
      const row = split
        .getAllByRole("listitem")
        .find((candidate) => candidate.textContent?.includes(name));
      if (!row) throw new Error(`no split row for ${name}`);
      return within(row);
    };

    // A weight is not an amount, so that row has to say what it came to.
    await user.click(split.getByRole("button", { name: "Shares" }));
    expect(rowFor("You").getByText("CHF 28.20")).toBeInTheDocument();

    // An exact amount is the number in the field already.
    await user.click(split.getByRole("button", { name: "Exact" }));
    expect(split.getByLabelText("Your exact amount")).toHaveValue("28.20");
    expect(rowFor("You").queryByText(/CHF/)).not.toBeInTheDocument();
  });

  it("keeps split rows the same height in every method", async () => {
    const user = userEvent.setup();
    renderForm();
    await enterAmount(user, "84.60");
    await openSplit(user);

    const split = sheet("Payment and split");
    for (const method of ["Equally", "Shares", "Exact", "Percent"]) {
      await user.click(split.getByRole("button", { name: method }));
      for (const row of split.getAllByRole("listitem")) {
        expect(row).toHaveClass("h-15");
      }
    }
  });

  /** Who paid is one of many, and reports itself as such. */
  it("offers the payer as a choice rather than three toggles", async () => {
    const user = userEvent.setup();
    renderForm();
    await enterAmount(user, "84.60");
    await openSplit(user);

    const payer = sheet("Payment and split").getByRole("radio", {
      name: "Paid by Hervé",
    });
    expect(payer).toHaveAttribute("aria-checked", "false");
    await user.click(payer);
    expect(payer).toHaveAttribute("aria-checked", "true");
  });

  /** Money that came in was received and credited; nobody paid it. */
  it("speaks of receiving and crediting on an income", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByRole("tab", { name: "Income" }));
    await openSplit(user, /^Received by/);

    const split = sheet("Income and split");
    expect(
      screen.getByRole("heading", { name: "Income and split" }),
    ).toBeInTheDocument();
    expect(split.getByText("Received by")).toBeInTheDocument();
    expect(split.getByText("Credited to")).toBeInTheDocument();
    expect(split.queryByText("Paid by")).not.toBeInTheDocument();
    expect(
      split.getByRole("radio", { name: "Received by Hervé" }),
    ).toBeInTheDocument();
  });
});

/**
 * The state the old form refused to have.
 *
 * Deselecting everybody used to silently put everyone back, which is the kind
 * of help that loses work: the person doing it was halfway through choosing
 * two of five. It is now a real state that simply cannot be saved.
 */
describe("an empty split", () => {
  async function emptyTheSplit(user: ReturnType<typeof userEvent.setup>) {
    await enterAmount(user, "84.60");
    await openSplit(user);
    const split = sheet("Payment and split");
    for (const name of [
      "You, Include yourself in the split",
      "Include Hervé in the split",
      "Include Cyril in the split",
    ]) {
      await user.click(split.getByRole("button", { name }));
    }
    return split;
  }

  it("stays empty, and says what to do about it", async () => {
    const user = userEvent.setup();
    renderForm();
    const split = await emptyTheSplit(user);

    expect(
      split.getByText("Pick at least one person to split this with."),
    ).toBeInTheDocument();
    expect(split.getByRole("button", { name: "Done" })).toBeDisabled();
  });

  it("cannot be saved", async () => {
    const user = userEvent.setup();
    renderForm();
    await emptyTheSplit(user);

    // Back out of the sheet the only way an empty split allows.
    await user.keyboard("{Escape}");
    expect(
      screen.queryByRole("heading", { name: "Payment and split" }),
    ).not.toBeInTheDocument();

    expect(screen.getByText("Nobody selected yet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add expense" })).toBeDisabled();
  });
});

describe("the split note", () => {
  it("says which way exact amounts are out, and by how much", async () => {
    const user = userEvent.setup();
    renderForm();
    await enterAmount(user, "84.60");
    await openSplit(user);

    const split = sheet("Payment and split");
    await user.click(split.getByRole("button", { name: "Exact" }));

    // Seeded from an equal split, so it starts balanced.
    expect(split.queryByText(/still to assign/)).not.toBeInTheDocument();

    await user.clear(split.getByLabelText("Exact amount for Cyril"));
    expect(split.getByText("CHF 28.20 still to assign.")).toBeInTheDocument();

    await user.type(split.getByLabelText("Exact amount for Cyril"), "40");
    expect(split.getByText("CHF 11.80 over the total.")).toBeInTheDocument();
  });

  /** €100 three ways: one person pays a cent more, and it shows. */
  it("names who pays the cent that shows", async () => {
    const user = userEvent.setup();
    renderForm();
    await enterAmount(user, "100");
    await openSplit(user);

    expect(
      sheet("Payment and split").getByText(
        "You pay CHF 0.01 more so it adds up to CHF 100.00.",
      ),
    ).toBeInTheDocument();
  });

  /**
   * The audit's case: €90 at 33.34 / 33.33 / 33.33 per cent is three people
   * paying 30.00 each, and the sheet told them two of them paid more.
   */
  it("says nothing of rounding nobody can see", async () => {
    const user = userEvent.setup();
    renderForm();
    await enterAmount(user, "90");
    await openSplit(user);

    const split = sheet("Payment and split");
    await user.click(split.getByRole("button", { name: "Percent" }));
    expect(split.getByLabelText("Your percentage")).toHaveValue("33.34");
    expect(split.getAllByText("CHF 30.00")).toHaveLength(3);
    expect(split.queryByText(/more so it adds up/)).not.toBeInTheDocument();
    expect(split.queryByText(/does not divide evenly/)).not.toBeInTheDocument();
  });
});

/**
 * A split that does not add up can be left — people close the sheet to look at
 * the total — so the row it closes onto has to keep saying so, in the sheet's
 * own words, until it is fixed.
 */
describe("a split that does not add up", () => {
  /** €90 between three, exact, with the given people's amounts retyped. */
  async function exactSplit(
    user: ReturnType<typeof userEvent.setup>,
    amounts: Record<string, string>,
  ) {
    await enterAmount(user, "90");
    await openSplit(user);
    const split = sheet("Payment and split");
    await user.click(split.getByRole("button", { name: "Exact" }));
    for (const [name, value] of Object.entries(amounts)) {
      const field = split.getByLabelText(
        name === "You" ? "Your exact amount" : `Exact amount for ${name}`,
      );
      await user.clear(field);
      await user.type(field, value);
    }
    return split;
  }

  const row = () => screen.getByRole("button", { name: /^Paid by/ });

  it("says on the row how far over the total it is", async () => {
    const user = userEvent.setup();
    renderForm();
    const split = await exactSplit(user, { You: "50" });

    expect(split.getByText("CHF 20.00 over the total.")).toBeInTheDocument();
    // Leaving to look at the total is allowed; the row says what is left.
    const done = split.getByRole("button", { name: "Done" });
    expect(done).toBeEnabled();
    await user.click(done);

    expect(row()).toHaveTextContent("Exact amounts · CHF 20.00 over the total");
    expect(row()).not.toHaveTextContent("3 people");
  });

  it("says on the row how much is left to assign", async () => {
    const user = userEvent.setup();
    renderForm();
    const split = await exactSplit(user, { You: "25" });
    await user.click(split.getByRole("button", { name: "Done" }));

    expect(row()).toHaveTextContent("Exact amounts · CHF 5.00 left to assign");
  });

  it("says it of percentages that do not make 100", async () => {
    const user = userEvent.setup();
    renderForm();
    await enterAmount(user, "90");
    await openSplit(user);
    const split = sheet("Payment and split");
    await user.click(split.getByRole("button", { name: "Percent" }));
    for (const label of [
      "Your percentage",
      "Percentage for Hervé",
      "Percentage for Cyril",
    ]) {
      const field = split.getByLabelText(label);
      await user.clear(field);
      await user.type(field, "30");
    }
    await user.click(split.getByRole("button", { name: "Done" }));

    expect(row()).toHaveTextContent("Percentages · add up to 90%, not 100%");
  });

  it("says it of shares that are all zero", async () => {
    const user = userEvent.setup();
    renderForm();
    await enterAmount(user, "90");
    await openSplit(user);
    const split = sheet("Payment and split");
    await user.click(split.getByRole("button", { name: "Shares" }));
    for (const name of [
      "One share fewer for you",
      "One share fewer for Hervé",
      "One share fewer for Cyril",
    ]) {
      await user.click(split.getByRole("button", { name }));
    }

    expect(
      split.getByText("Give at least one person a share."),
    ).toBeInTheDocument();
    await user.click(split.getByRole("button", { name: "Done" }));
    expect(row()).toHaveTextContent("Shares · every share is zero");
  });

  /**
   * The refusal used to be "The exact amounts must add up to the total", a
   * screen above the row that fixes it, and it stayed there after the fix.
   */
  it("is refused in the split's own words, and the refusal goes once it is fixed", async () => {
    const user = userEvent.setup();
    renderForm();
    await user.type(screen.getByLabelText("Description"), "Dinner");
    const split = await exactSplit(user, { You: "50" });
    await user.click(split.getByRole("button", { name: "Done" }));

    await user.click(screen.getByRole("button", { name: "Add expense" }));
    expect(createExpense).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "CHF 20.00 over the total.",
    );
    // The caret goes to the row that opens the fix.
    expect(row()).toHaveFocus();

    // The alert follows the fields rather than repeating the first sentence.
    await openSplit(user);
    const again = sheet("Payment and split");
    const seb = again.getByLabelText("Your exact amount");
    await user.clear(seb);
    await user.type(seb, "25");
    await user.click(again.getByRole("button", { name: "Done" }));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "CHF 5.00 still to assign.",
    );

    await openSplit(user);
    const fixed = sheet("Payment and split");
    await user.clear(fixed.getByLabelText("Your exact amount"));
    await user.type(fixed.getByLabelText("Your exact amount"), "30");
    await user.click(fixed.getByRole("button", { name: "Done" }));

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(row()).toHaveTextContent("Split by exact amounts · 3 people");
  });

  it("does not come back on its own after it was fixed", async () => {
    const user = userEvent.setup();
    renderForm();
    await user.type(screen.getByLabelText("Description"), "Dinner");
    const split = await exactSplit(user, { You: "50" });
    await user.click(split.getByRole("button", { name: "Done" }));
    await user.click(screen.getByRole("button", { name: "Add expense" }));
    expect(screen.getByRole("alert")).toBeInTheDocument();

    await openSplit(user);
    const sheetNow = sheet("Payment and split");
    const seb = sheetNow.getByLabelText("Your exact amount");
    await user.clear(seb);
    await user.type(seb, "30");
    // Broken again before anybody pressed Save: the row says so, the alert
    // that belonged to the last press does not return.
    await user.clear(seb);
    await user.type(seb, "45");
    await user.click(sheetNow.getByRole("button", { name: "Done" }));

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(row()).toHaveTextContent("Exact amounts · CHF 15.00 over the total");
  });
});

/** The payer panel's "give the rest", for the split one section lower. */
describe("the rest of an exact split", () => {
  async function exact(user: ReturnType<typeof userEvent.setup>) {
    await enterAmount(user, "90");
    await openSplit(user);
    const split = sheet("Payment and split");
    await user.click(split.getByRole("button", { name: "Exact" }));
    return split;
  }

  it("goes to the last person not yet touched, in one tap", async () => {
    const user = userEvent.setup();
    renderForm();
    const split = await exact(user);
    const seb = split.getByLabelText("Your exact amount");
    await user.clear(seb);
    await user.type(seb, "25");

    // A pattern rather than a string: the amount is spaced from its currency
    // by a non-breaking space, which an accessible name keeps as it is.
    await user.click(
      split.getByRole("button", {
        name: /^Give the remaining CHF\s5\.00 to Cyril$/,
      }),
    );

    expect(split.getByLabelText("Exact amount for Cyril")).toHaveValue("35.00");
    expect(split.getByLabelText("Your exact amount")).toHaveValue("25");
    expect(split.queryByText(/still to assign/)).not.toBeInTheDocument();
    expect(
      split.queryByRole("button", { name: /Give the remaining/ }),
    ).not.toBeInTheDocument();
  });

  it("is not offered for an overage, which has no rest to give", async () => {
    const user = userEvent.setup();
    renderForm();
    const split = await exact(user);
    const seb = split.getByLabelText("Your exact amount");
    await user.clear(seb);
    await user.type(seb, "50");

    expect(split.getByText("CHF 20.00 over the total.")).toBeInTheDocument();
    expect(
      split.queryByRole("button", { name: /Give the remaining/ }),
    ).not.toBeInTheDocument();
  });
});

describe("the share steppers", () => {
  async function shares(user: ReturnType<typeof userEvent.setup>) {
    await enterAmount(user, "90");
    await openSplit(user);
    const split = sheet("Payment and split");
    await user.click(split.getByRole("button", { name: "Shares" }));
    return split;
  }

  it("adds a share and re-divides", async () => {
    const user = userEvent.setup();
    renderForm();
    const split = await shares(user);

    await user.click(
      split.getByRole("button", { name: "One more share for Hervé" }),
    );

    expect(split.getByLabelText("Shares for Hervé")).toHaveValue("2");
    expect(split.getByText("CHF 45.00")).toBeInTheDocument();
    expect(split.getAllByText("CHF 22.50")).toHaveLength(2);
  });

  it("stops at none", async () => {
    const user = userEvent.setup();
    renderForm();
    const split = await shares(user);
    const fewer = split.getByRole("button", {
      name: "One share fewer for you",
    });

    await user.click(fewer);
    expect(split.getByLabelText("Your shares")).toHaveValue("0");
    expect(fewer).toBeDisabled();
  });

  it("keeps the field for a share nobody can step to", async () => {
    const user = userEvent.setup();
    renderForm();
    const split = await shares(user);
    const field = split.getByLabelText("Shares for Cyril");

    await user.clear(field);
    await user.type(field, "1.5");
    await user.click(
      split.getByRole("button", { name: "One more share for Cyril" }),
    );
    expect(field).toHaveValue("2.5");
  });

  it("gives each step a finger-sized target", async () => {
    const user = userEvent.setup();
    renderForm();
    const split = await shares(user);

    for (const name of ["One more share for you", "One share fewer for you"]) {
      expect(split.getByRole("button", { name })).toHaveClass("tap-target");
    }
  });
});

/**
 * "À parts égales", "Parts", "Exact", "Pourcentage" do not fit four to a row
 * at 360px, so the tabs show short labels and keep the whole word as their
 * name.
 */
describe("the method tabs in French", () => {
  it("show short labels and are named in full", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/groups/g1/expenses/new");
    renderWithIntl(
      <AddEntryDrawer
        dismissTo="back"
        groupId="g1"
        members={MEMBERS}
        selfId="seb"
        currencyMode="converted"
        baseCurrency="CHF"
        defaultCurrency="CHF"
        timezone="Europe/Zurich"
        outstanding={OUTSTANDING}
      />,
      { locale: "fr" },
    );

    const amount = document.querySelector<HTMLInputElement>(
      "input[data-entry-amount]",
    );
    if (!amount) throw new Error("no amount field");
    await user.type(amount, "90");
    await user.click(screen.getByRole("button", { name: /^Payé par/ }));

    const split = sheet("Paiement et partage");
    const tabs = [
      ["À parts égales", "Égal"],
      ["Parts", "Parts"],
      ["Exact", "Exact"],
      ["Pourcentage", "%"],
    ];
    for (const [name, shown] of tabs) {
      expect(split.getByRole("button", { name })).toHaveTextContent(shown);
    }
  });
});

describe("attaching a file", () => {
  it("uploads on choosing, and links it to the saved entry", async () => {
    const user = userEvent.setup();
    renderForm();

    await enterAmount(user, "84.60");
    await user.type(screen.getByLabelText("Description"), "Dinner");
    await user.upload(
      fileInput(),
      new File(["x"], "bill.pdf", { type: "application/pdf" }),
    );

    expect(upload).toHaveBeenCalledWith("g1", expect.anything(), "bill.pdf");
    expect(await screen.findByText("bill.pdf")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Add expense" }));
    expect(createExpense).toHaveBeenCalledWith(
      "g1",
      expect.objectContaining({ attachmentIds: ["att-1"] }),
      CLIENT_KEY,
    );
  });

  it("says so when the upload fails, and saves nothing behind it", async () => {
    const user = userEvent.setup();
    renderForm();
    upload.mockResolvedValue({ ok: false, reason: "offline" });

    await enterAmount(user, "84.60");
    await user.upload(
      fileInput(),
      new File(["x"], "bill.pdf", { type: "application/pdf" }),
    );

    expect(
      await screen.findByText(
        "The upload failed. Check your connection and try again.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("bill.pdf")).not.toBeInTheDocument();
  });

  /** A repayment has no attachment column, so the upload must not survive. */
  it("drops what was attached when the entry becomes a settlement", async () => {
    const user = userEvent.setup();
    renderForm();

    await enterAmount(user, "84.60");
    await user.upload(
      fileInput(),
      new File(["x"], "bill.pdf", { type: "application/pdf" }),
    );
    expect(await screen.findByText("bill.pdf")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Repayment" }));
    await user.click(screen.getByRole("tab", { name: "Expense" }));

    expect(screen.queryByText("bill.pdf")).not.toBeInTheDocument();
  });

  /**
   * A repeating entry's template keeps no file. The row used to stay live and
   * the save left the file behind; now it is off, and says why, while Repeats
   * is on.
   */
  it("turns the row off and says why while the entry repeats", async () => {
    const user = userEvent.setup();
    renderForm({}, "/groups/g1/expenses/new");

    const attach = screen.getByRole("button", { name: "Attach a file" });
    expect(attach).toBeEnabled();

    await user.click(screen.getByRole("switch", { name: "Repeats" }));
    expect(attach).toBeDisabled();
    expect(attach).toHaveAccessibleDescription(
      "Files are not kept on a recurring entry.",
    );

    await user.click(screen.getByRole("switch", { name: "Repeats" }));
    expect(attach).toBeEnabled();
  });
});

describe("income", () => {
  it("credits everyone, and records the entry as money in", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByRole("tab", { name: "Income" }));
    await enterAmount(user, "2400", "Amount received");
    await user.type(screen.getByLabelText("Description"), "Rent");
    await user.click(screen.getByRole("button", { name: "Add income" }));

    expect(createExpense).toHaveBeenCalledWith(
      "g1",
      expect.objectContaining({ direction: "in", amount: "240000" }),
      CLIENT_KEY,
    );
    expect(success).toHaveBeenCalledWith("Income added", expect.anything());
  });

  /**
   * There used to be a "Mine only" mode here whose own hint read "nobody
   * else's balance moves" — a no-op on the ledger, offered as a choice. Income
   * that is not everyone's is said through the roster instead, so the split
   * row is where it is answered and it is always on screen.
   */
  it("keeps the split row on screen, because that is where credit is chosen", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByRole("tab", { name: "Income" }));

    const row = screen.getByRole("button", { name: /^Received by/ });
    expect(row).toHaveTextContent("Credited to");
    expect(screen.queryByRole("radio", { name: /Mine only/ })).toBeNull();
  });

  /**
   * The two vocabularies share the `category` column and nothing else. A code
   * carried across would read correctly and mean the opposite.
   */
  it("clears the category when the type changes vocabulary", async () => {
    const user = userEvent.setup();
    renderForm();

    const row = () => screen.getByRole("button", { name: /Category/ });

    await user.click(row());
    await user.click(screen.getByRole("button", { name: /^Transport/ }));
    await user.click(screen.getByRole("button", { name: "Fuel" }));
    expect(row()).toHaveTextContent("Transport");

    // `transport` is not a code the income vocabulary has, so it goes.
    await user.click(screen.getByRole("tab", { name: "Income" }));
    expect(row()).toHaveTextContent("Add a category");

    // And the income list is what the picker now offers.
    await user.click(row());
    expect(
      screen.getByRole("button", { name: /^Deposits returned/ }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Transport/ })).toBeNull();
  });
});

describe("switching type", () => {
  it("keeps the amount, which is the expensive thing to retype", async () => {
    const user = userEvent.setup();
    renderForm();

    await enterAmount(user, "84.60");
    await user.click(screen.getByRole("tab", { name: "Income" }));

    expect(
      screen.getByRole("textbox", { name: "Amount received" }),
    ).toHaveValue("84.60");
  });

  it("turns recurrence off when a settlement cannot have it", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByRole("switch", { name: "Repeats" }));
    expect(screen.getByRole("switch", { name: "Repeats" })).toBeChecked();

    await user.click(screen.getByRole("tab", { name: "Repayment" }));
    await user.click(screen.getByRole("tab", { name: "Expense" }));
    expect(screen.getByRole("switch", { name: "Repeats" })).not.toBeChecked();
  });

  /**
   * The description is what has been typed by the time somebody realises the
   * entry was a repayment. The settle tab has no field called that, but it has
   * one for what the repayment was for, and that is the same sentence.
   */
  it("carries the description into what the repayment was for", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.type(screen.getByLabelText("Description"), "Bus tickets");
    await user.click(screen.getByRole("tab", { name: "Repayment" }));

    expect(
      screen.getByRole("textbox", { name: "Description (optional)" }),
    ).toHaveValue("Bus tickets");

    await user.click(screen.getByRole("button", { name: "Record repayment" }));
    expect(createSettlement).toHaveBeenCalledWith(
      "g1",
      expect.objectContaining({ notes: "Bus tickets" }),
      CLIENT_KEY,
    );
  });

  /** Both directions of the entry that has a description carry it. */
  it("carries an income's description too", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByRole("tab", { name: "Income" }));
    await user.type(screen.getByLabelText("Description"), "Deposit back");
    await user.click(screen.getByRole("tab", { name: "Repayment" }));

    expect(
      screen.getByRole("textbox", { name: "Description (optional)" }),
    ).toHaveValue("Deposit back");
  });

  /**
   * Going back is not a decision to file the title in the expense's notes,
   * which is a column this screen never shows again.
   */
  it("takes the carried description back out on the way to an expense", async () => {
    const user = userEvent.setup();
    renderForm();

    await enterAmount(user, "84.60");
    await user.type(screen.getByLabelText("Description"), "Dinner");
    await user.click(screen.getByRole("tab", { name: "Repayment" }));
    await user.click(screen.getByRole("tab", { name: "Expense" }));

    expect(screen.getByLabelText("Description")).toHaveValue("Dinner");

    await user.click(screen.getByRole("button", { name: "Add expense" }));
    expect(createExpense).toHaveBeenCalledWith(
      "g1",
      expect.objectContaining({ description: "Dinner", notes: "" }),
      CLIENT_KEY,
    );
  });

  /** What the reader made of it over there is theirs, and comes back with them. */
  it("keeps a note edited while it was a repayment", async () => {
    const user = userEvent.setup();
    renderForm();

    await enterAmount(user, "84.60");
    await user.type(screen.getByLabelText("Description"), "Dinner");
    await user.click(screen.getByRole("tab", { name: "Repayment" }));
    await user.type(
      screen.getByRole("textbox", { name: "Description (optional)" }),
      ", minus the wine",
    );
    await user.click(screen.getByRole("tab", { name: "Expense" }));
    await user.click(screen.getByRole("button", { name: "Add expense" }));

    expect(createExpense).toHaveBeenCalledWith(
      "g1",
      expect.objectContaining({
        description: "Dinner",
        notes: "Dinner, minus the wine",
      }),
      CLIENT_KEY,
    );
  });
});

describe("settlement", () => {
  it("starts from a real debt and prefills its amount", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByRole("tab", { name: "Repayment" }));

    // Seb is the reader, so the debt is said to him rather than about him.
    expect(screen.getByText("Hervé pays you back")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Paying back" })).toHaveValue(
      "128.40",
    );
  });

  /**
   * A five-figure balance leaves a phone row too little for two names and a
   * verb beside it, and truncation spent the shortfall on the receiver:
   * "Cyril pays S…", the very name that tells two rows with the same payer
   * apart. So the figure sits under the sentence rather than next to it,
   * which no layout-free test can measure — what it can hold is the shape
   * that decides it: one column, two lines, and no truncation on the pair.
   */
  it("stacks the figure under the pair instead of cropping a name off it", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByRole("tab", { name: "Repayment" }));

    const sentence = screen.getByText("Hervé pays you back");
    const amount = screen.getByText("CHF 128.40");

    // One column beside the avatar, so the sentence has the row's whole
    // width and an ordinary pair never comes near the edge.
    expect(amount.parentElement).toBe(sentence.parentElement);
    expect(sentence.className).toContain("block");
    expect(amount.className).toContain("block");

    expect(sentence.className).not.toMatch(/(^|\s)truncate(\s|$)/);
    // Wrapping anywhere, so a pair long enough to overrun even the full
    // width wraps rather than pushing the tick off the card.
    expect(sentence.className).toContain("wrap-anywhere");
  });

  /**
   * A group that keeps its currencies separate has no base to pin a repayment
   * to, and the debt is denominated anyway — in whatever it was run up in.
   */
  it("takes its currency from the debt, not from the group", async () => {
    const user = userEvent.setup();
    renderForm({
      currencyMode: "separate",
      baseCurrency: null,
      defaultCurrency: "CHF",
      outstanding: [
        { ...OUTSTANDING[0], currency: "EUR", amountMinor: "4000" },
      ],
    });

    await user.click(screen.getByRole("tab", { name: "Repayment" }));

    expect(screen.getByRole("textbox", { name: "Paying back" })).toHaveValue(
      "40.00",
    );
    expect(screen.getByText("EUR")).toBeInTheDocument();
  });

  it("offers the methods that country actually uses", async () => {
    const user = userEvent.setup();
    renderForm();
    await user.click(screen.getByRole("tab", { name: "Repayment" }));

    // Europe/Zurich → Switzerland → TWINT.
    expect(screen.getByText("Switzerland")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /TWINT/ })).toBeInTheDocument();
  });

  /**
   * The tiles are the method, and the method is not the person.
   *
   * `Paid by` is the payer, headed over a face on every other type this drawer
   * offers — and half the methods here are also names: Lydia in France, Monzo
   * in Britain, Wero across three countries. "PAID BY: Lydia" reads as a
   * member of the group.
   */
  it("heads the method tiles as the method, not as the payer", async () => {
    const user = userEvent.setup();
    renderForm();
    await user.click(screen.getByRole("tab", { name: "Repayment" }));

    expect(
      screen.getByRole("heading", { name: "How was it paid" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Paid by" })).toBeNull();
  });

  /**
   * The row's tiles in the order they are drawn, `Other` last.
   *
   * Read off the shared parent rather than by name, because the point of these
   * tests is the order and which tile carries the selection.
   */
  const methodTiles = () => {
    const row = screen.getByRole("button", { name: "Other" }).parentElement!;
    return [...row.querySelectorAll("button")].map((tile) => ({
      // The last child is the label; the first is the mark, whose lettermark
      // would otherwise read as "TTWINT".
      label: tile.lastElementChild?.textContent ?? "",
      pressed: tile.getAttribute("aria-pressed"),
    }));
  };

  describe("a method chosen from the full list", () => {
    /**
     * It used to take over the `Other` slot — dashed, coloured as the
     * selection, and reading "Revolut". The one permanent way into the full
     * list stopped saying it was one, and the only way back was to guess that
     * a tile named after a method still opened the list.
     */
    it("is promoted to the front, and leaves Other alone", async () => {
      const user = userEvent.setup();
      renderForm();
      await user.click(screen.getByRole("tab", { name: "Repayment" }));

      // Switzerland offers TWINT, Cash and Bank on the row; Revolut is the
      // fourth, which only the picker shows.
      expect(methodTiles().map((tile) => tile.label)).toEqual([
        "TWINT",
        "Cash",
        "Bank transfer",
        "Other",
      ]);

      await user.click(screen.getByRole("button", { name: "Other" }));
      // Twice in the picker — under "Common in Switzerland" and again in the
      // A–Z. Either commits it; the first is the one under the thumb.
      await user.click(
        sheet("How was it paid").getAllByRole("button", {
          name: /^Revolut/,
        })[0],
      );

      expect(methodTiles()).toEqual([
        { label: "Revolut", pressed: "true" },
        { label: "TWINT", pressed: "false" },
        { label: "Cash", pressed: "false" },
        // Still a route, still unpressed, still named after what it does.
        { label: "Other", pressed: null },
      ]);
    });

    it("stays put when the tile was already on the row", async () => {
      const user = userEvent.setup();
      renderForm();
      await user.click(screen.getByRole("tab", { name: "Repayment" }));
      await user.click(screen.getByRole("button", { name: /^Cash/ }));

      // Nothing moves under the finger that just touched it.
      expect(methodTiles()).toEqual([
        { label: "TWINT", pressed: "false" },
        { label: "Cash", pressed: "true" },
        { label: "Bank transfer", pressed: "false" },
        { label: "Other", pressed: null },
      ]);
    });

    it("gives a name typed by hand a tile of its own", async () => {
      const user = userEvent.setup();
      renderForm();
      await user.click(screen.getByRole("tab", { name: "Repayment" }));
      await user.click(screen.getByRole("button", { name: "Other" }));

      const picker = sheet("How was it paid");
      await user.type(
        picker.getByRole("textbox", { name: "Search or name a method" }),
        "Poker chips",
      );
      await user.click(
        picker.getByRole("button", { name: /Use .Poker chips./ }),
      );

      expect(methodTiles()).toEqual([
        { label: "Poker chips", pressed: "true" },
        { label: "TWINT", pressed: "false" },
        { label: "Cash", pressed: "false" },
        { label: "Other", pressed: null },
      ]);
    });
  });

  /**
   * A group that has settled by TWINT eleven times is saying something. It is
   * said in words, in the header, because nothing on this row is preselected —
   * a lit chip is a claim, and the country's first suggestion arriving lit is
   * how repayments came to be recorded as TWINT that were nothing of the kind.
   */
  describe("how the group usually pays", () => {
    it("says so beside the tiles, and pre-selects nothing", async () => {
      const user = userEvent.setup();
      renderForm({ usualPaymentMethod: "Revolut" });
      await user.click(screen.getByRole("tab", { name: "Repayment" }));

      expect(screen.getByText("Usually Revolut")).toBeInTheDocument();
      expect(methodTiles().every((tile) => tile.pressed !== "true")).toBe(true);
    });

    it("gives way once the question has been answered", async () => {
      const user = userEvent.setup();
      renderForm({ usualPaymentMethod: "Revolut" });
      await user.click(screen.getByRole("tab", { name: "Repayment" }));
      await user.click(screen.getByRole("button", { name: /TWINT/ }));

      expect(screen.queryByText("Usually Revolut")).toBeNull();
      expect(screen.getByText("Switzerland")).toBeInTheDocument();
    });

    /** An import, or a provider since dropped: no tile, so nothing to hint. */
    it("says nothing when the habit is a name the list cannot draw", async () => {
      const user = userEvent.setup();
      renderForm({ usualPaymentMethod: "Poker chips" });
      await user.click(screen.getByRole("tab", { name: "Repayment" }));

      expect(screen.queryByText(/Usually/)).toBeNull();
      expect(screen.getByText("Switzerland")).toBeInTheDocument();
    });
  });

  it("records the payment with the method it was made by", async () => {
    const user = userEvent.setup();
    renderForm();
    await user.click(screen.getByRole("tab", { name: "Repayment" }));
    await user.click(screen.getByRole("button", { name: /TWINT/ }));
    await user.click(screen.getByRole("button", { name: "Record repayment" }));

    expect(createSettlement).toHaveBeenCalledWith(
      "g1",
      expect.objectContaining({
        fromParticipantId: "herve",
        toParticipantId: "seb",
        amount: "12840",
        paymentMethod: "TWINT",
      }),
      CLIENT_KEY,
    );
    expect(success).toHaveBeenCalledWith(
      "Repayment recorded",
      expect.anything(),
    );
  });

  /**
   * Somebody removed from the group is in no roster, but a debt they left
   * behind — an old entry of theirs edited since — still names them, and the
   * server takes a repayment that clears it. The confirmation read "→ Seb"
   * with nobody before the arrow, because it looked the name up among the
   * people still in the group. It is a sentence to the reader now, Seb, and
   * still names who paid.
   */
  it("names somebody who has left, from the debt they left", async () => {
    const user = userEvent.setup();
    renderForm({
      outstanding: [
        {
          ...OUTSTANDING[0],
          fromParticipantId: "grace",
          fromName: "Grace",
        },
      ],
    });
    await user.click(screen.getByRole("tab", { name: "Repayment" }));
    await user.click(screen.getByRole("button", { name: "Record repayment" }));

    expect(createSettlement).toHaveBeenCalledWith(
      "g1",
      expect.objectContaining({
        fromParticipantId: "grace",
        toParticipantId: "seb",
      }),
      CLIENT_KEY,
    );
    const line = render(success.mock.calls[0]?.[1]?.description as ReactElement)
      .container.textContent;
    expect(line).toContain("Grace paid you back");
    expect(line).not.toContain("→");
  });

  /** The reader paying somebody back hears it in the first person. */
  it("confirms a repayment the reader made as You paid", async () => {
    const user = userEvent.setup();
    renderForm({
      outstanding: [
        {
          ...OUTSTANDING[0],
          fromParticipantId: "seb",
          fromName: "Seb",
          toParticipantId: "herve",
          toName: "Hervé",
        },
      ],
    });
    await user.click(screen.getByRole("tab", { name: "Repayment" }));

    expect(screen.getByText("You pay Hervé back")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Record repayment" }));

    const line = render(success.mock.calls[0]?.[1]?.description as ReactElement)
      .container.textContent;
    expect(line).toContain("You paid Hervé back");
  });

  /**
   * The key a repayment goes out under belongs to the form, not to the press.
   * Nothing queues a repayment the way the outbox queues an expense, so the
   * second press *is* the retry — and it has to carry the first one's key, or
   * an answer lost on the way back becomes a debt paid twice.
   */
  it("sends a second press under the first press's key", async () => {
    const user = userEvent.setup();
    renderForm();
    createSettlement.mockResolvedValueOnce({ ok: false, error: "Try again." });
    await user.click(screen.getByRole("tab", { name: "Repayment" }));

    await user.click(screen.getByRole("button", { name: "Record repayment" }));
    await user.click(screen.getByRole("button", { name: "Record repayment" }));

    expect(createSettlement).toHaveBeenCalledTimes(2);
    const [first, second] = createSettlement.mock.calls.map((call) => call[2]);
    expect(first).toEqual(CLIENT_KEY);
    expect(second).toBe(first);
  });

  /**
   * How the money moved is optional, and the row used to answer it on the
   * reader's behalf: the country's first suggestion arrived lit up, so every
   * repayment saved without a thought said "TWINT".
   */
  it("records no method when nobody chose one", async () => {
    const user = userEvent.setup();
    renderForm();
    await user.click(screen.getByRole("tab", { name: "Repayment" }));

    expect(screen.getByRole("button", { name: /TWINT/ })).toHaveAttribute(
      "aria-pressed",
      "false",
    );

    await user.click(screen.getByRole("button", { name: "Record repayment" }));

    expect(createSettlement).toHaveBeenCalledWith(
      "g1",
      expect.objectContaining({ paymentMethod: "" }),
      CLIENT_KEY,
    );
  });

  /**
   * The list is what is *offered*, never what is allowed — the column has
   * always been free text. Somebody settling in poker chips, or by a wallet
   * three people in one country use, should not have to wait for a release
   * that adds it, and should not have to leave the fact in the notes.
   */
  it("takes a method it has never heard of, by the name it was given", async () => {
    const user = userEvent.setup();
    renderForm();
    await user.click(screen.getByRole("tab", { name: "Repayment" }));
    await user.click(screen.getByRole("button", { name: "Other" }));

    const picker = sheet("How was it paid");
    await user.type(
      picker.getByRole("textbox", { name: "Search or name a method" }),
      "Poker chips",
    );
    await user.click(picker.getByRole("button", { name: /Use .Poker chips./ }));

    // The row shows it where the picker was opened from, so the screen still
    // says what was chosen once the sheet is gone.
    expect(
      screen.getByRole("button", { name: "Poker chips" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Record repayment" }));

    expect(createSettlement).toHaveBeenCalledWith(
      "g1",
      expect.objectContaining({ paymentMethod: "Poker chips" }),
      CLIENT_KEY,
    );
  });

  /**
   * Offering to invent a method that is sitting one row above is how a group
   * ends up with "Twint" and "TWINT" as two different things.
   */
  it("will not name a method the list already answers to", async () => {
    const user = userEvent.setup();
    renderForm();
    await user.click(screen.getByRole("tab", { name: "Repayment" }));
    await user.click(screen.getByRole("button", { name: "Other" }));

    const picker = sheet("How was it paid");
    await user.type(
      picker.getByRole("textbox", { name: "Search or name a method" }),
      "twint",
    );

    expect(picker.getByRole("button", { name: /TWINT/ })).toBeInTheDocument();
    expect(picker.queryByRole("button", { name: /Use ./ })).toBeNull();
  });

  /**
   * The debt names the currency, which is right nearly always and was enforced
   * as always: cash handed back in whatever was in the wallet had nowhere to
   * go.
   */
  it("lets the currency be changed away from the debt's", async () => {
    const user = userEvent.setup();
    renderForm();
    await user.click(screen.getByRole("tab", { name: "Repayment" }));

    await user.click(screen.getByRole("button", { name: "CHF" }));
    await user.click(sheet("Currency").getByRole("button", { name: /^EUR/ }));

    await user.click(screen.getByRole("button", { name: "Record repayment" }));

    expect(createSettlement).toHaveBeenCalledWith(
      "g1",
      expect.objectContaining({ currency: "EUR" }),
      CLIENT_KEY,
    );
  });

  /**
   * Which is what makes the outcome line's arithmetic a question about two
   * currencies rather than two numbers. Paying EUR 128.40 against a CHF 128.40
   * debt used to announce that the two of you were settled, because the
   * sentence compared the minor units and nothing else.
   */
  describe("when the payment is not in the debt's currency", () => {
    const toEuros = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(screen.getByRole("button", { name: "CHF" }));
      await user.click(sheet("Currency").getByRole("button", { name: /^EUR/ }));
    };

    it("asks for the rate instead of comparing the two figures", async () => {
      const user = userEvent.setup();
      renderForm();
      await user.click(screen.getByRole("tab", { name: "Repayment" }));
      await user.click(screen.getByRole("button", { name: /TWINT/ }));
      await toEuros(user);

      expect(
        screen.getByText(
          "Enter the rate, so this can count against what is owed.",
        ),
      ).toBeInTheDocument();
      expect(screen.queryByText(/will be settled/)).toBeNull();
    });

    it("counts the payment at the rate once there is one", async () => {
      const user = userEvent.setup();
      renderForm();
      await user.click(screen.getByRole("tab", { name: "Repayment" }));
      await user.click(screen.getByRole("button", { name: /TWINT/ }));
      await toEuros(user);

      await user.type(
        screen.getByRole("textbox", { name: /Exchange rate/ }),
        "0.94",
      );

      // 128.40 euros is 120.70 francs, which leaves CHF 7.70 of the debt —
      // the figure the old sentence declared settled.
      expect(
        screen.getByText(
          "Partial repayment — Hervé will still owe Seb CHF 7.70.",
        ),
      ).toBeInTheDocument();
    });

    /** No base currency, so the two ledgers never meet and the debt stands. */
    it("says the debt is untouched when nothing converts them", async () => {
      const user = userEvent.setup();
      renderForm({ currencyMode: "separate", baseCurrency: null });
      await user.click(screen.getByRole("tab", { name: "Repayment" }));
      await user.click(screen.getByRole("button", { name: /TWINT/ }));
      await toEuros(user);

      // Stated in the debt's own money, with the code on it: the sentence
      // names two currencies, so a bare figure would belong to either.
      expect(
        screen.getByText("Paid in EUR — Hervé still owes Seb CHF 128.40."),
      ).toBeInTheDocument();
    });
  });

  it("takes what the repayment was for, and saves it with the payment", async () => {
    const user = userEvent.setup();
    renderForm();
    await user.click(screen.getByRole("tab", { name: "Repayment" }));

    await user.type(
      screen.getByRole("textbox", { name: "Description (optional)" }),
      "Bus tickets",
    );
    await user.click(screen.getByRole("button", { name: "Record repayment" }));

    expect(createSettlement).toHaveBeenCalledWith(
      "g1",
      expect.objectContaining({ notes: "Bus tickets" }),
      CLIENT_KEY,
    );
  });

  /**
   * The point of the field: most repayments are for everything at once, and
   * being stopped to invent a title for one is how it goes unrecorded.
   */
  it("records a repayment nobody described, rather than asking for one", async () => {
    const user = userEvent.setup();
    renderForm();
    await user.click(screen.getByRole("tab", { name: "Repayment" }));

    await user.click(screen.getByRole("button", { name: "Record repayment" }));

    expect(createSettlement).toHaveBeenCalledWith(
      "g1",
      expect.objectContaining({ notes: "" }),
      CLIENT_KEY,
    );
  });

  it("keeps a description off the expense tabs, which have no room for one", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByRole("tab", { name: "Repayment" }));
    expect(
      screen.getByRole("textbox", { name: "Description (optional)" }),
    ).toBeVisible();

    await user.click(screen.getByRole("tab", { name: "Expense" }));
    expect(
      screen.queryByRole("textbox", { name: "Description (optional)" }),
    ).toBeNull();
  });

  it("says so when there is nothing outstanding", async () => {
    const user = userEvent.setup();
    renderForm({ outstanding: [] });

    await user.click(screen.getByRole("tab", { name: "Repayment" }));
    expect(screen.getByText("Everyone is settled up.")).toBeInTheDocument();
  });
});

describe("recurrence", () => {
  it("changes the button to say what will actually be saved", async () => {
    const user = userEvent.setup();
    renderForm();
    await enterAmount(user, "84.60");

    expect(
      screen.getByRole("button", { name: "Add expense" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("switch", { name: "Repeats" }));

    expect(
      screen.getByRole("button", { name: "Save recurring expense" }),
    ).toBeInTheDocument();
  });

  /** The switch turns it on; the rule row is what opens the editor. */
  it("shows the rule, and opens the sheet from it", async () => {
    const user = userEvent.setup();
    renderForm();

    expect(screen.queryByText(/^Every month/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("switch", { name: "Repeats" }));

    await user.click(
      screen.getByRole("button", { name: /Every month on the/ }),
    );
    expect(screen.getByRole("heading", { name: "Repeat" })).toBeInTheDocument();
  });

  /**
   * The row, the sheet and the Recurring list say a rule one way. The row used
   * to read "Monthly, Day 5" against the sheet's "Every month on the 5", and a
   * weekly rule as "Weekly, 1" — the number of its weekday.
   */
  it("words the rule as the sheet and the list do", async () => {
    const user = userEvent.setup();
    renderForm();
    await user.click(screen.getByRole("switch", { name: "Repeats" }));
    await user.click(
      screen.getByRole("button", { name: /Every month on the/ }),
    );

    const repeat = screen.getByRole("dialog", { name: "Repeat" });
    await user.click(
      within(repeat).getByRole("radio", { name: /^Every week on / }),
    );
    const weekly = within(repeat)
      .getByRole("radio", { name: /^Every week on / })
      .textContent?.trim();
    await user.click(within(repeat).getByRole("button", { name: "Done" }));

    expect(weekly).toBe("Every week on Monday");
    expect(
      screen.getByRole("button", { name: /Every week on Monday/ }),
    ).toBeInTheDocument();
  });

  /** The Recurring screen's "Add a recurring expense" is this form, facing the other way. */
  it("opens with Repeats on when the link asks for it", () => {
    renderForm({}, "/groups/g1/expenses/new#repeat=1");

    expect(screen.getByRole("switch", { name: "Repeats" })).toBeChecked();
    expect(
      screen.getByRole("button", { name: "Save recurring expense" }),
    ).toBeInTheDocument();
  });

  it("opens with Repeats off otherwise", () => {
    renderForm({}, "/groups/g1/expenses/new");

    expect(screen.getByRole("switch", { name: "Repeats" })).not.toBeChecked();
  });

  /**
   * A recurring expense, reopened from the Recurring screen's Edit.
   *
   * Rent of 2,400 on the 1st, split three ways, with the next one due on 1
   * November; the reader is changing it to 2,550.
   */
  describe("changing a recurring expense", () => {
    const RULE = {
      id: "r1",
      fields: {
        type: "expense" as const,
        amountText: "2400.00",
        currency: "CHF",
        description: "Rent",
        notes: "",
        category: "",
        subcategory: "",
        categoryChosen: false,
        date: "2026-11-01",
        payerId: "seb",
        includedIds: ["seb", "herve", "cyril"],
        splitMethod: "equal" as const,
        splitValues: {},
        recurrence: {
          enabled: true,
          frequency: "monthly" as const,
          interval: 1,
          weekday: 1,
          dayOfMonth: 1,
          weekOfMonth: null,
          endDate: null,
          count: null,
        },
        attachmentIds: [],
      },
      exchangeRate: "",
      earliest: "2026-10-06",
      paused: false,
    };

    function renderRule(rule: Partial<typeof RULE> = {}) {
      const rendered = renderForm(
        { rule: { ...RULE, ...rule }, entryTypes: ["expense", "income"] },
        "/groups/g1/recurring/r1/edit",
      );
      updateRecurring.mockClear();
      updateRecurring.mockResolvedValue({
        ok: true,
        data: { id: "r1", next: "2026-11-01", paused: false },
      });
      return rendered;
    }

    it("opens on the rule, with Repeats on and kept on", () => {
      renderRule();

      expect(
        screen.getByRole("heading", { name: "Edit recurring expense" }),
      ).toBeInTheDocument();
      expect(screen.getByRole("textbox", { name: "Amount" })).toHaveValue(
        "2400.00",
      );
      expect(screen.getByLabelText("Description")).toHaveValue("Rent");
      const repeats = screen.getByRole("switch", { name: "Repeats" });
      expect(repeats).toBeChecked();
      expect(repeats).toBeDisabled();
      expect(
        screen.getByRole("button", { name: /Every month on the 1st/ }),
      ).toBeInTheDocument();
      // A rule is an expense or an income; a repayment cannot repeat.
      expect(
        screen.queryByRole("tab", { name: "Repayment" }),
      ).not.toBeInTheDocument();
    });

    /** The button says what it touches, which is not the entries already added. */
    it("saves for the entries still to come, and says so", async () => {
      const user = userEvent.setup();
      renderRule();

      const amount = screen.getByRole("textbox", { name: "Amount" });
      await user.clear(amount);
      await user.type(amount, "2550");
      await user.click(
        screen.getByRole("button", { name: "Save for future expenses" }),
      );

      expect(updateRecurring).toHaveBeenCalledWith(
        "g1",
        "r1",
        expect.objectContaining({
          description: "Rent",
          amount: "255000",
          frequency: "monthly",
          dayOfMonth: 1,
          startDate: "2026-11-01",
        }),
      );
      expect(createRecurring).not.toHaveBeenCalled();
      expect(success).toHaveBeenCalledWith(
        "Rent updated from Nov 1, 2026. Entries already added stay as they were.",
        expect.anything(),
      );
    });

    it("says a paused rule is still paused", async () => {
      const user = userEvent.setup();
      renderRule({ paused: true });
      updateRecurring.mockResolvedValue({
        ok: true,
        data: { id: "r1", next: "2026-11-01", paused: true },
      });

      await user.click(
        screen.getByRole("button", { name: "Save for future expenses" }),
      );

      expect(success).toHaveBeenCalledWith(
        "Rent updated, and still paused. Entries already added stay as they were.",
        expect.anything(),
      );
    });

    /** A rule stays a rule: the sheet has no way to turn it into a one-off. */
    it("offers no way out of repeating in the sheet", async () => {
      const user = userEvent.setup();
      renderRule();

      await user.click(
        screen.getByRole("button", { name: /Every month on the 1st/ }),
      );

      const repeat = screen.getByRole("dialog", { name: "Repeat" });
      expect(
        within(repeat).queryByRole("button", {
          name: "Don’t repeat this entry",
        }),
      ).not.toBeInTheDocument();
    });
  });

  it("writes a template rather than a single entry", async () => {
    const user = userEvent.setup();
    renderForm();
    await enterAmount(user, "84.60");
    await user.type(screen.getByLabelText("Description"), "Cleaning");

    await user.click(screen.getByRole("switch", { name: "Repeats" }));
    await user.click(
      screen.getByRole("button", { name: "Save recurring expense" }),
    );

    expect(createRecurring).toHaveBeenCalledWith(
      "g1",
      expect.objectContaining({
        direction: "out",
        description: "Cleaning",
        frequency: "monthly",
      }),
      expect.stringMatching(/^[0-9a-f-]{36}$/),
    );
    expect(createExpense).not.toHaveBeenCalled();
  });

  /** An answer lost on the way back must not become a second rent. */
  it("sends a recurring expense again under the same key", async () => {
    createRecurring.mockRejectedValueOnce(new Error("Failed to fetch"));
    const user = userEvent.setup();
    renderForm();
    await enterAmount(user, "84.60");
    await user.type(screen.getByLabelText("Description"), "Cleaning");
    await user.click(screen.getByRole("switch", { name: "Repeats" }));

    const save = screen.getByRole("button", { name: "Save recurring expense" });
    await user.click(save);
    expect(
      await screen.findByText(
        "No answer from the server. Check your connection and save again.",
      ),
    ).toBeVisible();
    expect(createRecurring).toHaveBeenCalledTimes(1);
    await user.click(save);
    await waitFor(() => expect(createRecurring).toHaveBeenCalledTimes(2));

    const [first, second] = createRecurring.mock.calls;
    expect(second?.[2]).toBe(first?.[2]);
  });

  /**
   * An end before the first date used to reach the server and come back as a
   * failed write with no reason given. The sheet will not close on it with
   * Done, but its scrim will.
   */
  it("refuses a rule that ends before its first date, and says why", async () => {
    const user = userEvent.setup();
    renderForm();
    await enterAmount(user, "90");
    await user.type(screen.getByLabelText("Description"), "Internet");

    await user.click(screen.getByRole("switch", { name: "Repeats" }));
    await user.click(
      screen.getByRole("button", { name: /Every month on the/ }),
    );
    const repeat = sheet("Repeat");
    await user.click(repeat.getByRole("button", { name: /^Ends/ }));
    await user.click(repeat.getByRole("button", { name: "On a date" }));
    fireEvent.change(repeat.getByLabelText("On a date"), {
      target: { value: "2020-01-01" },
    });

    expect(repeat.getByLabelText("On a date")).toHaveAccessibleDescription(
      "The end date is before the first one.",
    );
    expect(repeat.getByRole("button", { name: "Done" })).toBeDisabled();

    await user.keyboard("{Escape}");
    await user.click(
      screen.getByRole("button", { name: "Save recurring expense" }),
    );

    expect(createRecurring).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The end date is before the first one.",
    );
  });

  /**
   * The series adds what has already come as it is saved, and the title says
   * so — "saved" alone, with nothing in the list behind it, is what sent
   * people to add the expense again by hand.
   */
  it("says the first one is in the group when it was added as it was saved", async () => {
    const user = userEvent.setup();
    renderForm();
    await enterAmount(user, "90");
    await user.type(screen.getByLabelText("Description"), "Internet");

    await user.click(screen.getByRole("switch", { name: "Repeats" }));
    await user.click(
      screen.getByRole("button", { name: "Save recurring expense" }),
    );

    expect(success).toHaveBeenCalledWith(
      "Internet added. The next one is on Nov 5, 2026.",
      expect.anything(),
    );
  });

  it("says when the first one will come when its date has not", async () => {
    const user = userEvent.setup();
    renderForm();
    createRecurring.mockResolvedValue({
      ok: true,
      data: { id: "r1", added: 0, addedFrom: null, next: "2026-11-05" },
    });
    await enterAmount(user, "90");
    await user.type(screen.getByLabelText("Description"), "Internet");

    await user.click(screen.getByRole("switch", { name: "Repeats" }));
    await user.click(
      screen.getByRole("button", { name: "Save recurring expense" }),
    );

    expect(success).toHaveBeenCalledWith(
      "Internet saved. The first one will be added on Nov 5, 2026.",
      expect.anything(),
    );
  });
});

describe("after saving", () => {
  /**
   * The drawer gets out of the way and says so from outside it, rather than
   * holding the group behind a confirmation screen.
   *
   * The line names the two facts people reopen entries to check — who paid
   * and how it was split — rather than repeating the description they have
   * just typed. It is rendered rather than formatted, because each fact is a
   * link back into the entry.
   */
  it("says what was saved, and leaves", async () => {
    const user = userEvent.setup();
    renderForm();

    await enterAmount(user, "84.60");
    await user.type(screen.getByLabelText("Description"), "Dinner");
    await user.click(screen.getByRole("button", { name: "Add expense" }));

    expect(success).toHaveBeenCalledWith("Expense added", {
      description: expect.anything(),
    });
    const line = render(success.mock.calls[0]?.[1]?.description as ReactElement)
      .container.textContent;
    expect(line).toMatch(/84\.60/);
    expect(line).toContain("Seb paid");
    expect(line).toContain("split 3 ways");
    expect(
      screen.queryByRole("button", { name: "Add expense" }),
    ).not.toBeInTheDocument();
  });
});

/**
 * A repayment recorded against the wrong person, taken back from its toast.
 *
 * The outstanding rows read alike — "Hervé pays you back", "Cyril pays you
 * back" — and one arrives already chosen, so the slip is a real debt cleared
 * in one press. The confirmation names who paid whom back, which is the moment
 * the slip is noticed, and the Undo beside it removes that repayment the way
 * Delete would.
 */
describe("taking a repayment back", () => {
  type Confirmation = [
    string,
    { description?: unknown; action?: { label: string; onClick: () => void } },
  ];

  /** Records the outstanding debt as it stands, and hands back its toast. */
  async function record(
    user: ReturnType<typeof userEvent.setup>,
  ): Promise<Confirmation> {
    await user.click(screen.getByRole("tab", { name: "Repayment" }));
    await user.click(screen.getByRole("button", { name: "Record repayment" }));
    return success.mock.calls.at(-1) as Confirmation;
  }

  it("offers an undo beside the sentence that says who paid whom", async () => {
    const user = userEvent.setup();
    renderForm();

    const [message, options] = await record(user);

    expect(message).toBe("Repayment recorded");
    expect(String(options.description)).toContain("Hervé paid you back");
    expect(options.action?.label).toBe("Undo");
  });

  it("takes it back out through the repayment's own delete, and says so", async () => {
    const user = userEvent.setup();
    renderForm();
    const [, options] = await record(user);

    options.action?.onClick();

    // The one way a repayment is removed, so the group is revalidated as a
    // deletion revalidates it and Activity keeps a Restore on the line.
    expect(deleteSettlement).toHaveBeenCalledWith("g1", "s1");
    expect(deleteExpense).not.toHaveBeenCalled();
    // And if the list behind is showing it, it leaves the way any other does.
    expect(leaveRow).toHaveBeenLastCalledWith("s1");
    await vi.waitFor(() =>
      expect(success).toHaveBeenLastCalledWith("Repayment deleted", {
        description: "Balances are back as they were.",
      }),
    );
    expect(stay).not.toHaveBeenCalled();
    expect(failure).not.toHaveBeenCalled();
  });

  /**
   * The key a repayment is recorded under is spent for good, deletion
   * included: sent again, it is answered with the repayment just taken back
   * and nothing new is written. So the next one has to go out under a key of
   * its own, or recording it again after an Undo would silently do nothing.
   */
  it("records it again afresh after an undo", async () => {
    const user = userEvent.setup();
    const first = renderForm();
    const [, firstToast] = await record(user);
    const firstKey = createSettlement.mock.calls[0]?.[2];

    firstToast.action?.onClick();
    await vi.waitFor(() =>
      expect(success).toHaveBeenLastCalledWith(
        "Repayment deleted",
        expect.anything(),
      ),
    );

    // The drawer closed on saving; recording again is Settle up opening it
    // anew.
    first.unmount();
    renderForm();
    createSettlement.mockResolvedValueOnce({
      ok: true,
      data: { settlementId: "s2" },
    });
    const [message, secondToast] = await record(user);

    expect(message).toBe("Repayment recorded");
    const secondKey = createSettlement.mock.calls[0]?.[2];
    expect(secondKey).toEqual(CLIENT_KEY);
    expect(secondKey).not.toBe(firstKey);

    // And its own Undo takes back this one, not the one before it.
    secondToast.action?.onClick();
    expect(deleteSettlement).toHaveBeenCalledTimes(1);
    expect(deleteSettlement).toHaveBeenCalledWith("g1", "s2");
  });

  /**
   * The toast that offered the Undo has gone by now, and whoever pressed it
   * believes the repayment went with it. Being wrong about that is worse than
   * the slip, so a failure says where the repayment still is.
   */
  it("says the repayment is still there when it was not taken back", async () => {
    const user = userEvent.setup();
    renderForm();
    deleteSettlement.mockResolvedValueOnce({ ok: false });
    const [, options] = await record(user);

    options.action?.onClick();

    await vi.waitFor(() =>
      expect(failure).toHaveBeenCalledWith(
        "The repayment is still recorded. Delete it from Transactions.",
      ),
    );
    expect(stay).toHaveBeenCalledOnce();
    expect(success).not.toHaveBeenCalledWith(
      "Repayment deleted",
      expect.anything(),
    );
  });

  it("says the same when the connection dropped on the way", async () => {
    const user = userEvent.setup();
    renderForm();
    deleteSettlement.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const [, options] = await record(user);

    options.action?.onClick();

    await vi.waitFor(() =>
      expect(failure).toHaveBeenCalledWith(
        "The repayment is still recorded. Delete it from Transactions.",
      ),
    );
  });

  /**
   * An expense keeps its plain confirmation. Its toast already links to the
   * sheet that fixes who paid and how it was split, which is what goes wrong
   * with an expense; it is a repayment that is wrong as a whole.
   */
  it("leaves an expense's confirmation as it was", async () => {
    const user = userEvent.setup();
    renderForm();

    await enterAmount(user, "84.60");
    await user.type(screen.getByLabelText("Description"), "Dinner");
    await user.click(screen.getByRole("button", { name: "Add expense" }));

    const [, options] = success.mock.calls.at(-1) as Confirmation;
    expect(options.action).toBeUndefined();
  });
});

describe("the amount field", () => {
  /**
   * The native keyboard will happily offer a fourth character after "1.23";
   * what stops it is the field refusing to hold one, not the keyboard.
   */
  it("refuses a third decimal in a two-decimal currency", async () => {
    const user = userEvent.setup();
    renderForm();

    await enterAmount(user, "1.239");

    expect(screen.getByRole("textbox", { name: "Amount" })).toHaveValue("1.23");
  });

  /** The keyboard's own decimal key is a comma across most of Europe. */
  it("takes a comma for the decimal separator", async () => {
    const user = userEvent.setup();
    renderForm();

    await enterAmount(user, "84,60");

    expect(screen.getByRole("textbox", { name: "Amount" })).toHaveValue(
      "84.60",
    );
  });

  /**
   * Copied out of a banking app, thousands and all. Every mark used to be read
   * as the decimal, which saved this as 1.23 — a figure plausible enough that
   * nothing on screen said it was a thousand times short.
   */
  /** Three digits after the comma are not cents: this was saved as 1.23. */
  it("reads a figure pasted whole as thousands, and one pasted in part as typed", async () => {
    const user = userEvent.setup();
    renderForm();
    const amount = screen.getByRole("textbox", { name: "Amount" });
    await user.click(amount);
    await user.paste("1,234");
    expect(amount).toHaveValue("1234");

    await user.clear(amount);
    await user.type(amount, "1.");
    await user.paste("234");
    expect(amount).toHaveValue("1.23");
  });

  it("keeps the thousands in a pasted amount", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByRole("textbox", { name: "Amount" }));
    await user.paste("1.234,56 €");

    expect(screen.getByRole("textbox", { name: "Amount" })).toHaveValue(
      "1234.56",
    );
  });

  /**
   * Yen has no minor unit. An amount already typed as francs has to be brought
   * with the new currency's rules rather than left as something the server
   * would only refuse at save time.
   */
  it("re-reads what is typed against a newly chosen currency", async () => {
    const user = userEvent.setup();
    renderForm();

    await enterAmount(user, "1200.50");
    await user.click(screen.getByRole("button", { name: "CHF" }));

    // Picking is the whole interaction: there is nothing to confirm after it.
    await user.click(sheet("Currency").getByRole("button", { name: /^JPY/ }));

    expect(screen.getByRole("textbox", { name: "Amount" })).toHaveValue("1200");
  });

  it("leads the currency list with the group's own currencies", async () => {
    const user = userEvent.setup();
    renderForm();
    await user.click(screen.getByRole("button", { name: "CHF" }));

    const currency = sheet("Currency");
    const heading = currency.getByRole("heading", { name: "In this group" });
    expect(
      within(heading.parentElement!).getByRole("button", { name: /^CHF/ }),
    ).toBeInTheDocument();
    // Listed once: not again under "All currencies".
    expect(currency.getAllByRole("button", { name: /^CHF/ })).toHaveLength(1);
  });

  /**
   * Typing after opening the picker went into the description behind it
   * ("Groceries at Migroseur"): focus stayed on the field that was open.
   */
  it("takes focus off the form when the currency list opens", async () => {
    const user = userEvent.setup();
    renderForm();
    const description = screen.getByRole("textbox", { name: /description/i });
    await user.click(description);
    expect(description).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "CHF" }));

    const dialog = screen.getByRole("dialog", { name: "Currency" });
    expect(dialog.contains(document.activeElement)).toBe(true);
    await user.keyboard("eur");
    expect(description).toHaveValue("");
  });

  it("lands in the search field when a pointer can type", async () => {
    const matchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes("pointer: fine"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      onchange: null,
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;
    try {
      const user = userEvent.setup();
      renderForm();
      await user.click(screen.getByRole("button", { name: "CHF" }));

      expect(
        sheet("Currency").getByRole("textbox", { name: "Search a currency" }),
      ).toHaveFocus();
    } finally {
      window.matchMedia = matchMedia;
    }
  });

  /**
   * The list leads with what the group already deals in, so the currency
   * somebody is reaching for is not an alphabet away (it opened on AED in a
   * euro group). Whatever is chosen is marked with a check and a tint wherever
   * it sits.
   */
  it("marks the currency already chosen", async () => {
    const user = userEvent.setup();
    renderForm();
    await user.click(screen.getByRole("button", { name: "CHF" }));

    const chosen = sheet("Currency").getByRole("button", { name: /^CHF/ });
    expect(chosen).toHaveAttribute("aria-current", "true");
  });

  /**
   * Search is the way past a hundred and fifty rows, and it has to reach the
   * ones nobody knows the code of. Accents are not typed on a phone keyboard
   * in a hurry, so they cannot be required either.
   */
  it("finds a currency by its country, accents and all", async () => {
    const user = userEvent.setup();
    renderForm();
    await user.click(screen.getByRole("button", { name: "CHF" }));

    const currency = sheet("Currency");
    await user.type(
      currency.getByRole("textbox", { name: "Search a currency" }),
      "united states",
    );

    expect(currency.getByRole("button", { name: /^USD/ })).toBeInTheDocument();
    expect(currency.queryByRole("button", { name: /^JPY/ })).toBeNull();
  });

  /** Starring is not choosing: it must not pick the row it is sitting in. */
  it("keeps a star from selecting the currency it belongs to", async () => {
    const user = userEvent.setup();
    renderForm();
    await user.click(screen.getByRole("button", { name: "CHF" }));

    const currency = sheet("Currency");
    await user.click(
      currency.getByRole("button", { name: "Add JPY to favourites" }),
    );

    // Still open, and still on the currency it came in with.
    expect(
      currency.getByRole("button", { name: "Remove JPY from favourites" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(currency.getByRole("button", { name: /^CHF/ })).toHaveAttribute(
      "aria-current",
      "true",
    );
  });
});

describe("payment method marks", () => {
  /**
   * Balancia ships no provider artwork. An operator who has the right to
   * display a logo drops it into `public/payment-methods/`, and until then the
   * lettermark stands in — so the row must render either way, and must never
   * show a broken image while it finds out.
   */
  it("falls back to a lettermark, and looks for an operator-supplied logo", async () => {
    const user = userEvent.setup();
    renderForm();
    await user.click(screen.getByRole("tab", { name: "Repayment" }));

    const twint = screen.getByRole("button", { name: /TWINT/ });
    // The lettermark is what is painted until a logo actually loads.
    expect(twint).toHaveTextContent("T");

    const logo = twint.querySelector("img");
    expect(logo).toHaveAttribute("src", "/payment-methods/twint.svg");
    // Decorative: the button already carries the method's name.
    expect(logo).toHaveAttribute("alt", "");
    expect(logo).toHaveStyle({ opacity: "0" });
  });
});

describe("the category picker", () => {
  /** An entry to reopen, so the edit flow can be exercised on a real pair. */
  const EDITABLE_EXPENSE = {
    kind: "expense" as const,
    id: "e1",
    type: "expense" as const,
    amountText: "84.60",
    currency: "CHF",
    exchangeRate: "",
    date: "2026-08-12",
    description: "Migros",
    category: "groceries",
    subcategory: "",
    notes: "",
    payerId: "herve",
    settleTo: null,
    includedIds: ["seb", "herve"],
    splitMethod: "equal" as const,
    splitValues: {},
    paymentMethod: "",
  };

  /**
   * Changing the parent clears the child.
   *
   * `fuel` is not a subcategory of `restaurants`, and carrying it across would
   * leave a pair the server refuses and the reader never chose. The form is
   * not what guarantees this — `expenseInputSchema` is — but it is where a
   * person would see it go wrong.
   */
  it("drops the subcategory when the category changes under it", async () => {
    const user = userEvent.setup();
    renderForm();

    const row = () => screen.getByRole("button", { name: /Category/ });

    await user.click(row());
    await user.click(screen.getByRole("button", { name: /^Transport/ }));
    await user.click(screen.getByRole("button", { name: "Fuel" }));
    expect(row()).toHaveTextContent("Transport");
    expect(row()).toHaveTextContent("Fuel");

    await user.click(row());
    await user.click(screen.getByRole("button", { name: /^Restaurants/ }));
    await user.click(screen.getByRole("button", { name: /^Just Restaurants/ }));

    expect(row()).toHaveTextContent("Restaurants");
    expect(row()).not.toHaveTextContent("Fuel");
  });

  it("reopens an entry on the pair it was saved with", async () => {
    const user = userEvent.setup();
    renderForm({
      editing: { ...EDITABLE_EXPENSE, category: "home", subcategory: "rent" },
    });

    const row = screen.getByRole("button", { name: /Category/ });
    expect(row).toHaveTextContent("Home");
    expect(row).toHaveTextContent("Rent");

    // And the child can be taken off again without touching the parent. The
    // sheet always opens at the root, so the pane is one tap away.
    await user.click(row);
    await user.click(screen.getByRole("button", { name: /^Home/ }));
    await user.click(screen.getByRole("button", { name: "Just Home" }));
    expect(row).toHaveTextContent("Home");
    expect(row).not.toHaveTextContent("Rent");
  });

  it("leaves an entry with no subcategory reading as complete", () => {
    renderForm({
      editing: { ...EDITABLE_EXPENSE, category: "home", subcategory: "" },
    });

    const row = screen.getByRole("button", { name: /Category/ });
    expect(row).toHaveTextContent("Home");
    // Never a placeholder for the missing half: "no subcategory" would make an
    // ordinary entry look unfinished.
    expect(row).not.toHaveTextContent("Not specified");
  });

  /**
   * A dialog focuses its first control when it opens, which in this sheet is
   * the search field — and on a phone that is a keyboard over the shortlist,
   * before anybody has said they want to search.
   */
  it("opens on the chips rather than in the search field", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByRole("button", { name: /Category/ }));

    const search = screen.getByRole("textbox", { name: "Search categories" });
    expect(search).not.toHaveFocus();
    // Focus still has to be inside the dialog, or nothing can be tabbed
    // through and Escape has nothing to close.
    expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(
      true,
    );

    // And it is still a search field the moment somebody wants one.
    await user.type(search, "lodg");
    expect(search).toHaveFocus();
    expect(
      screen.getByRole("button", { name: /^Lodging/ }),
    ).toBeInTheDocument();
  });
});

describe("the currency picker", () => {
  it("shows the selected currency's flag in the amount chip", () => {
    renderForm();

    const currency = screen.getByRole("button", { name: "CHF" });
    expect(within(currency).getByText("🇨🇭")).toBeInTheDocument();
  });

  /** The same rule as the category sheet: the list first, the keyboard later. */
  it("opens on the currency list rather than in the search field", async () => {
    const user = userEvent.setup();
    renderForm();

    // The pill beside the amount, not the currency's own row.
    await user.click(screen.getAllByRole("button", { name: /CHF/ })[0]);

    const search = screen.getByRole("textbox", {
      name: "Search a currency",
    });
    expect(search).not.toHaveFocus();
    expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(
      true,
    );

    await user.type(search, "yen");
    expect(search).toHaveFocus();
    expect(screen.getByRole("button", { name: /^JPY/ })).toBeInTheDocument();
  });
});

/**
 * Reopening an entry, which is the same screen with something already in it.
 *
 * The point of the rework is that nothing here is edit-only: the tabs, the
 * category picker and the currency list are the ones adding gets, and the only
 * differences are what saving does and the two things an entry that already
 * happened cannot become.
 */
/**
 * A rate is a fact about one pair of currencies. Kept across a change of
 * currency it was relabelled rather than emptied: the dollar rate sat under
 * "1 JPY in CHF", and a 10,000 yen dinner was saved at 9,200 francs.
 */
describe("the exchange rate, when the currency changes", () => {
  const rateField = () =>
    screen.getByRole("textbox", { name: /Exchange rate/ });
  const choose = async (
    user: ReturnType<typeof userEvent.setup>,
    from: string,
    to: string,
  ) => {
    await user.click(screen.getByRole("button", { name: from }));
    await user.click(
      sheet("Currency").getByRole("button", { name: new RegExp(`^${to}`) }),
    );
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("does not carry one currency's rate to the next", async () => {
    const user = userEvent.setup();
    renderForm();
    await enterAmount(user, "10000");
    await choose(user, "CHF", "USD");
    await user.type(rateField(), "0.92");

    await choose(user, "USD", "JPY");

    expect(rateField()).toHaveAccessibleName(/1 JPY/);
    expect(rateField()).toHaveValue("");
  });

  it("keeps the rate when the same currency is chosen again", async () => {
    const user = userEvent.setup();
    renderForm();
    await choose(user, "CHF", "USD");
    await user.type(rateField(), "0.92");

    await choose(user, "USD", "USD");

    expect(rateField()).toHaveValue("0.92");
  });

  /** An entry's own rate is never replaced — while it is still its own. */
  it("takes a suggestion for the new currency on an entry being corrected", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        Response.json({
          rate: url.includes("from=JPY") ? "0.0056" : "0.81",
          quotedOn: "2026-08-12",
          provider: "ECB",
        }),
      ),
    );
    renderForm({
      editing: {
        kind: "expense",
        id: "e1",
        type: "expense",
        amountText: "10000.00",
        currency: "USD",
        exchangeRate: "0.92",
        date: "2026-08-12",
        description: "Dinner",
        category: "",
        subcategory: "",
        notes: "",
        payerId: "herve",
        settleTo: null,
        includedIds: ["seb", "herve"],
        splitMethod: "equal",
        splitValues: {},
        paymentMethod: "",
      },
    });
    await screen.findByText(/0\.81/);
    expect(rateField()).toHaveValue("0.92");

    await choose(user, "USD", "JPY");

    await waitFor(() => expect(rateField()).toHaveValue("0.0056"));
  });

  /**
   * The tab puts the group's currency back and the debt then puts its own, in
   * one turn. A change measured against what was on screen would see none.
   */
  it("still opens a repayment in the debt's currency when it is the expense's too", async () => {
    const user = userEvent.setup();
    renderForm({ outstanding: [{ ...OUTSTANDING[0]!, currency: "USD" }] });
    await choose(user, "CHF", "USD");

    await user.click(screen.getByRole("tab", { name: "Repayment" }));

    expect(screen.getByRole("button", { name: "USD" })).toBeInTheDocument();
    expect(rateField()).toHaveValue("");
  });

  it("does not carry it to a debt in another currency either", async () => {
    const user = userEvent.setup();
    renderForm({
      outstanding: [
        { ...OUTSTANDING[0]!, currency: "EUR", amountFormatted: "€128.40" },
        {
          fromParticipantId: "cyril",
          fromName: "Cyril",
          toParticipantId: "seb",
          toName: "Seb",
          amountMinor: "9000",
          currency: "USD",
          amountFormatted: "$90.00",
        },
      ],
    });
    await user.click(screen.getByRole("tab", { name: "Repayment" }));
    await user.type(rateField(), "0.94");

    await user.click(screen.getByRole("button", { name: /Cyril/ }));

    expect(rateField()).toHaveAccessibleName(/1 USD/);
    expect(rateField()).toHaveValue("");
  });
});

/**
 * The draft is written a second after the last keystroke, and a saved form is
 * still on screen while it closes. A save inside that second put the draft
 * back after it had been thrown away, and the group offered a finished expense
 * as an unfinished one — which, added again, is the same dinner twice.
 */
describe("the draft of an entry that has been saved", () => {
  // jsdom animates nothing, so a sheet that closes is gone in the same turn. A
  // browser keeps it, and the form in it, until the slide has finished; this
  // holds the slide open so the form is there when its second is up.
  beforeEach(() => {
    Element.prototype.getAnimations = () => [
      { finished: new Promise(() => {}), pending: true } as Animation,
    ];
  });
  afterEach(() => {
    // @ts-expect-error -- jsdom has none to put back.
    delete Element.prototype.getAnimations;
  });

  const PAST_THE_DEBOUNCE = 1_300;
  const wait = () =>
    act(() => new Promise((done) => setTimeout(done, PAST_THE_DEBOUNCE)));
  const fill = () => {
    fireEvent.change(screen.getByRole("textbox", { name: "Amount" }), {
      target: { value: "48" },
    });
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "Airport taxi" },
    });
  };
  /** Whether the last thing asked of the store was to throw the draft away. */
  const leftNoDraft = () => {
    const last = (spy: { mock: { invocationCallOrder: number[] } }) =>
      spy.mock.invocationCallOrder.at(-1) ?? 0;
    return last(discardDraft) > last(saveDraft);
  };

  it("does not come back once the server has the entry", async () => {
    renderForm({}, "/groups/g1/expenses/new");
    fill();
    fireEvent.click(screen.getByRole("button", { name: "Add expense" }));
    await waitFor(() => expect(createExpense).toHaveBeenCalled());

    await wait();

    expect(discardDraft).toHaveBeenCalledWith("g1");
    expect(leftNoDraft()).toBe(true);
  });

  it("does not come back once the device has the entry", async () => {
    renderForm({}, "/groups/g1/expenses/new");
    setOnline(false);
    fill();
    fireEvent.click(screen.getByRole("button", { name: "Add expense" }));
    await waitFor(() => expect(enqueue).toHaveBeenCalled());

    await wait();

    expect(discardDraft).toHaveBeenCalledWith("g1");
    expect(leftNoDraft()).toBe(true);
  });

  it("is still kept when the save was refused", async () => {
    renderForm({}, "/groups/g1/expenses/new");
    createExpense.mockResolvedValue({ ok: false, error: "No." });
    fill();
    fireEvent.click(screen.getByRole("button", { name: "Add expense" }));
    await waitFor(() => expect(createExpense).toHaveBeenCalled());

    await wait();

    expect(saveDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        summary: { amount: "48", description: "Airport taxi" },
      }),
    );
    expect(leftNoDraft()).toBe(false);
  });
});

describe("editing an entry", () => {
  const EXPENSE = {
    kind: "expense" as const,
    id: "e1",
    type: "expense" as const,
    amountText: "84.60",
    currency: "CHF",
    exchangeRate: "",
    date: "2026-08-12",
    description: "Migros",
    category: "groceries",
    subcategory: "",
    notes: "Weekly shop",
    payerId: "herve",
    settleTo: null,
    includedIds: ["seb", "herve"],
    splitMethod: "equal" as const,
    splitValues: {},
    paymentMethod: "",
  };

  const SETTLEMENT = {
    kind: "settlement" as const,
    id: "s1",
    type: "settle" as const,
    amountText: "128.40",
    currency: "CHF",
    exchangeRate: "",
    date: "2026-08-12",
    description: "",
    category: "",
    subcategory: "",
    notes: "",
    payerId: "herve",
    settleTo: "seb",
    includedIds: [] as readonly string[],
    splitMethod: "equal" as const,
    splitValues: {},
    paymentMethod: "TWINT",
  };

  const save = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole("button", { name: "Save changes" }));
  };

  /**
   * The counterpart to "the drawer opens on the amount": a figure that is
   * already there is not one the reader came to type, so the drawer opens the
   * way it always did rather than dropping a caret into their existing number.
   */
  it("does not steal focus into an amount that is already filled", async () => {
    renderForm({ editing: EXPENSE });

    await waitFor(() =>
      expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(
        true,
      ),
    );
    expect(screen.getByRole("textbox", { name: "Amount" })).not.toHaveFocus();
  });

  it("opens on the entry it was given", () => {
    renderForm({ editing: EXPENSE });

    expect(screen.getByRole("dialog", { name: "Edit expense" })).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Amount" })).toHaveValue(
      "84.60",
    );
    expect(screen.getByRole("textbox", { name: "Description" })).toHaveValue(
      "Migros",
    );
    // The payer and the two people in the split, not the group's three — so
    // the stack counts itself against the group rather than saying "Everyone".
    expect(screen.getByRole("button", { name: /^Paid by/ })).toHaveTextContent(
      "2 of 3",
    );
  });

  /**
   * A repayment has nowhere to put a file or a comment, so they stay behind on
   * the expense. They did so without a word.
   */
  it("says what stays behind before an expense becomes a repayment", async () => {
    const user = userEvent.setup();
    renderForm({ editing: { ...EXPENSE, keeps: { files: 1, comments: 2 } } });
    expect(screen.queryByText(/stay with/)).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Repayment" }));
    expect(
      screen.getByText(
        "1 file and 2 comments stay with the original entry. To get them back, choose Change back in Activity.",
      ),
    ).toBeVisible();

    await user.click(screen.getByRole("tab", { name: "Expense" }));
    expect(screen.queryByText(/stay with/)).not.toBeInTheDocument();
  });

  it.each([
    [{ files: 0, comments: 1 }, /^1 comment stays with/],
    [{ files: 3, comments: 0 }, /^3 files stay with/],
    [{ files: 0, comments: 0 }, null],
  ])("counts only what there is: %o", async (keeps, words) => {
    const user = userEvent.setup();
    renderForm({ editing: { ...EXPENSE, keeps } });
    await user.click(screen.getByRole("tab", { name: "Repayment" }));
    if (words) expect(screen.getByText(words)).toBeVisible();
    else expect(screen.queryByText(/stays? with/)).not.toBeInTheDocument();
  });

  /** The button came back and nothing said whether the edit was kept. */
  it.each([
    ["an expense", EXPENSE, updateExpense],
    ["a repayment", SETTLEMENT, updateSettlement],
  ])("says so when no answer comes back for %s", async (_, editing, action) => {
    action.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const user = userEvent.setup();
    const onSaved = vi.fn();
    renderForm({ editing, onSaved });
    await save(user);

    expect(
      await screen.findByText(
        "No answer from the server. Check your connection and save again.",
      ),
    ).toBeVisible();
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();
  });

  it("saves an untouched entry as the update it is", async () => {
    const user = userEvent.setup();
    renderForm({ editing: EXPENSE });

    await save(user);

    expect(createExpense).not.toHaveBeenCalled();
    expect(updateExpense).toHaveBeenCalledTimes(1);
    const [groupId, expenseId, payload] = updateExpense.mock.calls[0];
    expect(groupId).toBe("g1");
    expect(expenseId).toBe("e1");
    expect(payload).toMatchObject({
      direction: "out",
      description: "Migros",
      amount: "8460",
      // No expense tab can show notes; what it cannot show it must not drop.
      notes: "Weekly shop",
    });
  });

  it("turns an expense into income without leaving the screen", async () => {
    const user = userEvent.setup();
    renderForm({ editing: EXPENSE });

    await user.click(screen.getByRole("tab", { name: "Income" }));
    await save(user);

    expect(updateExpense).toHaveBeenCalledTimes(1);
    expect(updateExpense.mock.calls[0][2]).toMatchObject({
      direction: "in",
      description: "Migros",
    });
  });

  it("moves an expense to the settlements table when it was a repayment", async () => {
    const user = userEvent.setup();
    renderForm({ editing: EXPENSE });

    await user.click(screen.getByRole("tab", { name: "Repayment" }));
    // The payer carries over as the one paying; who they repaid is the one
    // thing an expense cannot say, so it has to be picked.
    expect(screen.getByRole("radio", { name: "From: Hervé" })).toBeChecked();
    await user.click(screen.getByRole("radio", { name: "To: Seb" }));
    await save(user);

    expect(updateExpense).not.toHaveBeenCalled();
    expect(toSettlement).toHaveBeenCalledTimes(1);
    const [groupId, expenseId, payload, clientKey] = toSettlement.mock.calls[0];
    expect(groupId).toBe("g1");
    expect(expenseId).toBe("e1");
    // A move writes a row as surely as a create does, and replays the same way.
    expect(clientKey).toEqual(CLIENT_KEY);
    expect(payload).toMatchObject({
      fromParticipantId: "herve",
      toParticipantId: "seb",
      // The reader's own figure, not the outstanding debt's: they are saying
      // this entry was a repayment, not that it was that repayment.
      amount: "8460",
      // A note the expense already had is the one thing the title cannot
      // displace, so this one arrives unchanged.
      notes: "Weekly shop",
    });
  });

  /**
   * The usual expense has no notes, and what it does have is a description
   * that the settlements table can only hold as one. Losing "Migros" on the
   * way across left a repayment that said nothing about itself.
   */
  it("converts an expense's description into the repayment's note", async () => {
    const user = userEvent.setup();
    renderForm({ editing: { ...EXPENSE, notes: "" } });

    await user.click(screen.getByRole("tab", { name: "Repayment" }));
    expect(
      screen.getByRole("textbox", { name: "Description (optional)" }),
    ).toHaveValue("Migros");

    await user.click(screen.getByRole("radio", { name: "To: Seb" }));
    await save(user);

    expect(toSettlement.mock.calls[0][2]).toMatchObject({ notes: "Migros" });
  });

  it("reopens a settlement on its own pair and its own method", async () => {
    const user = userEvent.setup();
    renderForm({ editing: SETTLEMENT });

    expect(
      screen.getByRole("dialog", { name: "Edit repayment" }),
    ).toBeVisible();
    await save(user);

    expect(createSettlement).not.toHaveBeenCalled();
    expect(updateSettlement).toHaveBeenCalledTimes(1);
    const [groupId, settlementId, payload] = updateSettlement.mock.calls[0];
    expect(groupId).toBe("g1");
    expect(settlementId).toBe("s1");
    expect(payload).toMatchObject({
      fromParticipantId: "herve",
      toParticipantId: "seb",
      amount: "12840",
      // Read back from the stored label rather than replaced by whatever this
      // country's first method happens to be.
      paymentMethod: "TWINT",
    });
  });

  /**
   * A stored method the picker cannot match is not a mistake to correct: it is
   * an import, a provider since dropped from the list, or a name somebody
   * typed here themselves. All three are the truth about how the money moved.
   */
  it("reopens a repayment on a method the list cannot name", async () => {
    const user = userEvent.setup();
    renderForm({ editing: { ...SETTLEMENT, paymentMethod: "Poker chips" } });

    expect(
      screen.getByRole("button", { name: "Poker chips" }),
    ).toBeInTheDocument();

    // And the picker shows it as the answer, rather than showing none.
    await user.click(screen.getByRole("button", { name: "Poker chips" }));
    const picker = sheet("How was it paid");
    expect(picker.getByText("Named by you")).toBeInTheDocument();
    expect(picker.getByRole("button", { name: "Poker chips" })).toBeVisible();

    await user.keyboard("{Escape}");
    await save(user);

    expect(updateSettlement.mock.calls[0][2]).toMatchObject({
      paymentMethod: "Poker chips",
    });
  });

  it("reopens a repayment on the words it was recorded with", async () => {
    const user = userEvent.setup();
    renderForm({ editing: { ...SETTLEMENT, notes: "Bus tickets" } });

    const note = screen.getByRole("textbox", {
      name: "Description (optional)",
    });
    expect(note).toHaveValue("Bus tickets");

    await user.clear(note);
    await user.type(note, "Train tickets");
    await save(user);

    expect(updateSettlement.mock.calls[0][2]).toMatchObject({
      notes: "Train tickets",
    });
  });

  it("moves a settlement back to the expenses table", async () => {
    const user = userEvent.setup();
    renderForm({ editing: SETTLEMENT });

    await user.click(screen.getByRole("tab", { name: "Expense" }));
    await user.type(
      screen.getByRole("textbox", { name: "Description" }),
      "Concert tickets",
    );
    await save(user);

    expect(updateSettlement).not.toHaveBeenCalled();
    expect(toExpense).toHaveBeenCalledTimes(1);
    const [groupId, settlementId, payload, clientKey] = toExpense.mock.calls[0];
    expect(groupId).toBe("g1");
    expect(settlementId).toBe("s1");
    expect(clientKey).toEqual(CLIENT_KEY);
    expect(payload).toMatchObject({
      direction: "out",
      description: "Concert tickets",
      amount: "12840",
    });
  });

  it("does not offer to repeat something that already happened", () => {
    renderForm({ editing: EXPENSE });

    expect(screen.queryByRole("switch", { name: "Repeats" })).toBeNull();
  });

  it("offers to remove the entry, once it has been confirmed", async () => {
    const user = userEvent.setup();
    renderForm({ editing: EXPENSE });

    await user.click(screen.getByRole("button", { name: "Delete this entry" }));
    expect(deleteExpense).not.toHaveBeenCalled();

    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Delete",
      }),
    );
    expect(deleteExpense).toHaveBeenCalledWith("g1", "e1");
  });

  /**
   * It used to say the deletion could not be undone from the app, in a dialog
   * whose very next act was to raise a toast with an Undo on it — and the
   * detail screen's dialog, deleting the same entry, said the opposite.
   */
  it("tells the truth about the way back", async () => {
    const user = userEvent.setup();
    renderForm({ editing: EXPENSE });

    await user.click(screen.getByRole("button", { name: "Delete this entry" }));
    const dialog = screen.getByRole("alertdialog");

    expect(within(dialog).queryByText(/cannot be undone/)).toBeNull();
    expect(
      within(dialog).getByText(
        /undo this right after, or restore it later from Activity\./,
      ),
    ).toBeVisible();
  });

  it("removes a settlement from its own table", async () => {
    const user = userEvent.setup();
    renderForm({ editing: SETTLEMENT });

    await user.click(screen.getByRole("button", { name: "Delete this entry" }));
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Delete",
      }),
    );

    expect(deleteExpense).not.toHaveBeenCalled();
    expect(deleteSettlement).toHaveBeenCalledWith("g1", "s1");
  });

  /**
   * The drawer is gone by the time the reader changes their mind, so the offer
   * has to outlive it — and it has to name the entry that was open when Delete
   * was pressed, not whatever the form was reopened on afterwards.
   */
  it("offers an undo that puts the entry back", async () => {
    const user = userEvent.setup();
    renderForm({ editing: EXPENSE });

    await user.click(screen.getByRole("button", { name: "Delete this entry" }));
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Delete",
      }),
    );

    const [message, options] = success.mock.calls.at(-1) as [
      string,
      { action: { label: string; onClick: () => void } },
    ];
    expect(message).toBe("Entry deleted");
    expect(options.action.label).toBe("Undo");

    options.action.onClick();
    expect(restoreExpense).toHaveBeenCalledWith("g1", "e1");
    expect(restoreSettlement).not.toHaveBeenCalled();
    // The list it comes back to shows which one came back.
    await vi.waitFor(() => expect(markSaved).toHaveBeenLastCalledWith("e1"));

    // And the confirmation is gone. Everything outside a modal dialog is
    // out of reach, and the toaster is outside it like the rest of the page —
    // an Undo offered underneath one takes no taps at all.
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  /**
   * Only a new repayment can be taken back from its toast. Undoing an edit
   * would mean putting the old fields back, which is not what deleting the
   * repayment does — an Undo there would destroy the entry it claimed to
   * restore.
   */
  it("confirms an edited repayment without offering to take it back", async () => {
    const user = userEvent.setup();
    renderForm({ editing: SETTLEMENT });

    await save(user);

    const [message, options] = success.mock.calls.at(-1) as [
      string,
      { action?: unknown },
    ];
    expect(message).toBe("Changes saved");
    expect(options.action).toBeUndefined();
  });

  /** Nor one that was an expense a moment ago: that expense went with it. */
  it("offers no undo for an expense moved over as a repayment", async () => {
    const user = userEvent.setup();
    renderForm({ editing: EXPENSE });

    await user.click(screen.getByRole("tab", { name: "Repayment" }));
    await user.click(screen.getByRole("radio", { name: "To: Seb" }));
    await save(user);

    expect(toSettlement).toHaveBeenCalledTimes(1);
    const [, options] = success.mock.calls.at(-1) as [
      string,
      { action?: unknown },
    ];
    expect(options.action).toBeUndefined();
  });

  it("has no delete and no update when the entry is new", () => {
    renderForm();

    expect(
      screen.queryByRole("button", { name: "Delete this entry" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Add expense" })).toBeVisible();
  });

  /**
   * The saved-entry toast's "Paid by" and "Split between" link to the split
   * sheet of the entry they describe, naming it in the URL's fragment. The
   * drawer is what reads that, so this is where it is checked.
   */
  it("opens the split sheet when the link names it", () => {
    renderForm({ editing: EXPENSE }, "/groups/g1/expenses/e1/edit#sheet=split");

    expect(
      screen.getByRole("dialog", { name: "Payment and split" }),
    ).toBeInTheDocument();
  });

  it("opens no sheet for a name it does not know", () => {
    renderForm({ editing: EXPENSE }, "/groups/g1/expenses/e1/edit#sheet=payer");

    expect(
      screen.queryByRole("dialog", { name: "Payment and split" }),
    ).not.toBeInTheDocument();
  });
});

/**
 * An edit made from a copy somebody else has since saved over.
 *
 * The server refuses it and writes nothing. What the form owes the reader is
 * the reason, everything they typed still in place, and a way to see the entry
 * as it now stands. The refusal's own re-render brings that entry in as
 * `editing`, and it must replace neither their fields nor the version the next
 * save is checked against — pressing Save again would otherwise overwrite the
 * very change it was just refused for. Only Reload does both.
 */
describe("an edit somebody else saved first", () => {
  const OPENED = {
    kind: "expense" as const,
    id: "e1",
    type: "expense" as const,
    amountText: "84.60",
    currency: "CHF",
    exchangeRate: "",
    date: "2026-08-12",
    description: "Migros",
    category: "",
    subcategory: "",
    notes: "",
    payerId: "seb",
    settleTo: null,
    includedIds: ["seb", "herve"],
    splitMethod: "equal" as const,
    splitValues: {},
    paymentMethod: "",
    version: "2026-08-12T10:00:00.000000Z",
  };

  /** The same expense, as the other person left it. */
  const THEIRS = {
    ...OPENED,
    amountText: "91.20",
    description: "Migros and the wine",
    version: "2026-08-12T10:05:00.123456Z",
  };

  /** The server's words; the form only has to show them. */
  const REFUSED = {
    ok: false,
    error: "Somebody else changed this entry since you opened it.",
    code: "editConflict",
  };

  /** The drawer as the route renders it, around whichever copy it read. */
  const drawer = (editing: typeof OPENED) => (
    <AddEntryDrawer
      dismissTo="back"
      groupId="g1"
      members={MEMBERS}
      selfId="seb"
      currencyMode="converted"
      baseCurrency="CHF"
      defaultCurrency="CHF"
      timezone="Europe/Zurich"
      outstanding={OUTSTANDING}
      editing={editing}
    />
  );

  const description = () =>
    screen.getByRole("textbox", { name: "Description" });
  const amount = () => screen.getByRole("textbox", { name: "Amount" });
  const save = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole("button", { name: "Save changes" }));
  };

  it("says why, keeps what was typed, and reloads only when asked", async () => {
    const user = userEvent.setup();
    const view = renderForm({ editing: OPENED });
    updateExpense.mockResolvedValueOnce(REFUSED).mockResolvedValueOnce(REFUSED);

    await user.clear(description());
    await user.type(description(), "Migros, and Cyril's share");
    await save(user);

    // Sent with the version its fields were read from, and refused.
    expect(updateExpense.mock.calls[0][3]).toBe(OPENED.version);
    expect(await screen.findByText(REFUSED.error)).toBeVisible();
    expect(success).not.toHaveBeenCalled();

    // The refusal re-renders the route, which reads the entry afresh.
    view.rerender(drawer(THEIRS));

    expect(description()).toHaveValue("Migros, and Cyril's share");
    expect(amount()).toHaveValue("84.60");

    // Still the copy this reader opened, so still refused — never an
    // overwrite of the change it was refused for a moment ago.
    await save(user);
    expect(updateExpense.mock.calls[1][3]).toBe(OPENED.version);
    expect(await screen.findByText(REFUSED.error)).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Reload" }));

    expect(description()).toHaveValue("Migros and the wine");
    expect(amount()).toHaveValue("91.20");
    expect(screen.queryByText(REFUSED.error)).not.toBeInTheDocument();

    await save(user);
    expect(updateExpense).toHaveBeenCalledTimes(3);
    expect(updateExpense.mock.calls[2][3]).toBe(THEIRS.version);
  });

  it("offers no reload for a refusal that has nothing to do with a copy", async () => {
    const user = userEvent.setup();
    renderForm({ editing: OPENED });
    updateExpense.mockResolvedValueOnce({
      ok: false,
      error: "You do not have access to this group.",
    });

    await save(user);

    expect(
      await screen.findByText("You do not have access to this group."),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Reload" }),
    ).not.toBeInTheDocument();
  });

  it("sends a repayment's version too", async () => {
    const user = userEvent.setup();
    renderForm({
      editing: {
        ...OPENED,
        kind: "settlement",
        id: "s1",
        type: "settle",
        description: "",
        settleTo: "herve",
        includedIds: [],
      },
    });

    await save(user);

    expect(updateSettlement).toHaveBeenCalledTimes(1);
    expect(updateSettlement.mock.calls[0][3]).toBe(OPENED.version);
  });

  /*
   * A change of type replaces the entry, so it is an edit like the other two:
   * without the version it wrote over whatever somebody had just corrected.
   */
  it("sends the version with a change of type, and offers the reload", async () => {
    const user = userEvent.setup();
    renderForm({ editing: OPENED });
    toSettlement.mockResolvedValueOnce(REFUSED);

    await user.click(screen.getByRole("tab", { name: "Repayment" }));
    await user.click(screen.getByRole("radio", { name: "To: Hervé" }));
    await save(user);

    expect(toSettlement.mock.calls[0][4]).toBe(OPENED.version);
    expect(await screen.findByText(REFUSED.error)).toBeVisible();
    expect(screen.getByRole("button", { name: "Reload" })).toBeVisible();
  });

  it("sends it with the change back as well", async () => {
    const user = userEvent.setup();
    renderForm({
      editing: {
        ...OPENED,
        kind: "settlement",
        id: "s1",
        type: "settle",
        description: "Migros",
        settleTo: "herve",
        includedIds: [],
      },
    });

    await user.click(screen.getByRole("tab", { name: "Expense" }));
    if (!description().getAttribute("value")) {
      await user.type(description(), "Migros");
    }
    await save(user);

    expect(toExpense.mock.calls[0][4]).toBe(OPENED.version);
  });
});

/**
 * Where the drawer goes when it closes.
 *
 * `dismissTo="back"` is the intercepted route's way out, and it is right for
 * everything that leaves the entry where it was. It is wrong for the two things
 * that do not: a deletion and a change of type across the two tables both take
 * the screen behind the drawer with them, and popping onto it lands on a 404.
 *
 * Those two leave by replacing rather than pushing, because the URL they are
 * on edits an entry that has gone and is not a place to come back to. A
 * conversion knows where the entry went and goes there; a deletion has nowhere
 * to point at and falls back on the group.
 */
describe("leaving the drawer", () => {
  const EXPENSE = {
    kind: "expense" as const,
    id: "e1",
    type: "expense" as const,
    amountText: "84.60",
    currency: "CHF",
    exchangeRate: "",
    date: "2026-08-12",
    description: "Migros",
    category: "",
    subcategory: "",
    notes: "",
    payerId: "seb",
    settleTo: null,
    includedIds: ["seb", "herve"],
    splitMethod: "equal" as const,
    splitValues: {},
    paymentMethod: "",
  };

  const SETTLEMENT = {
    kind: "settlement" as const,
    id: "s1",
    type: "settle" as const,
    amountText: "128.40",
    currency: "CHF",
    exchangeRate: "",
    date: "2026-08-12",
    description: "",
    category: "",
    subcategory: "",
    notes: "",
    payerId: "herve",
    settleTo: "seb",
    includedIds: [],
    splitMethod: "equal" as const,
    splitValues: {},
    paymentMethod: "TWINT",
  };

  it("goes back after an edit that left the entry where it was", async () => {
    const user = userEvent.setup();
    renderForm({ editing: EXPENSE });

    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await vi.waitFor(() => expect(back).toHaveBeenCalled());
    expect(push).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });

  it("goes to the group after a deletion, which leaves nothing to see", async () => {
    const user = userEvent.setup();
    renderForm({ editing: EXPENSE });

    await user.click(screen.getByRole("button", { name: "Delete this entry" }));
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Delete",
      }),
    );

    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith("/groups/g1"));
    expect(back).not.toHaveBeenCalled();
  });

  it("opens the repayment an expense was turned into", async () => {
    const user = userEvent.setup();
    renderForm({ editing: EXPENSE });

    await user.click(screen.getByRole("tab", { name: "Repayment" }));
    await user.click(screen.getByRole("radio", { name: "To: Hervé" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    // The id the conversion handed back, not the one in the URL — that one
    // belongs to the row it has just removed.
    await vi.waitFor(() =>
      expect(replace).toHaveBeenCalledWith("/groups/g1/settlements/s2"),
    );
    expect(back).not.toHaveBeenCalled();
  });

  /**
   * The list the reader came from, kept across a change of type.
   *
   * A conversion is the one save that does not go back the way it came: the
   * entry has moved to another table, so the drawer replaces its way onto the
   * new entry's screen instead of popping onto the old one's. That screen is
   * where Back gets pressed, and without the filters riding along it led to
   * the whole of the group's history, at the top — the reader having done
   * nothing but correct what an entry was.
   */
  it("keeps the list's filters across a change of type", async () => {
    const user = userEvent.setup();
    renderForm(
      { editing: EXPENSE },
      "/groups/g1/expenses/e1/edit#cat=lodging&q=h%C3%B4tel",
    );

    await user.click(screen.getByRole("tab", { name: "Repayment" }));
    await user.click(screen.getByRole("radio", { name: "To: Hervé" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await vi.waitFor(() =>
      expect(replace).toHaveBeenCalledWith(
        "/groups/g1/settlements/s2?cat=lodging&q=h%C3%B4tel",
      ),
    );
  });

  it("keeps them going the other way too", async () => {
    const user = userEvent.setup();
    renderForm(
      { editing: SETTLEMENT },
      "/groups/g1/settlements/s1/edit#kind=settlement",
    );

    await user.click(screen.getByRole("tab", { name: "Expense" }));
    await user.type(
      screen.getByRole("textbox", { name: "Description" }),
      "Concert tickets",
    );
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await vi.waitFor(() =>
      expect(replace).toHaveBeenCalledWith(
        "/groups/g1/expenses/e2?kind=settlement",
      ),
    );
  });

  it("carries nothing to the group after a deletion", async () => {
    const user = userEvent.setup();
    renderForm({ editing: EXPENSE }, "/groups/g1/expenses/e1/edit#cat=lodging");

    await user.click(screen.getByRole("button", { name: "Delete this entry" }));
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Delete",
      }),
    );

    // The group overview is not a list and has no filters to keep. Hanging the
    // transactions list's own query on it would be a query nothing reads.
    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith("/groups/g1"));
  });

  it("opens the expense a repayment was turned into", async () => {
    const user = userEvent.setup();
    renderForm({ editing: SETTLEMENT });

    await user.click(screen.getByRole("tab", { name: "Expense" }));
    await user.type(
      screen.getByRole("textbox", { name: "Description" }),
      "Concert tickets",
    );
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await vi.waitFor(() =>
      expect(replace).toHaveBeenCalledWith("/groups/g1/expenses/e2"),
    );
    expect(back).not.toHaveBeenCalled();
  });

  /**
   * *When* it leaves, which for a moved entry is not a matter of taste.
   *
   * The Server Action that moved it re-renders `/expenses/<id>/edit` on its
   * way back, and that route loads the expense which is no longer there. A
   * departure held for the slide-out arrives after the 404 the route answered,
   * and the reader is stranded on the not-found screen. So the action is held
   * open here and released by hand: nothing but microtasks runs between the
   * result arriving and the assertion, and it has already gone.
   */
  it("leaves the moment the entry moved, without waiting for the slide-out", async () => {
    const user = userEvent.setup();
    renderForm({ editing: EXPENSE });
    const moved = held(toSettlement);

    await user.click(screen.getByRole("tab", { name: "Repayment" }));
    await user.click(screen.getByRole("radio", { name: "To: Hervé" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(replace).not.toHaveBeenCalled();

    await act(async () => moved({ ok: true, data: { settlementId: "s2" } }));

    expect(replace).toHaveBeenCalledWith("/groups/g1/settlements/s2");
    expect(back).not.toHaveBeenCalled();
  });

  /** An entry still in place has a screen behind it, so that one does wait. */
  it("holds an ordinary edit until the drawer has slid away", async () => {
    const user = userEvent.setup();
    renderForm({ editing: EXPENSE });
    const saved = held(updateExpense);

    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await act(async () => saved({ ok: true, data: undefined }));

    expect(back).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(back).toHaveBeenCalled());
    expect(push).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });
});

/**
 * Stops an action mid-flight and hands back the handle that finishes it.
 *
 * Timing is the assertion in the two tests above, and neither the clock nor
 * fake timers can carry it: real time makes them a race against however loaded
 * the machine is, and faking it deadlocks a tree this deep. Releasing the
 * result by hand inside `act` leaves microtasks as the only thing that has
 * run, which is exactly the window the drawer has to leave in.
 */
function held(action: ReturnType<typeof vi.fn>) {
  let release!: (result: unknown) => void;
  action.mockReturnValue(
    new Promise((resolve) => {
      release = resolve;
    }),
  );
  return release;
}

/**
 * Who is repaying whom, when the answer is not one of the group's debts.
 *
 * The outstanding list is the right way into a new repayment and the wrong way
 * to change one: a recorded settlement has already cleared the debt it was for,
 * so its own pair is never in that list, and correcting a wrong name means
 * naming somebody who never owed anything.
 */
describe("picking the people on a repayment", () => {
  const SETTLEMENT = {
    kind: "settlement" as const,
    id: "s1",
    type: "settle" as const,
    amountText: "128.40",
    currency: "CHF",
    exchangeRate: "",
    date: "2026-08-12",
    description: "",
    category: "",
    subcategory: "",
    notes: "",
    payerId: "herve",
    settleTo: "seb",
    includedIds: [] as readonly string[],
    splitMethod: "equal" as const,
    splitValues: {},
    paymentMethod: "TWINT",
  };

  it("offers the whole group on both sides, not just its debts", () => {
    renderForm({ editing: SETTLEMENT });

    expect(screen.queryByText("Outstanding")).toBeNull();
    for (const name of ["Seb", "Hervé", "Cyril"]) {
      expect(
        screen.getByRole("radio", { name: `From: ${name}` }),
      ).toBeVisible();
      expect(screen.getByRole("radio", { name: `To: ${name}` })).toBeVisible();
    }
    expect(screen.getByRole("radio", { name: "From: Hervé" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "To: Seb" })).toBeChecked();
  });

  it("keeps each side to one person", async () => {
    const user = userEvent.setup();
    renderForm({ editing: SETTLEMENT });

    await user.click(screen.getByRole("radio", { name: "To: Cyril" }));

    expect(screen.getByRole("radio", { name: "To: Cyril" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "To: Seb" })).not.toBeChecked();
    // The other side is untouched by a choice on this one.
    expect(screen.getByRole("radio", { name: "From: Hervé" })).toBeChecked();
  });

  /** Naming the person who holds the other side can only mean reversing it. */
  it("swaps the two rather than putting one person on both sides", async () => {
    const user = userEvent.setup();
    renderForm({ editing: SETTLEMENT });

    await user.click(screen.getByRole("radio", { name: "From: Seb" }));

    expect(screen.getByRole("radio", { name: "From: Seb" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "To: Hervé" })).toBeChecked();
  });

  it("saves the people it was given, debt or no debt", async () => {
    const user = userEvent.setup();
    renderForm({ editing: SETTLEMENT });

    // Cyril owes nobody in OUTSTANDING, which is exactly the point.
    await user.click(screen.getByRole("radio", { name: "To: Cyril" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(updateSettlement).toHaveBeenCalledTimes(1);
    expect(updateSettlement.mock.calls[0][2]).toMatchObject({
      fromParticipantId: "herve",
      toParticipantId: "cyril",
      amount: "12840",
    });
  });

  it("cannot be saved until both sides are named", async () => {
    const user = userEvent.setup();
    renderForm({
      editing: {
        ...SETTLEMENT,
        kind: "expense" as const,
        id: "e1",
        type: "expense" as const,
        description: "Migros",
        settleTo: null,
      },
    });

    await user.click(screen.getByRole("tab", { name: "Repayment" }));
    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();

    await user.click(screen.getByRole("radio", { name: "To: Seb" }));
    expect(
      screen.getByRole("button", { name: "Save changes" }),
    ).not.toBeDisabled();
  });

  /** Adding one still starts from a debt: that is what makes it one tap. */
  it("still leads a new repayment with what is outstanding", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByRole("tab", { name: "Repayment" }));

    expect(screen.getByText("Outstanding")).toBeVisible();
    expect(screen.queryByRole("radio", { name: "From: Seb" })).toBeNull();
  });
});

/**
 * Opened from a screen that has already stated the debt.
 *
 * The settle-up screen and the overview's settlement list both name a pair and
 * a figure before anybody taps anything. What must not happen next is the form
 * asking the same three questions again — and what must not happen either is
 * the figure being taken on trust from a link that may be minutes old. The
 * link names the pair in the URL's fragment, and the drawer prices it from the
 * balances it was handed.
 */
/**
 * Settle up's "Record a repayment": for a payment its list has no row for,
 * so the drawer opens on the tab and asks, rather than on the largest debt as
 * switching to the tab does.
 */
describe("a drawer opened on the Repayment tab", () => {
  it("opens with nobody picked, and asks who is paying whom", () => {
    renderForm({}, "/groups/g1/expenses/new#type=settle");

    expect(screen.getByRole("tab", { name: "Repayment" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      screen.getByRole("button", { name: /Hervé pays you back/ }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("textbox", { name: "Paying back" })).toHaveValue(
      "",
    );
    expect(screen.getByText("Pick who is paying whom.")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Record repayment" }),
    ).toBeDisabled();
  });

  it("gives way to a stated debt, which says more", () => {
    renderForm(
      {},
      "/groups/g1/expenses/new#type=settle&settleFrom=herve&settleTo=seb&settleIn=CHF",
    );

    expect(screen.getByRole("textbox", { name: "Paying back" })).toHaveValue(
      "128.40",
    );
  });
});

describe("a drawer opened on a stated debt", () => {
  const STATED =
    "/groups/g1/expenses/new#settleFrom=herve&settleTo=seb&settleIn=CHF";

  it("opens on the settle tab with the pair and the amount filled in", () => {
    renderForm({}, STATED);

    expect(screen.getByRole("tab", { name: "Repayment" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("textbox", { name: "Paying back" })).toHaveValue(
      "128.40",
    );
    expect(screen.getByText("Hervé pays you back")).toBeVisible();
  });

  it("records that pair without anybody touching the form", async () => {
    const user = userEvent.setup();
    renderForm({}, STATED);

    await user.click(screen.getByRole("button", { name: "Record repayment" }));

    expect(createSettlement).toHaveBeenCalledWith(
      "g1",
      expect.objectContaining({
        fromParticipantId: "herve",
        toParticipantId: "seb",
        amount: "12840",
        currency: "CHF",
      }),
      CLIENT_KEY,
    );
  });

  /**
   * The chip the settle screen was showing, which is how the money moved.
   *
   * The label is what the column stores, so the code makes the trip and the
   * words are looked up here — a settlement still reads "TWINT" years after
   * the picker's list has moved on, in whatever language it was recorded in.
   */
  it("opens with the method the settle screen was showing", () => {
    renderForm({}, `${STATED}&settleVia=twint`);

    expect(screen.getByRole("button", { name: /TWINT/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("records it without anybody touching the picker", async () => {
    const user = userEvent.setup();
    renderForm({}, `${STATED}&settleVia=twint`);

    await user.click(screen.getByRole("button", { name: "Record repayment" }));

    expect(createSettlement).toHaveBeenCalledWith(
      "g1",
      expect.objectContaining({ paymentMethod: "TWINT" }),
      CLIENT_KEY,
    );
  });

  it("leaves the picker untouched when the link named no method", async () => {
    const user = userEvent.setup();
    renderForm({}, STATED);

    await user.click(screen.getByRole("button", { name: "Record repayment" }));

    expect(createSettlement).toHaveBeenCalledWith(
      "g1",
      expect.objectContaining({ paymentMethod: "" }),
      CLIENT_KEY,
    );
  });

  /**
   * A debt somebody else cleared while this reader was looking at it. The
   * balances no longer list it, so there is no amount, and the two names stand
   * on their own rather than a figure nobody owes any more being typed in for
   * them.
   */
  it("names the people but no amount once the debt is gone", () => {
    renderForm({ outstanding: [] }, STATED);

    expect(screen.getByRole("tab", { name: "Repayment" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("textbox", { name: "Paying back" })).toHaveValue(
      "",
    );
    expect(screen.getByRole("radio", { name: "From: Hervé" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "To: Seb" })).toBeChecked();
  });

  it("opens on an expense when no debt was stated", () => {
    renderForm({}, "/groups/g1/expenses/new");

    expect(screen.getByRole("tab", { name: "Expense" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });
});

/**
 * Saving with no server to save to.
 *
 * The behaviour these pin is the one the feature exists for: an expense typed
 * abroad, with the radio finding nothing, has to end up somewhere it will not
 * be lost — and the person typing it has to be told which of the two things
 * just happened, because "added to the group" and "held on this phone" are not
 * the same promise.
 */
describe("with no network", () => {
  it("keeps the expense on the device instead of calling the server", async () => {
    const user = userEvent.setup();
    renderForm({}, "/groups/g1/expenses/new");
    setOnline(false);

    await enterAmount(user, "84.60");
    await user.type(screen.getByLabelText("Description"), "Dinner");
    await user.click(screen.getByRole("button", { name: "Add expense" }));

    expect(createExpense).not.toHaveBeenCalled();
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        groupId: "g1",
        clientKey: CLIENT_KEY,
        payload: expect.objectContaining({
          description: "Dinner",
          amount: "8460",
          currency: "CHF",
          direction: "out",
        }),
      }),
    );
  });

  it("says it is on the device, not that it is in the group", async () => {
    const user = userEvent.setup();
    renderForm({}, "/groups/g1/expenses/new");
    setOnline(false);

    await enterAmount(user, "84.60");
    await user.type(screen.getByLabelText("Description"), "Dinner");
    await user.click(screen.getByRole("button", { name: "Add expense" }));

    // "Expense added" would be a claim about the group's balances, which have
    // not moved and will not until this reaches a server.
    expect(success).toHaveBeenCalledWith(
      "Saved on this device",
      expect.anything(),
    );
  });

  it("queues an entry whose request never came back", async () => {
    // The browser said there was a network and there was not — a captive
    // portal, a tunnel, a server that went away mid-request. Same destination,
    // and under the key that attempt already used: if the write did land, the
    // replay finds it and adds nothing.
    const user = userEvent.setup();
    renderForm({}, "/groups/g1/expenses/new");
    createExpense.mockRejectedValue(new TypeError("Failed to fetch"));

    await enterAmount(user, "84.60");
    await user.type(screen.getByLabelText("Description"), "Dinner");
    await user.click(screen.getByRole("button", { name: "Add expense" }));

    const sentKey = createExpense.mock.calls[0][2] as string;
    expect(sentKey).toEqual(CLIENT_KEY);
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ clientKey: sentKey }),
    );
  });

  it("stamps the entry with whoever typed it", async () => {
    // The queue outlives the session. If somebody else signs in on this phone
    // before a network turns up, this is what stops the flush sending Seb's
    // dinner as theirs.
    const user = userEvent.setup();
    renderForm({}, "/groups/g1/expenses/new", {
      userId: "user-seb",
      groupId: "g1",
      participantId: "seb",
    });
    setOnline(false);

    await enterAmount(user, "84.60");
    await user.type(screen.getByLabelText("Description"), "Dinner");
    await user.click(screen.getByRole("button", { name: "Add expense" }));

    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: { kind: "user", userId: "user-seb" },
      }),
    );
  });

  it("stamps a guest's entry with their seat in the group", async () => {
    const user = userEvent.setup();
    renderForm({}, "/groups/g1/expenses/new", {
      userId: null,
      groupId: "g1",
      participantId: "herve",
    });
    setOnline(false);

    await enterAmount(user, "12");
    await user.type(screen.getByLabelText("Description"), "Coffee");
    await user.click(screen.getByRole("button", { name: "Add expense" }));

    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: { kind: "participant", groupId: "g1", participantId: "herve" },
      }),
    );
  });

  it("does not queue an edit of an entry whose version it does not know", async () => {
    // Without the version there is nothing for the server to refuse a stale
    // copy by, and replayed later it would land over whatever happened since.
    // So it goes to the server now, and its failure surfaces.
    const user = userEvent.setup();
    renderForm({
      editing: {
        kind: "expense" as const,
        id: "e1",
        type: "expense" as const,
        amountText: "84.60",
        currency: "CHF",
        exchangeRate: "",
        date: "2026-08-12",
        description: "Migros",
        category: "groceries",
        subcategory: "",
        notes: "",
        payerId: "herve",
        settleTo: null,
        includedIds: ["seb", "herve"],
        splitMethod: "equal" as const,
        splitValues: {},
        paymentMethod: "",
      },
    });
    setOnline(false);

    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(queueEdit).not.toHaveBeenCalled();
    expect(updateExpense).toHaveBeenCalled();
  });
});

describe("editing with no network", () => {
  const migros = {
    kind: "expense" as const,
    id: "e1",
    type: "expense" as const,
    amountText: "84.60",
    currency: "CHF",
    exchangeRate: "",
    date: "2026-08-12",
    description: "Migros",
    category: "groceries",
    subcategory: "",
    notes: "",
    payerId: "herve",
    settleTo: null,
    includedIds: ["seb", "herve"],
    splitMethod: "equal" as const,
    splitValues: {},
    paymentMethod: "",
    version: "2026-08-12 10:00:00.000001+00",
  };
  const save = () => screen.getByRole("button", { name: "Save changes" });

  it("keeps the change with the version it was made from", async () => {
    const user = userEvent.setup();
    renderForm({ editing: migros });
    setOnline(false);

    await enterAmount(user, "{Backspace>5/}90");
    await user.click(save());

    expect(updateExpense).not.toHaveBeenCalled();
    expect(queueEdit).toHaveBeenCalledWith(
      expect.objectContaining({
        clientKey: CLIENT_KEY,
        expenseId: "e1",
        baseVersion: "2026-08-12 10:00:00.000001+00",
        payload: expect.objectContaining({
          description: "Migros",
          amount: "9000",
        }),
        people: expect.objectContaining({ herve: "Hervé" }),
      }),
    );
    expect(success).toHaveBeenCalledWith(
      "Saved on this device",
      expect.anything(),
    );
    // A half-written new entry in this group is none of this edit's business.
    expect(discardDraft).not.toHaveBeenCalled();
  });

  it("queues an edit that got no answer under the key it was sent with", async () => {
    const user = userEvent.setup();
    renderForm({ editing: migros });
    updateExpense.mockRejectedValue(new TypeError("Failed to fetch"));

    await user.click(save());

    const sentKey = updateExpense.mock.calls[0]![4] as string;
    expect(sentKey).toEqual(CLIENT_KEY);
    expect(queueEdit).toHaveBeenCalledWith(
      expect.objectContaining({ clientKey: sentKey }),
    );
  });

  it("says which queued edit it was filled from", async () => {
    const user = userEvent.setup();
    renderForm({ editing: migros, fromDevice: { replaces: "earlier-key" } });
    setOnline(false);

    await user.click(save());

    expect(queueEdit).toHaveBeenCalledWith(
      expect.objectContaining({ replaces: "earlier-key" }),
    );
  });

  it("offers no Delete on a copy from the device", async () => {
    renderForm({ editing: migros, fromDevice: {} });

    expect(
      screen.queryByRole("button", { name: "Delete entry" }),
    ).not.toBeInTheDocument();
  });

  it("asks for the rate now rather than queue a change that will be refused", async () => {
    const user = userEvent.setup();
    renderForm({ editing: { ...migros, currency: "EUR" } });
    setOnline(false);

    await user.click(save());

    expect(queueEdit).not.toHaveBeenCalled();
    expect(
      await screen.findByText(/Type the exchange rate/),
    ).toBeInTheDocument();
  });

  it("stays open when the device will not keep the change", async () => {
    const user = userEvent.setup();
    renderForm({ editing: migros });
    setOnline(false);
    queueEdit.mockRejectedValueOnce(new Error("full"));

    await user.click(save());

    expect(
      await screen.findByText(/could not keep this change/),
    ).toBeInTheDocument();
    expect(success).not.toHaveBeenCalled();
  });
});

describe("a repayment with no network", () => {
  it("is kept on the device, with who paid whom", async () => {
    const user = userEvent.setup();
    renderForm({}, "/groups/g1/expenses/new");
    setOnline(false);

    await user.click(screen.getByRole("tab", { name: "Repayment" }));
    await user.click(screen.getByRole("button", { name: "Record repayment" }));

    expect(createSettlement).not.toHaveBeenCalled();
    expect(queueRepayment).toHaveBeenCalledWith(
      expect.objectContaining({
        clientKey: CLIENT_KEY,
        payload: expect.objectContaining({
          fromParticipantId: "herve",
          toParticipantId: "seb",
          amount: "12840",
        }),
        people: expect.objectContaining({ herve: "Hervé", seb: "Seb" }),
      }),
    );
  });

  it("goes in the queue under the key the unanswered attempt used", async () => {
    const user = userEvent.setup();
    renderForm({}, "/groups/g1/expenses/new");
    createSettlement.mockRejectedValue(new TypeError("Failed to fetch"));

    await user.click(screen.getByRole("tab", { name: "Repayment" }));
    await user.click(screen.getByRole("button", { name: "Record repayment" }));

    const sentKey = createSettlement.mock.calls[0]![2] as string;
    expect(queueRepayment).toHaveBeenCalledWith(
      expect.objectContaining({ clientKey: sentKey }),
    );
  });

  it("claims nothing about balances it does not have", async () => {
    const user = userEvent.setup();
    renderForm(
      { outstanding: [], balancesUnknown: true },
      "/groups/g1/expenses/new",
    );
    setOnline(false);

    await user.click(screen.getByRole("tab", { name: "Repayment" }));

    expect(
      screen.getByText(/Balances are not available offline/),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/Everyone is settled up/),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("radiogroup", { name: "From" }),
    ).toBeInTheDocument();
    // Nobody is picked for them, so the form says that is what is missing.
    expect(screen.getByText("Pick who is paying whom.")).toBeInTheDocument();
  });
});

/**
 * What a dictated sentence says about people.
 *
 * The money goes straight into its fields, because a wrong figure is visible
 * in the field it landed in. A name is not: a payer nobody chose looks
 * exactly like a payer somebody did, and the split row would read as true. So
 * the people stop at a chip, and these are the two taps that dispose.
 *
 * The recogniser is faked — jsdom has no microphone, and Chrome's answers a
 * web service — and the cloud question is answered in advance, since what is
 * under test starts after the words arrive.
 */
describe("what a dictated sentence says about people", () => {
  interface FakeRecognition {
    lang: string;
    interimResults: boolean;
    continuous: boolean;
    onresult: ((event: unknown) => void) | null;
    onspeechend: (() => void) | null;
    onerror: ((event: { error: string }) => void) | null;
    onend: (() => void) | null;
    start(): void;
    stop(): void;
    abort(): void;
  }

  let engine: FakeRecognition | null = null;

  beforeEach(() => {
    const fake: FakeRecognition = {
      lang: "",
      interimResults: false,
      continuous: false,
      onresult: null,
      onspeechend: null,
      onerror: null,
      onend: null,
      start() {},
      stop() {},
      abort() {},
    };
    engine = fake;
    // `new` on a function returning an object yields that object, which keeps
    // the wiring on a plain closure instead of aliasing `this`.
    (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition =
      function () {
        return fake;
      };
    writeCloudConsent();
  });

  afterEach(() => {
    delete (window as unknown as { SpeechRecognition?: unknown })
      .SpeechRecognition;
    forgetCloudConsent();
  });

  /** Presses the button and hands the form a whole transcript. */
  async function say(
    user: ReturnType<typeof userEvent.setup>,
    spoken: string,
  ): Promise<void> {
    await user.click(screen.getByRole("button", { name: "Say it" }));
    act(() => {
      engine?.onresult?.({ results: [[{ transcript: spoken }]] });
    });
  }

  it("fills the money, and only offers the people", async () => {
    const user = userEvent.setup();
    renderForm();

    await say(user, "Hervé paid the 120 taxi, split with me and Cyril");

    // The words that named people are not what the money was for.
    expect(screen.getByLabelText("Description")).toHaveValue("taxi");
    expect(
      screen.getByRole("button", { name: "Hervé paid" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Split between Seb and Cyril" }),
    ).toBeInTheDocument();
    // And the row itself has not moved: a chip is an offer, not a write.
    const row = screen.getByRole("button", { name: /^Paid by/ });
    expect(row).toHaveTextContent("You");
    expect(row).toHaveTextContent("Everyone");
  });

  it("changes the payer when the chip is pressed, and says nothing", async () => {
    const user = userEvent.setup();
    renderForm();
    await say(user, "Hervé paid the 120 taxi");

    await user.click(screen.getByRole("button", { name: "Hervé paid" }));

    expect(screen.getByRole("button", { name: /^Paid by/ })).toHaveTextContent(
      "Hervé",
    );
    // The row moved and stayed moved, which is the confirmation, and the chip
    // it came from is gone. A toast laid over the row it was describing would
    // be a slower second copy of both.
    expect(success).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Hervé paid" })).toBeNull();
  });

  it("changes who shares it when the chip is pressed", async () => {
    const user = userEvent.setup();
    renderForm();
    await say(user, "120 francs taxi split with Cyril");

    await user.click(
      screen.getByRole("button", { name: "Split between Seb and Cyril" }),
    );

    expect(
      screen.getByText(/Split equally between 2 · CHF 60\.00 each/),
    ).toBeInTheDocument();
    expect(success).not.toHaveBeenCalled();
  });

  it("offers 'just you' when the sentence said so", async () => {
    const user = userEvent.setup();
    renderForm();

    await say(user, "20 francs lunch just me");

    await user.click(screen.getByRole("button", { name: "Just you" }));

    expect(screen.getByText("All of it to one person")).toBeInTheDocument();
  });

  it("takes the whole offer away when it is refused", async () => {
    const user = userEvent.setup();
    renderForm();
    await say(user, "Hervé paid the 120 taxi, split with me and Cyril");

    await user.click(
      screen.getByRole("button", {
        name: "Ignore what was heard about people",
      }),
    );

    expect(screen.queryByText("Also heard")).toBeNull();
    const row = screen.getByRole("button", { name: /^Paid by/ });
    expect(row).toHaveTextContent("You");
    expect(row).toHaveTextContent("Everyone");
  });

  /*
   * The group is the whole of the lookup. A recogniser that heard a name
   * nobody in it answers to proposes nobody — and leaves the words it
   * misheard on screen, where the reader can see what it thought it heard.
   */
  it("offers nobody for a name this group does not have", async () => {
    const user = userEvent.setup();
    renderForm();

    await say(user, "Klaus paid 24 francs Coop");

    expect(screen.queryByText("Also heard")).toBeNull();
    expect(screen.getByLabelText("Description")).toHaveValue("Klaus paid Coop");
  });
});

/**
 * What the rest of the group is told of this form, and what it says of theirs.
 * How it travels is `share-entry.test.ts` and `live-group.test.tsx`.
 */
describe("a form other people can see", () => {
  const show = (
    overrides: Partial<Parameters<typeof AddEntryDrawer>[0]> = {},
  ) => {
    live.tell.mockClear();
    live.end.mockClear();
    createExpense.mockReset();
    createExpense.mockResolvedValue({ ok: true, data: { expenseId: "e1" } });
    createSettlement.mockReset();
    createSettlement.mockResolvedValue({
      ok: true,
      data: { settlementId: "s1" },
    });
    updateExpense.mockReset();
    updateExpense.mockResolvedValue({ ok: true, data: undefined });
    setOnline(true);
    return renderWithIntl(
      <LiveGroupProvider groupId="g1" enabled sharing>
        <AddEntryDrawer
          dismissTo="back"
          groupId="g1"
          members={MEMBERS}
          selfId="seb"
          currencyMode="converted"
          baseCurrency="CHF"
          defaultCurrency="CHF"
          timezone="Europe/Zurich"
          outstanding={OUTSTANDING}
          {...overrides}
        />
      </LiveGroupProvider>,
    );
  };
  beforeEach(() =>
    window.history.replaceState(null, "", "/groups/g1/expenses/new"),
  );
  const said = () => live.tell.mock.lastCall?.[0];
  const cyril = { id: "cyril", name: "Cyril" };
  const hear = (...entries: Partial<LiveEntry>[]) =>
    act(() =>
      live.listen.mock.lastCall![0].onEntries!(
        entries.map((entry) => ({
          id: "l1",
          state: "adding",
          who: cyril,
          entity: null,
          entityId: null,
          details: null,
          ttl: 60,
          ...entry,
        })),
      ),
    );
  const EDITED = {
    kind: "expense" as const,
    id: "e9",
    type: "expense" as const,
    amountText: "90.00",
    currency: "CHF",
    exchangeRate: "",
    date: "2026-08-12",
    description: "Boat tour",
    category: "",
    subcategory: "",
    notes: "",
    payerId: "seb",
    settleTo: null,
    includedIds: ["seb", "herve"],
    splitMethod: "equal" as const,
    splitValues: {},
    paymentMethod: "",
    version: "2026-08-12T10:00:00.000000Z",
  };

  it("says only that it is open, then what is in it", async () => {
    const user = userEvent.setup();
    show();
    expect(said()).toEqual({ state: "adding", details: null });

    await enterAmount(user, "64");
    expect(said()).toEqual({
      state: "adding",
      details: {
        type: "expense",
        description: "",
        amount: "6400",
        currency: "CHF",
        category: "",
        payerIds: ["seb"],
        toId: null,
        splitMethod: "equal",
        includedIds: ["seb", "herve", "cyril"],
      },
    });
  });

  it("says which entry it became", async () => {
    const user = userEvent.setup();
    show();
    await enterAmount(user, "64");
    await user.type(
      screen.getByRole("textbox", { name: "Description" }),
      "Dinner",
    );
    await user.click(screen.getByRole("button", { name: "Add expense" }));
    await waitFor(() =>
      expect(live.end).toHaveBeenCalledWith({
        entity: "expense",
        entityId: "e1",
      }),
    );
  });

  it("says nothing was saved when nothing was", async () => {
    const user = userEvent.setup();
    const { unmount } = show();
    createExpense.mockResolvedValue({ ok: false, error: "No." });
    await enterAmount(user, "64");
    await user.type(
      screen.getByRole("textbox", { name: "Description" }),
      "Dinner",
    );
    await user.click(screen.getByRole("button", { name: "Add expense" }));
    expect(await screen.findByText("No.")).toBeInTheDocument();
    expect(live.end).not.toHaveBeenCalled();
    unmount();
    expect(live.end).toHaveBeenCalledWith();
  });

  it("does not take a look at the debts for a repayment", async () => {
    const user = userEvent.setup();
    window.history.replaceState(
      null,
      "",
      "/groups/g1/expenses/new#type=settle&settleFrom=herve&settleTo=seb&settleIn=CHF",
    );
    show();
    expect(live.tell).not.toHaveBeenCalled();
    const amount = screen.getByRole("textbox", { name: "Paying back" });
    await user.clear(amount);
    await user.type(amount, "100");
    expect(said()).toMatchObject({
      state: "adding",
      details: {
        type: "settle",
        amount: "10000",
        payerIds: ["herve"],
        toId: "seb",
      },
    });
  });

  it("says which entry it is editing and nothing it changes", async () => {
    const user = userEvent.setup();
    show({ editing: EDITED });
    await enterAmount(user, "1");
    for (const [speech] of live.tell.mock.calls) {
      expect(speech).toEqual({
        state: "editing",
        entity: "expense",
        entityId: "e9",
      });
    }
    hear({ state: "editing", entity: "expense", entityId: "e9" });
    expect(screen.getByText("Cyril is editing this too")).toBeInTheDocument();
  });

  it("points out somebody adding the same, and still saves", async () => {
    const user = userEvent.setup();
    show();
    hear({
      details: {
        type: "expense",
        description: "Dinner at Ramiro",
        amount: "6400",
        currency: "CHF",
        category: "",
        payers: [cyril],
        to: null,
        splitMethod: "equal",
        included: [cyril],
        everyone: false,
      },
    });
    expect(screen.queryByText(/Cyril is adding/)).toBeNull();
    await enterAmount(user, "64");
    await user.type(
      screen.getByRole("textbox", { name: "Description" }),
      "dinner",
    );
    expect(
      await screen.findByText("Cyril is adding this too"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add expense" })).toBeEnabled();
  });
});
