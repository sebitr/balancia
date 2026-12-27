import { useInsertionEffect, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { DeviceActorProvider } from "@/components/offline/device-actor";
import { listQuery } from "@/components/expenses/list-query";
import { AddEntryDrawer } from "./add-entry-drawer";
import { useFragmentParams } from "./use-fragment-params";

/**
 * A drawer that renders before the address bar has caught up.
 *
 * Next writes a soft navigation's URL from an insertion effect at the root of
 * the router, so it lands as the new screen commits and not before. When the
 * loading skeleton commits first the drawer renders afterwards, against the
 * right URL. When the drawer's data is already there, the drawer *is* that
 * first commit, and its first render still sees the screen the reader is
 * leaving — which opened a repayment link on a blank expense about one time
 * in three. `Navigation` below is that second case.
 */

const { loadDraft } = vi.hoisted(() => ({ loadDraft: vi.fn() }));

vi.mock("@/lib/offline/drafts", async (original) => ({
  ...(await original<typeof import("@/lib/offline/drafts")>()),
  loadDraft,
}));
vi.mock("@/modules/expenses/actions", () => ({
  createExpenseAction: vi.fn(),
  createSettlementAction: vi.fn(),
  updateExpenseAction: vi.fn(),
  updateSettlementAction: vi.fn(),
  convertExpenseToSettlementAction: vi.fn(),
  convertSettlementToExpenseAction: vi.fn(),
  deleteExpenseAction: vi.fn(),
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
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    refresh: vi.fn(),
  }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
// The classifier reaches for a web worker and WebAssembly, neither of which
// jsdom has.
vi.mock("@/components/expenses/use-category-suggestion", () => ({
  useCategorySuggestion: () => null,
}));

/** Commits its children and their URL together, as Next's router does. */
function Navigation({ to, children }: { to: string; children: ReactNode }) {
  useInsertionEffect(() => {
    window.history.pushState(null, "", to);
  }, [to]);
  return children;
}

const LEAVING = "/groups/g1/settle";

beforeEach(() => {
  window.history.replaceState(null, "", LEAVING);
  loadDraft.mockReset();
  loadDraft.mockResolvedValue(null);
});

describe("useFragmentParams", () => {
  /** Every answer the hook gave, in order; null is "not known yet". */
  function answers(from: string, to: string): (string | null)[] {
    window.history.replaceState(null, "", from);
    const seen: (string | null)[] = [];
    function Reader() {
      const params = useFragmentParams();
      seen.push(params === null ? null : listQuery(params));
      return null;
    }
    renderWithIntl(
      <Navigation to={to}>
        <Reader />
      </Navigation>,
    );
    return seen;
  }

  it("never answers for the screen being left", () => {
    // The list's filters travel this way too, and nothing on the drawer shows
    // them, so a set lost here is only noticed a screen later.
    const seen = answers(LEAVING, "/groups/g1/expenses/e1/edit#q=taxi");

    expect(seen.at(-1)).toContain("q=taxi");
    expect(seen.filter((answer) => answer !== null)).toEqual(
      seen.filter((answer) => answer?.includes("q=taxi")),
    );
  });

  it("does not hand on a fragment the screen being left had", () => {
    const seen = answers(
      "/groups/g1/expenses/e1/edit#q=taxi",
      "/groups/g1/expenses/new",
    );

    expect(seen.at(-1)).toBe("");
    expect(seen.some((answer) => answer?.includes("taxi"))).toBe(false);
  });
});

describe("a drawer that commits together with its URL", () => {
  function openFrom(
    to: string,
    overrides: Partial<Parameters<typeof AddEntryDrawer>[0]> = {},
  ) {
    return renderWithIntl(
      <DeviceActorProvider userId="u1" groupId="g1" participantId="seb">
        <Navigation to={to}>
          <AddEntryDrawer
            dismissTo="back"
            groupId="g1"
            members={[
              { id: "seb", displayName: "Seb" },
              { id: "herve", displayName: "Hervé" },
            ]}
            selfId="seb"
            currencyMode="converted"
            baseCurrency="CHF"
            defaultCurrency="CHF"
            timezone="Europe/Zurich"
            outstanding={[
              {
                fromParticipantId: "herve",
                fromName: "Hervé",
                toParticipantId: "seb",
                toName: "Seb",
                amountMinor: "12840",
                currency: "CHF",
                amountFormatted: "CHF 128.40",
              },
            ]}
            {...overrides}
          />
        </Navigation>
      </DeviceActorProvider>,
    );
  }

  it("opens on the debt the link named", () => {
    openFrom(
      "/groups/g1/expenses/new#settleFrom=herve&settleTo=seb&settleIn=CHF",
    );

    expect(screen.getByRole("tab", { name: "Repayment" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByLabelText("Paying back")).toHaveValue("128.40");
  });

  it("opens on the Repayment tab", () => {
    openFrom("/groups/g1/expenses/new#type=settle");

    expect(screen.getByRole("tab", { name: "Repayment" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("opens with Repeats on", () => {
    openFrom("/groups/g1/expenses/new#repeat=1");

    expect(screen.getByRole("switch", { name: "Repeats" })).toBeChecked();
  });

  it("raises the sheet the link asked for", () => {
    openFrom("/groups/g1/expenses/e1/edit#sheet=split", {
      editing: {
        kind: "expense",
        id: "e1",
        type: "expense",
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
        splitMethod: "equal",
        splitValues: {},
        paymentMethod: "",
      },
    });

    expect(
      screen.getByRole("dialog", { name: "Payment and split" }),
    ).toBeInTheDocument();
  });

  it("puts the draft back", async () => {
    loadDraft.mockResolvedValue({
      fields: {
        type: "expense",
        amountText: "12.50",
        currency: "CHF",
        description: "Half a taxi",
        date: "2026-08-12",
        payerId: "seb",
        includedIds: ["seb", "herve"],
      },
    });
    openFrom("/groups/g1/expenses/new#draft=1");

    expect(
      await screen.findByRole("textbox", { name: "Description" }),
    ).toHaveValue("Half a taxi");
  });

  it("puts the caret in the amount of a blank expense", async () => {
    openFrom("/groups/g1/expenses/new");

    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Amount" })).toHaveFocus(),
    );
  });
});
