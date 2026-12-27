import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import type { RemindRecipient } from "@/modules/reminders/types";
import { PeopleCard, type PersonView } from "./people-card";
import type { PeopleLedger } from "./people-ledger";

/**
 * The People screen at width: the same two lists, drawn as tables from `lg`
 * up, with the phone's open row behind a menu at the end of each.
 *
 * `matchMedia` is the switch, as it is for the transactions table: the shared
 * setup answers false to every query, which is a phone, and
 * `people-card.test.tsx` drives that renderer as it always has; here it
 * answers true to `lg`, so the table is the one mounted.
 */

const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => refresh(), replace: vi.fn() }),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const {
  createInvitationAction,
  removeParticipantAction,
  withdrawSeatLinkRequestAction,
} = vi.hoisted(() => ({
  withdrawSeatLinkRequestAction: vi.fn<
    (groupId: string, participantId: string) => Promise<{ ok: boolean }>
  >(async () => ({ ok: true })),
  createInvitationAction: vi.fn<
    (
      groupId: string,
      formData: FormData,
    ) => Promise<{
      ok: boolean;
      data: { url: string; expiresAt: string | null };
    }>
  >(async () => ({
    ok: true,
    data: { url: "https://balancia.test/join/SECRET-TOKEN", expiresAt: null },
  })),
  removeParticipantAction: vi.fn<
    (groupId: string, participantId: string) => Promise<{ ok: boolean }>
  >(async () => ({ ok: true })),
}));

vi.mock("@/modules/groups/actions", () => ({
  addParticipantAction: vi.fn(async () => ({
    ok: true,
    data: { participantId: "new" },
  })),
  createInvitationAction,
  leaveGroupAction: vi.fn(async () => ({ ok: true })),
  removeParticipantAction,
  restoreParticipantAction: vi.fn(async () => ({ ok: true })),
  revokeInvitationAction: vi.fn(async () => ({ ok: true })),
  updateParticipantAction: vi.fn(async () => ({ ok: true })),
  listKnownPeopleAction: vi.fn(async () => ({
    ok: true,
    data: { people: [] },
  })),
  askToLinkSeatAction: vi.fn(async () => ({ ok: true })),
  withdrawSeatLinkRequestAction,
}));

let matchMedia: typeof window.matchMedia;

/** A window from `lg` up: the one query the card listens to answers yes. */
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
  createInvitationAction.mockClear();
  removeParticipantAction.mockClear();
});

afterEach(() => {
  window.matchMedia = matchMedia;
});

/*
 * Lisbon, March, read by Seb, who owns it: Ravi owes him in euros and is owed
 * in francs, Tomás has never had an account, Jonas owes and was reminded this
 * morning, and Amélie is square.
 */
const SEB: PersonView = {
  id: "seb",
  name: "Seb",
  email: "seb@home.lan",
  isOwner: true,
  access: "account",
  link: null,
  balances: [
    { minorUnits: "24800", currency: "EUR" },
    { minorUnits: "-6220", currency: "CHF" },
  ],
};
const AMELIE: PersonView = {
  id: "amelie",
  name: "Amélie",
  email: "amelie@home.lan",
  isOwner: false,
  access: "account",
  link: null,
  balances: [],
};
const JONAS: PersonView = {
  ...AMELIE,
  id: "jonas",
  name: "Jonas",
  email: "jonas@home.lan",
  balances: [{ minorUnits: "-14860", currency: "EUR" }],
};
const RAVI: PersonView = {
  ...AMELIE,
  id: "ravi",
  name: "Ravi",
  email: "ravi@home.lan",
  balances: [
    { minorUnits: "-9940", currency: "EUR" },
    { minorUnits: "6220", currency: "CHF" },
  ],
};
const TOMAS: PersonView = {
  id: "tomas",
  name: "Tomás",
  email: "",
  isOwner: false,
  access: "none",
  link: null,
  balances: [],
};

const PEOPLE = [SEB, AMELIE, JONAS, RAVI, TOMAS];

const LEDGER: PeopleLedger = {
  currency: "EUR",
  others: ["CHF"],
  spent: [
    { minorUnits: "112960", currency: "EUR" },
    { minorUnits: "12440", currency: "CHF" },
  ],
  figures: {
    seb: { paid: "70660", share: "33860", repaid: "-12000" },
    amelie: { paid: "34660", share: "25000", repaid: "-9660" },
    ravi: { paid: "7640", share: "17580", repaid: "0" },
    jonas: { paid: "0", share: "26860", repaid: "12000" },
  },
};

