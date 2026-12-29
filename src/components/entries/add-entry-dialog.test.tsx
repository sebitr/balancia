import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { AddEntryDrawer } from "./add-entry-drawer";

/**
 * The entry drawer on a desk, where it is a dialog.
 *
 * From `lg` the same form lays its parts out side by side: the type tabs in
 * the title row, the split on the form rather than behind a row, the category
 * and the currency in popovers on the rows that open them, and ⌘↵ to save.
 * Everything else it does is `add-entry-form.test.tsx`'s, which runs at a
 * phone's width — the width jsdom reports unless told otherwise — and must
 * not notice any of this.
 *
 * Server actions are mocked; whether an entry is stored correctly is the
 * service layer's problem.
 */

const { createExpense, updateExpense, deleteExpense, back, push, replace } =
  vi.hoisted(() => ({
    createExpense: vi.fn(),
    updateExpense: vi.fn(),
    deleteExpense: vi.fn(),
    back: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
  }));

vi.mock("@/modules/expenses/actions", () => ({
  createExpenseAction: createExpense,
  createSettlementAction: vi.fn(),
  updateExpenseAction: updateExpense,
  updateSettlementAction: vi.fn(),
  convertExpenseToSettlementAction: vi.fn(),
  convertSettlementToExpenseAction: vi.fn(),
  deleteExpenseAction: deleteExpense,
  deleteSettlementAction: vi.fn(),
  restoreExpenseAction: vi.fn(),
  restoreSettlementAction: vi.fn(),
}));
vi.mock("@/modules/recurring/actions", () => ({
  createRecurringAction: vi.fn(),
  updateRecurringAction: vi.fn(),
}));
vi.mock("@/lib/offline/outbox", () => ({ enqueueEntry: vi.fn() }));
vi.mock("@/components/expenses/upload-receipt", () => ({
  uploadReceipt: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push,
    replace,
    back,
    refresh: vi.fn(),
  }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
// The classifier reaches for a web worker and WebAssembly, neither of which
// jsdom has.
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

let matchMedia: typeof window.matchMedia;

/** A window from `lg` up: the one width query the dialog asks answers yes. */
function atDesk(wide: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: wide && query === "(min-width: 64rem)",
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  matchMedia = window.matchMedia;
  atDesk(true);
  createExpense.mockReset();
  createExpense.mockResolvedValue({ ok: true, data: { expenseId: "e1" } });
  updateExpense.mockReset();
  updateExpense.mockResolvedValue({ ok: true, data: { expenseId: "e1" } });
  deleteExpense.mockReset();
  deleteExpense.mockResolvedValue({ ok: true, data: undefined });
  back.mockReset();
  push.mockReset();
  replace.mockReset();
});

afterEach(() => {
  window.matchMedia = matchMedia;
});

function renderDialog(
  overrides: Partial<Parameters<typeof AddEntryDrawer>[0]> = {},
  url = "/groups/g1/expenses/new",
) {
  window.history.replaceState(null, "", url);
  return renderWithIntl(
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
    />,
  );
}

/** An expense that already exists, opened for editing. */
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
  notes: "",
  payerId: "herve",
  settleTo: null,
  includedIds: ["seb", "herve"],
  splitMethod: "equal" as const,
  splitValues: {},
  paymentMethod: "",
};

async function fillIn(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByRole("textbox", { name: "Amount" }), "42");
  await user.type(
    screen.getByRole("textbox", { name: "Description" }),
    "Groceries",
  );
}

/**
 * Opened from a person's page, which is outside the group, the drawer is the
 * standalone route: nothing is behind it, and its usual way out is the group.
 */
describe("leaving the drawer for the person it was opened from", () => {
  const PERSON = "0d9f7e1a-5c1f-4a77-9a55-4f0a3a5b1c2d";

  it("goes back to the person, and leaves no form behind in the history", async () => {
    const user = userEvent.setup();
    renderDialog(
      { dismissTo: "group" },
      `/groups/g1/expenses/new#person=${PERSON}`,
    );
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith(`/people/${PERSON}`),
    );
    expect(push).not.toHaveBeenCalled();
  });

  it("goes to the group for anything that is not a person's id", async () => {
    const user = userEvent.setup();
    renderDialog(
      { dismissTo: "group" },
      "/groups/g1/expenses/new#person=..%2F..%2Fevil.example",
    );
    await user.keyboard("{Escape}");
    await waitFor(() => expect(push).toHaveBeenCalledWith("/groups/g1"));
    expect(replace).not.toHaveBeenCalled();
  });
});

