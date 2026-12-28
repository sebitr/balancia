import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { InviteLinkSetting } from "./invite-link-setting";

/**
 * The group's invite link in its settings: a row, and the panel it opens.
 *
 * The interesting behaviour is which state the link is in, and what each one
 * offers: a live link can be shared and moved, a dead one can only be
 * replaced, an archived group's cannot be used at all, and revoking asks
 * first. Every mutation is mocked — the server is the boundary, and what is
 * asserted is what is done with the answer.
 */

const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => refresh() }),
}));

const { createJoinLinkAction, revokeJoinLinkAction, setJoinLinkExpiryAction } =
  vi.hoisted(() => ({
    createJoinLinkAction: vi.fn<
      (groupId: string, formData: FormData) => Promise<{ ok: boolean }>
    >(async () => ({ ok: true })),
    revokeJoinLinkAction: vi.fn<(groupId: string) => Promise<{ ok: boolean }>>(
      async () => ({ ok: true }),
    ),
    setJoinLinkExpiryAction: vi.fn<
      (
        groupId: string,
        choice: string,
      ) => Promise<{ ok: boolean; data?: { expiresAt: string | null } }>
    >(async () => ({ ok: true, data: { expiresAt: null } })),
  }));

vi.mock("@/modules/join/actions", () => ({
  createJoinLinkAction,
  revokeJoinLinkAction,
  setJoinLinkExpiryAction,
}));

const success = vi.fn();
const failure = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (...args: unknown[]) => success(...args),
    error: (...args: unknown[]) => failure(...args),
  },
}));

const NOW = "2026-08-19T12:00:00.000Z";
const URL = "https://balancia.test/join/g/SECRET-TOKEN";

function renderRow(
  overrides: Partial<React.ComponentProps<typeof InviteLinkSetting>> = {},
) {
  return renderWithIntl(
    <InviteLinkSetting
      groupId="g1"
      groupName="Lisbon, March"
      link={{
        status: "active",
        url: URL,
        expiresAt: "2026-08-26T12:00:00.000Z",
      }}
      archived={false}
      unclaimedCount={3}
      now={NOW}
      {...overrides}
    />,
  );
}