function recipient(overrides: Partial<RemindRecipient>): RemindRecipient {
  return {
    participantId: "ravi",
    name: "Ravi",
    debts: [{ amount: "9940", currency: "EUR" }],
    channel: "share",
    payWith: [],
    lastRemindedAt: null,
    locked: false,
    muted: false,
    link: { kind: "group" },
    ...overrides,
  };
}

const RECIPIENTS = [
  recipient({}),
  recipient({
    participantId: "jonas",
    name: "Jonas",
    debts: [{ amount: "14860", currency: "EUR" }],
    lastRemindedAt: "2026-08-12T08:00:00Z",
    locked: true,
  }),
];

function render(props: Partial<React.ComponentProps<typeof PeopleCard>> = {}) {
  return renderWithIntl(
    <PeopleCard
      groupId="g1"
      groupName="Lisbon, March"
      archived={false}
      people={PEOPLE}
      viewerId="seb"
      canManage
      canInvite
      canRemove
      canLeave={false}
      ledger={LEDGER}
      recipients={RECIPIENTS}
      senderName="Seb"
      {...props}
    />,
  );
}

/** The table row a person's name sits in. */
function rowOf(name: string): HTMLElement {
  const row = screen.getByRole("link", { name }).closest("tr");
  if (!row) throw new Error(`no row for ${name}`);
  return row;
}

