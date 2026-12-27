import { useEffect } from "react";
import { act, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { listenToGroup } from "@/lib/live/listen";
import type { EntryShare, shareEntry } from "@/lib/live/share-entry";
import type { LiveEntry } from "@/modules/live/entry-shape";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { EditingNote, MatchNote, useLiveMatch, type Mine } from "./form-notes";
import { LiveGroupProvider } from "./live-group";
import { useShareEntry } from "./use-share-entry";

const { listen, share } = vi.hoisted(() => ({
  listen: vi.fn<typeof listenToGroup>(),
  share: vi.fn<typeof shareEntry>(),
}));
vi.mock("@/lib/live/listen", () => ({ listenToGroup: listen }));
vi.mock("@/lib/live/share-entry", () => ({ shareEntry: share }));

const GRACE = { id: "p1", name: "Grace" };
const ADA = { id: "p0", name: "Ada" };
const entry = (over: Partial<LiveEntry> = {}): LiveEntry => ({
  id: "e1",
  state: "adding",
  who: GRACE,
  entity: null,
  entityId: null,
  details: {
    type: "expense",
    description: "Dinner at Ramiro",
    amount: "6400",
    currency: "EUR",
    category: "food",
    payers: [GRACE],
    to: null,
    splitMethod: "equal",
    included: [GRACE],
    everyone: false,
  },
  ttl: 60,
  ...over,
});
const mine: Mine = {
  type: "expense",
  amountMinor: 6400n,
  currency: "EUR",
  description: "dinner",
  category: "",
  fromId: null,
  toId: null,
};
const tell = (...entries: LiveEntry[]) =>
  act(() => listen.mock.lastCall![0].onEntries!(entries));
const Match = ({ mine }: { mine: Mine | null }) => (
  <MatchNote groupId="g1" match={useLiveMatch(mine)} />
);
const page = (children: React.ReactNode, sharing = true) => (
  <LiveGroupProvider groupId="g1" enabled sharing={sharing}>
    {children}
  </LiveGroupProvider>
);

beforeEach(() => {
  vi.clearAllMocks();
  listen.mockReturnValue(() => {});
});

describe("what a form says of somebody adding the same", () => {
  it("names them once it looks the same, and then says it is in", () => {
    const { rerender } = renderWithIntl(page(<Match mine={mine} />));
    tell(entry());
    expect(screen.getByRole("status")).toHaveTextContent(
      "Grace is adding this too",
    );
    expect(screen.getByText("Dinner at Ramiro · €64.00")).toBeInTheDocument();
    tell(entry({ state: "saved", entity: "expense", entityId: "x1" }));
    expect(screen.getByRole("status")).toHaveTextContent(
      "Grace just added this",
    );
    // A minute later nobody says so any more, and it is no less true.
    tell();
    expect(screen.getByRole("link")).toHaveAttribute(
      "href",
      "/groups/g1/expenses/x1",
    );
    rerender(page(<Match mine={{ ...mine, amountMinor: 900n }} />));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it.each([
    ["another amount", { amountMinor: 1200n }],
    ["another currency", { currency: "CHF" }],
    ["another kind", { type: "income" as const }],
    ["nothing typed", { amountMinor: null }],
    ["another thing at the price", { description: "Taxi" }],
  ])("says nothing about %s", (_, over) => {
    renderWithIntl(page(<Match mine={{ ...mine, ...over }} />));
    tell(entry());
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("knows a repayment by who pays whom", () => {
    const settle = {
      ...mine,
      type: "settle" as const,
      amountMinor: 100n,
      fromId: "p1",
      toId: "p0",
    };
    const { rerender } = renderWithIntl(page(<Match mine={settle} />));
    tell(
      entry({
        details: { ...entry().details!, type: "settle", to: ADA },
      }),
    );
    expect(screen.getByRole("status")).toHaveTextContent("Grace is adding");
    rerender(page(<Match mine={{ ...settle, fromId: "p0", toId: "p1" }} />));
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("what an edit form says of somebody editing the same", () => {
  const about = { entity: "expense", entityId: "x1" } as const;

  it("names them, and says when they have changed it", () => {
    renderWithIntl(page(<EditingNote {...about} />));
    tell(entry({ ...about, state: "editing", details: null }));
    expect(screen.getByRole("status")).toHaveTextContent(
      "Grace is editing this too",
    );
    tell(entry({ ...about, state: "saved", details: null }));
    tell();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Grace just changed this",
    );
  });

  it("goes when they close it without saving", () => {
    renderWithIntl(page(<EditingNote {...about} />));
    tell(entry({ ...about, state: "editing", details: null }));
    tell();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("ignores a save from before it opened", () => {
    renderWithIntl(page(<EditingNote {...about} />));
    tell(entry({ ...about, state: "saved", details: null }));
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("what a form tells the others", () => {
  const form: { end?: EntryShare["end"] } = {};
  const said = { tell: vi.fn(), end: vi.fn() };
  function Form({ text }: { text: string | null }) {
    const end = useShareEntry(
      text === null
        ? null
        : { state: "editing", entity: "expense", entityId: text },
      "",
    );
    useEffect(() => {
      form.end = end;
    }, [end]);
    return null;
  }
  beforeEach(() => void share.mockReturnValue(said));

  it("follows it, and ends with it", () => {
    const { rerender, unmount } = renderWithIntl(page(<Form text="a" />));
    rerender(page(<Form text="b" />));
    expect(share).toHaveBeenCalledTimes(1);
    expect(said.tell.mock.calls.map(([speech]) => speech.entityId)).toEqual([
      "a",
      "b",
    ]);
    form.end!({ entity: "expense", entityId: "x1" });
    expect(said.end).toHaveBeenLastCalledWith({
      entity: "expense",
      entityId: "x1",
    });
    unmount();
    expect(said.end).toHaveBeenLastCalledWith();
  });

  it("is nothing while there is nothing to say", () => {
    const { rerender } = renderWithIntl(page(<Form text={null} />));
    expect(share).not.toHaveBeenCalled();
    rerender(page(<Form text="a" />));
    expect(said.tell).toHaveBeenCalledTimes(1);
    rerender(page(<Form text={null} />));
    expect(said.end).toHaveBeenCalledTimes(1);
  });

  it("is nothing from somebody who does not share, or outside a group", () => {
    renderWithIntl(page(<Form text="a" />, false));
    renderWithIntl(<Form text="a" />);
    expect(share).not.toHaveBeenCalled();
  });
});