describe("the entry dialog on a desk", () => {
  it("puts the kinds of entry in the title's row", () => {
    renderDialog();

    const title = screen.getByRole("heading", { name: "Add expense" });
    const row = title.parentElement as HTMLElement;
    expect(within(row).getByRole("tablist")).toBeInTheDocument();
    expect(within(row).getByRole("tab", { name: "Expense" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("lays the split out on the form, with no row to open first", async () => {
    const user = userEvent.setup();
    renderDialog();

    // The phone's summary row is not there; its sheet's contents are.
    expect(
      screen.queryByRole("button", { name: /^Paid by/ }),
    ).not.toBeInTheDocument();
    const payers = screen.getByRole("radiogroup", { name: "Paid by" });
    expect(
      within(payers).getByRole("radio", { name: "Paid by you" }),
    ).toBeChecked();

    // And it is the split: leaving somebody out is one press on the form.
    await user.click(
      screen.getByRole("button", { name: "Include Cyril in the split" }),
    );
    expect(
      screen.getByRole("button", { name: "Include Cyril in the split" }),
    ).toHaveAttribute("aria-pressed", "false");
    // No sheet was raised to do it, so nothing was left to close.
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
  });

  it("names every split method in full, beside its hint", () => {
    renderDialog();

    expect(
      screen.getByRole("button", { name: "Equally", pressed: true }),
    ).toHaveTextContent("Equally");
    expect(
      screen.getByText("Split evenly between everyone selected."),
    ).toBeInTheDocument();
  });

  it("opens the categories in a popover on the row", async () => {
    const user = userEvent.setup();
    renderDialog();

    const row = screen.getByRole("button", { name: /Category/ });
    await user.click(row);

    expect(row).toHaveAttribute("aria-expanded", "true");
    const popover = document.querySelector('[data-slot="popover-content"]');
    expect(popover).not.toBeNull();
    // Its title is a heading of its own, not a second name for the dialog.
    expect(
      within(popover as HTMLElement).getByRole("heading", {
        name: "Category",
      }),
    ).not.toHaveAttribute("id");
  });

  it("opens the currencies in a popover on the chip, searching", async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.click(screen.getByRole("button", { name: "CHF" }));

    const search = screen.getByRole("textbox", { name: "Search a currency" });
    expect(search).toHaveFocus();
    await user.type(search, "yen");
    await user.click(screen.getByRole("button", { name: /^JPY/ }));

    expect(screen.getByRole("button", { name: "JPY" })).toBeInTheDocument();
    expect(document.querySelector('[data-slot="popover-content"]')).toBeNull();
  });

  describe("saving from the keyboard", () => {
    it("saves on ⌘↵ from any field", async () => {
      const user = userEvent.setup();
      renderDialog();
      await fillIn(user);

      await user.keyboard("{Meta>}{Enter}{/Meta}");

      await waitFor(() => expect(createExpense).toHaveBeenCalledTimes(1));
      expect(createExpense).toHaveBeenCalledWith(
        "g1",
        expect.objectContaining({ description: "Groceries", amount: "4200" }),
        expect.any(String),
      );
    });

    it("takes Ctrl ↵ off a Mac", async () => {
      const user = userEvent.setup();
      renderDialog();
      await fillIn(user);

      await user.keyboard("{Control>}{Enter}{/Control}");

      await waitFor(() => expect(createExpense).toHaveBeenCalledTimes(1));
    });

    it("does nothing the button would not do", async () => {
      const user = userEvent.setup();
      renderDialog();

      await user.type(screen.getByRole("textbox", { name: "Amount" }), "42");
      await user.keyboard("{Meta>}{Enter}{/Meta}");

      expect(screen.getByRole("button", { name: "Add expense" })).toBeEnabled();
      // Enabled, but empty of a description: the press is the button's, and
      // the button would refuse and say why.
      await waitFor(() =>
        expect(
          screen.getByRole("textbox", { name: "Description" }),
        ).toHaveFocus(),
      );
      expect(createExpense).not.toHaveBeenCalled();
    });

    // React carries a key up through a portal to whoever rendered it, and
    // the delete question is rendered by the form: its ⌘↵ used to save.
    it("leaves ⌘↵ in “Delete this entry?” to the question", async () => {
      const user = userEvent.setup();
      renderDialog({ editing: EXPENSE }, "/groups/g1/expenses/e1/edit");
      const description = screen.getByRole("textbox", { name: "Description" });
      await user.clear(description);
      await user.type(description, "Coop");

      await user.click(
        screen.getByRole("button", { name: "Delete this entry" }),
      );
      const question = await screen.findByRole("alertdialog", {
        name: "Delete this entry?",
      });
      // On the question itself rather than on a button in it, which Enter
      // would press whatever else is held.
      fireEvent.keyDown(within(question).getByText("Delete this entry?"), {
        key: "Enter",
        metaKey: true,
      });

      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(updateExpense).not.toHaveBeenCalled();
      expect(question).toBeInTheDocument();
    });

    it("says the key on the button, and beside it", () => {
      renderDialog();

      expect(
        screen.getByRole("button", { name: "Add expense" }),
      ).toHaveAttribute("aria-keyshortcuts", "Meta+Enter Control+Enter");
      expect(screen.getByText("to save", { exact: false })).toBeInTheDocument();
    });
  });

  it("offers Cancel beside the button, which closes it", async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.click(screen.getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(back).toHaveBeenCalledTimes(1));
  });

  it("closes on Esc, leaving the screen behind where it was", async () => {
    const user = userEvent.setup();
    renderDialog();
    await fillIn(user);

    await user.keyboard("{Escape}");

    await waitFor(() => expect(back).toHaveBeenCalledTimes(1));
    expect(createExpense).not.toHaveBeenCalled();
  });

  it("lets Esc close the new person's name field and not the dialog", async () => {
    const user = userEvent.setup();
    renderDialog({ canAddGuests: true });

    await user.click(screen.getByRole("button", { name: "Add someone" }));
    const name = screen.getByRole("textbox", { name: "Add someone" });
    await user.type(name, "Léa");
    await user.keyboard("{Escape}");

    expect(
      screen.queryByRole("textbox", { name: "Add someone" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Add expense" }),
    ).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(back).not.toHaveBeenCalled();
  });
});

/**
 * A press on the dimmed screen beside the dialog, as Base UI hears one: a
 * pointer going down outside the layer, and the click that ends it.
 */
async function clickBeside() {
  const overlay = document.querySelector('[data-slot="sheet-overlay"]');
  // The layer starts listening a tick after it opens.
  await new Promise((resolve) => setTimeout(resolve, 0));
  const target = overlay ?? document.body;
  // A primary button's press is decided on the click that ends it.
  fireEvent.pointerDown(target);
  fireEvent.pointerUp(target);
  fireEvent.click(target);
  // The close is decided at once, and the sheet then takes its exit. Long
  // enough to catch a close that should not happen; one that should is waited
  // for, since a busy machine can take longer than this over the exit.
  await new Promise((resolve) => setTimeout(resolve, 450));
}

describe("a click beside the dialog", () => {
  it("closes a new expense, which its draft keeps", async () => {
    const user = userEvent.setup();
    renderDialog();
    await fillIn(user);

    await clickBeside();

    await waitFor(() => expect(back).toHaveBeenCalledTimes(1));
  });

  it("closes an entry opened and left as it was", async () => {
    renderDialog({ editing: EXPENSE }, "/groups/g1/expenses/e1/edit");

    await clickBeside();

    await waitFor(() => expect(back).toHaveBeenCalledTimes(1));
  });

  it("does not drop a change to an entry, which nothing keeps", async () => {
    const user = userEvent.setup();
    renderDialog({ editing: EXPENSE }, "/groups/g1/expenses/e1/edit");
    await user.type(
      screen.getByRole("textbox", { name: "Description" }),
      " and Coop",
    );

    await clickBeside();

    expect(back).not.toHaveBeenCalled();
    expect(
      screen.getByRole("heading", { name: "Edit expense" }),
    ).toBeInTheDocument();

    // Esc is still a way out, and a deliberate one.
    await user.keyboard("{Escape}");
    await waitFor(() => expect(back).toHaveBeenCalledTimes(1));
  });

  it("does not drop a half-typed repayment", async () => {
    const user = userEvent.setup();
    renderDialog({}, "/groups/g1/expenses/new#type=settle");
    await user.click(
      screen.getByRole("button", { name: /Hervé pays you back/ }),
    );

    await clickBeside();

    expect(back).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(back).toHaveBeenCalledTimes(1));
  });

  it("closes the phone's sheet as it always did", async () => {
    atDesk(false);
    const user = userEvent.setup();
    renderDialog({ editing: EXPENSE }, "/groups/g1/expenses/e1/edit");
    await user.type(
      screen.getByRole("textbox", { name: "Description" }),
      " and Coop",
    );

    await clickBeside();

    await waitFor(() => expect(back).toHaveBeenCalledTimes(1));
  });
});

describe("the dialog's two columns", () => {
  /* The grid places each block; the markup keeps the order it is filled in,
     which is the order Tab and a screen reader take. */
  it("keeps the amount, the description, the date and the split in order", () => {
    renderDialog();

    const inOrder = [
      screen.getByRole("textbox", { name: "Amount" }),
      screen.getByRole("textbox", { name: "Description" }),
      screen.getByLabelText("Date"),
      screen.getByRole("radiogroup", { name: "Paid by" }),
      screen.getByRole("button", { name: /attach/i }),
    ];
    inOrder.slice(1).forEach((later, index) => {
      expect(inOrder[index]!.compareDocumentPosition(later)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
    });
  });

  it("keeps the attachments mounted when the window crosses lg", () => {
    const listeners = new Set<() => void>();
    let wide = true;
    window.matchMedia = ((query: string) => ({
      get matches() {
        return wide && query === "(min-width: 64rem)";
      },
      media: query,
      addEventListener: (_: string, listener: () => void) =>
        listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) =>
        listeners.delete(listener),
    })) as unknown as typeof window.matchMedia;
    renderDialog();
    const attach = screen.getByRole("button", { name: /attach/i });

    act(() => {
      wide = false;
      listeners.forEach((listener) => listener());
    });

    // The phone's layout, around the same node.
    expect(screen.getByRole("button", { name: /^Paid by/ })).toBeVisible();
    expect(screen.getByRole("button", { name: /attach/i })).toBe(attach);
  });
});

describe("a repayment on a desk", () => {
  it("says the currency the two end up square in, and what recording is", () => {
    renderDialog(
      {},
      "/groups/g1/expenses/new#settleFrom=herve&settleTo=seb&settleIn=CHF&settleVia=cash",
    );

    expect(
      screen.getByText("Hervé and Seb will be settled in CHF."),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Balancia only records the repayment. It never moves the money itself.",
      ),
    ).toBeInTheDocument();
  });

  it("opens on the tab with nobody picked, from Settle up's link", () => {
    renderDialog({}, "/groups/g1/expenses/new#type=settle");

    expect(screen.getByRole("tab", { name: "Repayment" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      screen.getByRole("button", { name: /Hervé pays you back/ }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("Pick who is paying whom.")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Record repayment" }),
    ).toBeDisabled();
  });
});

describe("below lg", () => {
  it("is the drawer as it was: the split behind its row, no Cancel", () => {
    atDesk(false);
    renderDialog();

    expect(screen.getByRole("button", { name: /^Paid by/ })).toBeVisible();
    expect(screen.queryByRole("radiogroup", { name: "Paid by" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Add expense" }),
    ).not.toHaveAttribute("aria-keyshortcuts");
  });
});