/** The row, pressed: what the panel says is what most of these are about. */
async function renderCard(overrides: Parameters<typeof renderRow>[0] = {}) {
  const view = renderRow(overrides);
  await userEvent.setup().click(screen.getByRole("button"));
  return view;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("a live link", () => {
  it("says on its row when it stops, and nothing else", () => {
    renderRow();

    expect(
      screen.getByRole("button", { name: /Group link.*Expires in 7 days/ }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/SECRET-TOKEN/)).toBeNull();
  });

  it("says so when it never stops", () => {
    renderRow({ link: { status: "active", url: URL, expiresAt: null } });

    expect(screen.getByRole("button")).toHaveTextContent("Never expires");
  });

  it("shows the link and when it stops", async () => {
    await renderCard();

    // Shown without the scheme, which is noise nobody reads out loud.
    expect(
      screen.getByText("balancia.test/join/g/SECRET-TOKEN"),
    ).toBeInTheDocument();
    expect(screen.getByText("In 7 days")).toBeInTheDocument();
  });

  it("copies the whole URL, scheme and all", async () => {
    // `userEvent.setup()` installs a working clipboard in jsdom, so what is
    // read back here is what a person would paste.
    const user = userEvent.setup();
    await renderCard();

    await user.click(screen.getByRole("button", { name: "Copy" }));

    expect(await navigator.clipboard.readText()).toBe(URL);
    expect(await screen.findByText("Copied")).toBeInTheDocument();
  });

  it("moves the expiry without minting anything", async () => {
    const user = userEvent.setup();
    setJoinLinkExpiryAction.mockResolvedValueOnce({
      ok: true,
      data: { expiresAt: null },
    });
    await renderCard();

    await user.click(screen.getByRole("button", { name: /In 7 days/ }));
    await user.click(
      await screen.findByRole("menuitemradio", { name: "Never" }),
    );

    expect(setJoinLinkExpiryAction).toHaveBeenCalledWith("g1", "never");
    expect(createJoinLinkAction).not.toHaveBeenCalled();
    expect(await screen.findByText("Never")).toBeInTheDocument();
  });

  /**
   * The row rounds up, so a date measured against a clock a millisecond behind
   * it reads as a whole extra hour. Picking 24 and being told 25 was exactly
   * that: an expiry the server stamped after the tap, subtracted from the
   * instant of the tap.
   */
  it("says 24 hours when 24 hours is what was picked", async () => {
    const user = userEvent.setup();
    // Whatever the server answers, it stamped its date after the tap.
    setJoinLinkExpiryAction.mockResolvedValueOnce({
      ok: true,
      data: { expiresAt: "2026-08-20T12:00:00.400Z" },
    });
    const view = await renderCard();

    await user.click(screen.getByRole("button", { name: /In 7 days/ }));
    await user.click(
      await screen.findByRole("menuitemradio", { name: "In 24 hours" }),
    );

    expect(await screen.findByText("In 24 hours")).toBeInTheDocument();

    // And still 24 once the refresh brings the server's own date back down,
    // paired with the instant that render was drawn at.
    view.rerender(
      <InviteLinkSetting
        groupId="g1"
        groupName="Lisbon, March"
        link={{
          status: "active",
          url: URL,
          expiresAt: "2026-08-20T12:00:00.400Z",
        }}
        archived={false}
        unclaimedCount={3}
        now="2026-08-19T12:00:00.500Z"
      />,
    );

    expect(screen.getByText("In 24 hours")).toBeInTheDocument();
  });

  it("puts the old date back when the change is refused", async () => {
    const user = userEvent.setup();
    setJoinLinkExpiryAction.mockResolvedValueOnce({ ok: false });
    await renderCard();

    await user.click(screen.getByRole("button", { name: /In 7 days/ }));
    await user.click(
      await screen.findByRole("menuitemradio", { name: "In 24 hours" }),
    );

    expect(failure).toHaveBeenCalled();
    expect(await screen.findByText("In 7 days")).toBeInTheDocument();
  });

  it("asks before revoking, and only then revokes", async () => {
    const user = userEvent.setup();
    await renderCard();

    await user.click(screen.getByRole("button", { name: "Revoke link" }));
    expect(revokeJoinLinkAction).not.toHaveBeenCalled();

    const dialog = await screen.findByRole("alertdialog");
    await user.click(
      within(dialog).getByRole("button", { name: "Revoke link" }),
    );

    expect(revokeJoinLinkAction).toHaveBeenCalledWith("g1");
    expect(success).toHaveBeenCalled();
  });

  it("points at the people who have yet to walk through it", async () => {
    await renderCard();

    expect(
      screen.getByText("3 people have no account yet"),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "People" })).toHaveAttribute(
      "href",
      "/groups/g1/members",
    );
  });

  it("says nothing about accounts once everybody has one", async () => {
    await renderCard({ unclaimedCount: 0 });

    expect(screen.queryByRole("link", { name: "People" })).toBeNull();
  });
});

describe("a link that is over", () => {
  it("still shows a revoked link, with one way forward", async () => {
    const user = userEvent.setup();
    await renderCard({
      link: { status: "revoked", url: URL, expiresAt: null },
    });

    expect(screen.getAllByText("Revoked")[0]).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Revoke link" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Create a new link" }));
    expect(createJoinLinkAction).toHaveBeenCalled();
  });

  it("says an expired link is expired rather than revoked", async () => {
    await renderCard({
      link: {
        status: "expired",
        url: URL,
        expiresAt: "2026-08-12T12:00:00.000Z",
      },
    });

    expect(screen.getAllByText("Expired")[0]).toBeInTheDocument();
  });
});

describe("a link that cannot be shown", () => {
  it("explains itself and offers a replacement", async () => {
    await renderCard({
      link: { status: "active", url: null, expiresAt: null },
    });

    expect(screen.getByText(/can no longer be shown here/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Create a new link" }),
    ).toBeInTheDocument();
    // Still live, so turning it off is still on offer.
    expect(
      screen.getByRole("button", { name: "Revoke link" }),
    ).toBeInTheDocument();
  });

  it("offers to make the first one when a group has never had a link", async () => {
    await renderCard({ link: null });

    expect(screen.getByText("There is no group link yet.")).toBeInTheDocument();
  });
});

describe("the link of an archived group", () => {
  it("says it is closed and offers nothing, however long it had left", () => {
    renderRow({ archived: true, link: null });

    expect(
      screen.getByText("Closed while the group is archived."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });
});

describe("the row of a link that cannot be used", () => {
  it.each([
    ["Expired", { status: "expired", url: URL, expiresAt: NOW }],
    ["Revoked", { status: "revoked", url: URL, expiresAt: null }],
    ["None yet", null],
  ] as const)("says %s", (words, link) => {
    renderRow({ link });
    expect(screen.getByRole("button")).toHaveTextContent(words);
  });
});