describe("PeopleCard at width", () => {
  it("draws the tables instead of the phone's rows", () => {
    const { container } = render();

    const table = screen.getByRole("table", { name: "In the group" });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((cell) => cell.querySelector(".sr-only")?.textContent ?? ""),
    ).toEqual(["", "", "", "Actions"]);
    expect(
      within(table).getByRole("columnheader", { name: /^Contribution/ }),
    ).toBeInTheDocument();
    // The accordion's rows — a whole row as the toggle — are not mounted
    // beside it, so no panel can be open twice.
    expect(
      container.querySelector('div[role="button"][aria-expanded]'),
    ).toBeNull();
  });

  it("keeps whoever cannot see the group yet in a table of their own", () => {
    render({ groupLink: <p>the link</p> });

    const notYet = screen.getByRole("table", { name: "Not here yet" });
    expect(within(notYet).getAllByRole("link")).toHaveLength(1);
    expect(notYet).toContainElement(rowOf("Tomás"));
    // The link that lets them all in closes their card.
    expect(notYet.closest("section")).toHaveTextContent("the link");
  });

  it("opens a person's page from their name, which covers the row", () => {
    render();

    expect(screen.getByRole("link", { name: "Ravi" })).toHaveAttribute(
      "href",
      "/groups/g1/members/ravi",
    );
  });

  it("says how each person gets in, and what they paid against their share", () => {
    render();

    const seb = rowOf("Seb");
    expect(within(seb).getByText("You, owner")).toBeInTheDocument();
    expect(
      within(seb).getByText("706.60 paid, 120.00 got back"),
    ).toBeInTheDocument();
    expect(within(seb).getByText("Share 338.60")).toBeInTheDocument();
    expect(within(seb).getByRole("img")).toHaveAccessibleName(
      "Share of 338.60 covered, 248.00 paid ahead",
    );

    const ravi = rowOf("Ravi");
    expect(within(ravi).getByText("ravi@home.lan")).toBeInTheDocument();
    expect(within(ravi).getByText("76.40 paid")).toBeInTheDocument();
    expect(within(ravi).getByRole("img")).toHaveAccessibleName(
      "76.40 covered of 175.80",
    );

    expect(
      within(rowOf("Jonas")).getByText("120.00 repaid"),
    ).toBeInTheDocument();

    // Somebody the group has spent nothing on yet, with no way in.
    const tomas = rowOf("Tomás");
    expect(within(tomas).getByText("No access yet")).toBeInTheDocument();
    expect(within(tomas).getByText("Nothing paid yet")).toBeInTheDocument();
    expect(within(tomas).getByRole("img")).toHaveAccessibleName("No share yet");
  });

  it("draws every bar to the longest one, with the share marked on it", () => {
    render();

    const part = (name: string, which: string) =>
      rowOf(name).querySelector<HTMLElement>(`[data-part="${which}"]`);

    // Seb's is the longest: a share of 338.60 and 248.00 past it.
    expect(part("Seb", "share")?.style.left).toBe("57.72%");
    expect(part("Seb", "ahead")?.style.width).toContain("42.27%");
    expect(part("Ravi", "covered")?.style.width).toContain("13.02%");
    expect(part("Ravi", "owed")?.style.width).toContain("16.94%");
    expect(part("Amélie", "owed")).toBeNull();
    expect(part("Tomás", "share")).toBeNull();
  });

  it("says where each person stands with a sign and a word, per currency", () => {
    render();

    const seb = within(rowOf("Seb"));
    const line = (word: HTMLElement) => word.parentElement as HTMLElement;
    expect(line(seb.getByText("you get back"))).toHaveTextContent(
      /^\+.€248\.00 you get back$/,
    );
    expect(line(seb.getByText("you owe"))).toHaveTextContent(
      /^−.CHF.62\.20 you owe$/,
    );
    expect(line(seb.getByText("you get back"))).toHaveClass(
      "text-positive-ink",
    );
    expect(line(seb.getByText("you owe"))).toHaveClass("text-negative-ink");

    const ravi = within(rowOf("Ravi"));
    expect(line(ravi.getByText("owes"))).toHaveTextContent(/^−.€99\.40 owes$/);
    expect(line(ravi.getByText("gets back"))).toHaveTextContent(
      /^\+.CHF.62\.20 gets back$/,
    );

    expect(within(rowOf("Amélie")).getByText("Settled up")).toHaveClass(
      "text-neutral-balance-ink",
    );
  });

  it("opens on who owes the reader, and reminds them all at once", async () => {
    const user = userEvent.setup();
    render({
      recipients: RECIPIENTS.map((one) => ({ ...one, locked: false })),
    });

    expect(
      screen.getByRole("heading", { name: "Ravi and Jonas owe you €248.00" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /^€1,129\.60 and CHF.124\.40 spent between 5 people since the start$/,
      ),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Remind both" }));
    const sheet = await screen.findByRole("dialog");
    expect(sheet).toHaveTextContent("Ravi");
    expect(sheet).toHaveTextContent("Jonas");
  });

  it("opens on where the reader stands when nobody owes them", () => {
    const { rerender } = render({ recipients: [], viewerId: "jonas" });
    expect(
      screen.getByRole("heading", { name: "You owe €148.60" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Remind/ }),
    ).not.toBeInTheDocument();

    const card = (props: Partial<React.ComponentProps<typeof PeopleCard>>) => (
      <PeopleCard
        groupId="g1"
        groupName="Lisbon, March"
        archived={false}
        people={PEOPLE}
        viewerId="amelie"
        canManage
        canInvite
        canRemove
        canLeave={false}
        ledger={LEDGER}
        {...props}
      />
    );
    rerender(card({}));
    expect(
      screen.getByRole("heading", { name: "You are settled up" }),
    ).toBeInTheDocument();
    rerender(card({ people: [AMELIE, TOMAS] }));
    expect(
      screen.getByRole("heading", { name: "Everyone is settled up" }),
    ).toBeInTheDocument();
  });

  it("offers Remind to whoever owes the reader, and says when they were", () => {
    render();

    expect(
      within(rowOf("Ravi")).getByRole("button", { name: "Remind Ravi" }),
    ).toBeEnabled();
    expect(
      within(rowOf("Jonas")).getByRole("button", { name: /^Reminded .*ago$/ }),
    ).toBeDisabled();
    expect(
      within(rowOf("Amélie")).queryByRole("button", { name: /Remind/ }),
    ).not.toBeInTheDocument();
  });

  it("has no bars for a group that has spent nothing", () => {
    render({ ledger: null, people: [AMELIE, TOMAS], recipients: [] });

    expect(
      screen.queryByRole("columnheader", { name: /Contribution/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "2 people in this group" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Nothing spent yet")).toBeInTheDocument();
  });

  it("makes a way in from the row, and opens the menu on the new link", async () => {
    const user = userEvent.setup();
    render();

    await user.click(
      screen.getByRole("button", { name: "Create a link for Tomás" }),
    );

    const menu = await screen.findByRole("dialog", {
      name: "Options for Tomás",
    });
    expect(createInvitationAction.mock.calls[0]?.[1].get("participantId")).toBe(
      "tomas",
    );
    expect(
      within(menu).getByText("https://balancia.test/join/SECRET-TOKEN"),
    ).toBeInTheDocument();
  });

  it("replaces a link nobody opened, and takes back a request nobody answered", async () => {
    const user = userEvent.setup();
    const link = {
      createdAt: "2026-08-12T09:00:00.000Z",
      expiresAt: null,
      lastUsedAt: null,
    };
    render({
      people: [
        SEB,
        { ...TOMAS, access: "link", link },
        { ...TOMAS, id: "lea", name: "Léa", awaitingAnswer: true },
      ],
    });

    expect(
      screen.getByRole("button", { name: "Replace link for Tomás" }),
    ).toHaveTextContent("Replace link");
    await user.click(
      screen.getByRole("button", { name: "Withdraw the request for Léa" }),
    );
    expect(withdrawSeatLinkRequestAction).toHaveBeenCalledWith("g1", "lea");
  });

  it("moves Remind into the menu when the row's button is the way in", async () => {
    const user = userEvent.setup();
    const owing = {
      ...TOMAS,
      balances: [{ minorUnits: "-9940", currency: "EUR" }],
    };
    const props = {
      people: [SEB, owing],
      recipients: [recipient({ participantId: "tomas", name: "Tomás" })],
    };
    const { unmount } = render(props);

    expect(
      screen.queryByRole("button", { name: "Remind Tomás" }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Options for Tomás" }));
    await user.click(
      await screen.findByRole("button", { name: "Remind Tomás" }),
    );
    // The menu closes for the sheet, which stays.
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Options for Tomás" }),
      ).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("dialog")).toHaveTextContent("Tomás");
    unmount();

    // A member cannot let anybody in, so for them the row keeps Remind.
    render({ ...props, canInvite: false, canRemove: false });
    expect(
      screen.getByRole("button", { name: "Remind Tomás" }),
    ).toBeInTheDocument();
  });

  it("opens the form to add somebody, and hands focus back when it closes", async () => {
    const user = userEvent.setup();
    render();

    await user.click(screen.getByRole("button", { name: "Add someone" }));
    expect(screen.getByLabelText("Name")).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByLabelText("Name")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add someone" })).toHaveFocus();
  });

  it("opens the phone's panel from a row's menu, and reveals a new link there", async () => {
    const user = userEvent.setup();
    render();

    await user.click(screen.getByRole("button", { name: "Options for Tomás" }));
    const menu = await screen.findByRole("dialog", {
      name: "Options for Tomás",
    });

    // The phone's own words and controls, not a second copy of them.
    await user.click(
      within(menu).getByRole("button", { name: "Personal link for Tomás" }),
    );
    await user.click(
      within(menu).getByRole("button", { name: "Create the link" }),
    );

    await waitFor(() => expect(createInvitationAction).toHaveBeenCalled());
    expect(createInvitationAction.mock.calls[0]?.[1].get("participantId")).toBe(
      "tomas",
    );
    expect(
      await within(menu).findByText("https://balancia.test/join/SECRET-TOKEN"),
    ).toBeInTheDocument();
  });

  it("closes the menu for the removal's confirmation, and removes on yes", async () => {
    const user = userEvent.setup();
    render();

    await user.click(screen.getByRole("button", { name: "Options for Tomás" }));
    const menu = await screen.findByRole("dialog", {
      name: "Options for Tomás",
    });
    await user.click(
      within(menu).getByRole("button", { name: "Remove from group" }),
    );

    const confirm = await screen.findByRole("dialog", {
      name: "Remove Tomás?",
    });
    expect(
      screen.queryByRole("dialog", { name: "Options for Tomás" }),
    ).not.toBeInTheDocument();

    await user.click(within(confirm).getByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(removeParticipantAction).toHaveBeenCalledWith("g1", "tomas"),
    );
  });

  it("gives a row no menu when its panel would be empty", () => {
    // A member reading somebody else with an account: their name and address
    // are their own, and access belongs to the owner.
    render({
      viewerId: "amelie",
      canInvite: false,
      canRemove: false,
      canLeave: true,
      recipients: [],
    });

    expect(
      screen.queryByRole("button", { name: "Options for Ravi" }),
    ).not.toBeInTheDocument();
    // Their own row still holds the way out.
    expect(
      screen.getByRole("button", { name: "Options for Amélie" }),
    ).toBeInTheDocument();
  });
});
