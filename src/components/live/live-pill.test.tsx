import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { listenToGroup } from "@/lib/live/listen";
import type { LiveEntry } from "@/modules/live/entry-shape";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { EntryEditors } from "./editing";
import { LiveGroupProvider } from "./live-group";
import { LivePill } from "./live-pill";

const { listen } = vi.hoisted(() => ({
  listen: vi.fn<typeof listenToGroup>(),
}));
vi.mock("@/lib/live/listen", () => ({ listenToGroup: listen }));

const GRACE = { id: "p1", name: "Grace" };
const BLAISE = { id: "p2", name: "Blaise" };
const dinner: NonNullable<LiveEntry["details"]> = {
  type: "expense",
  description: "Dinner at Ramiro",
  amount: "6400",
  currency: "EUR",
  category: "",
  payers: [GRACE],
  to: null,
  splitMethod: "equal",
  included: [GRACE, BLAISE],
  everyone: true,
};
const entry = (over: Partial<LiveEntry> = {}): LiveEntry => ({
  id: "e1",
  state: "adding",
  who: GRACE,
  entity: null,
  entityId: null,
  details: null,
  ttl: 60,
  ...over,
});
const tell = (...entries: LiveEntry[]) =>
  act(() => listen.mock.lastCall![0].onEntries!(entries));

const page = (children: React.ReactNode) => (
  <LiveGroupProvider groupId="g1" enabled sharing>
    {children}
  </LiveGroupProvider>
);
const pill = () => screen.queryByRole("button", { name: /Grace|Blaise/ });

beforeEach(() => {
  vi.clearAllMocks();
  listen.mockReturnValue(() => {});
});

describe("somebody adding an entry", () => {
  it("is named at once and says what once they have typed it", () => {
    renderWithIntl(page(<LivePill hidden={false} />), { area: "group" });
    expect(pill()).toBeNull();
    tell(entry());
    expect(pill()).toHaveTextContent("Grace is adding an expense");
    tell(entry({ details: dinner }));
    expect(pill()).toHaveTextContent("Dinner at Ramiro · €64.00");
  });

  it("is named by what they are adding, and only once by name", () => {
    renderWithIntl(page(<LivePill hidden={false} />));
    tell(
      entry({ details: { ...dinner, type: "settle", description: "" } }),
      entry({ id: "e2" }),
    );
    expect(pill()).toHaveTextContent("Grace is adding a repayment");
  });

  it("is said to a screen reader once, not for every word", () => {
    const { container } = renderWithIntl(page(<LivePill hidden={false} />));
    const said = container.querySelector("[aria-live]")!;
    tell(entry());
    expect(said).toHaveTextContent(/^Grace is adding an expense$/);
    tell(entry({ details: dinner }));
    expect(said).toHaveTextContent(/^Grace is adding an expense$/);
  });

  it("shares the pill with whoever else is", () => {
    renderWithIntl(page(<LivePill hidden={false} />));
    tell(
      entry({ details: dinner }),
      entry({
        id: "e2",
        who: BLAISE,
        details: { ...dinner, description: "Taxi" },
      }),
    );
    expect(pill()).toHaveTextContent("Grace and Blaise are adding");
    expect(pill()).toHaveTextContent("Dinner at Ramiro · Taxi");
  });

  it("goes when they stop, and says so when they save", async () => {
    renderWithIntl(page(<LivePill hidden={false} />));
    tell(entry({ details: dinner }));
    tell(entry({ details: dinner, state: "saved", entityId: "x1" }));
    expect(pill()).toHaveTextContent("Grace added it");
    tell(entry({ id: "e2", who: BLAISE }));
    expect(pill()).toHaveTextContent("Blaise is adding");
    tell();
    await vi.waitFor(() => expect(pill()).toBeNull(), { timeout: 4_000 });
  });

  it("is not mentioned for an entry that is only being edited", () => {
    renderWithIntl(page(<LivePill hidden={false} />));
    tell(entry({ state: "editing", entity: "expense", entityId: "x1" }));
    expect(pill()).toBeNull();
  });

  it("opens on what they typed, which goes on changing", async () => {
    const user = userEvent.setup();
    renderWithIntl(page(<LivePill hidden={false} />), { area: "group" });
    tell(entry({ details: { ...dinner, amount: null } }));
    await user.click(pill()!);
    const sheet = within(screen.getByRole("dialog"));
    expect(sheet.getByRole("heading")).toHaveTextContent(
      "Grace is adding this",
    );
    expect(sheet.getByText("Not yet")).toBeInTheDocument();
    expect(sheet.getByText("Everyone")).toBeInTheDocument();
    tell(entry({ details: dinner }));
    expect(sheet.getByText("€64.00")).toBeInTheDocument();
    expect(sheet.getByText(/Not saved yet/)).toBeInTheDocument();

    tell(
      entry({
        details: dinner,
        state: "saved",
        entity: "expense",
        entityId: "x1",
      }),
    );
    expect(sheet.getByRole("link", { name: "View it" })).toHaveAttribute(
      "href",
      "/groups/g1/expenses/x1",
    );
    // Said for a minute, true for good.
    tell();
    expect(sheet.getByRole("link", { name: "View it" })).toBeInTheDocument();
  });

  it("leaves the sheet up to say that they gave up", async () => {
    const user = userEvent.setup();
    renderWithIntl(page(<LivePill hidden={false} />));
    tell(entry({ details: dinner }));
    await user.click(pill()!);
    tell();
    expect(
      within(screen.getByRole("dialog")).getByText(
        "Grace is no longer adding this.",
      ),
    ).toBeInTheDocument();
  });
});

describe("somebody editing an entry", () => {
  it("is named on that entry and no other, until they stop", () => {
    renderWithIntl(page(<EntryEditors entity="expense" id="x1" />));
    tell(entry({ state: "editing", entity: "expense", entityId: "x2" }));
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    tell(
      entry({ state: "editing", entity: "expense", entityId: "x1" }),
      entry({ id: "e2", state: "editing", entity: "expense", entityId: "x1" }),
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Grace is editing this",
    );
    tell();
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });
});
