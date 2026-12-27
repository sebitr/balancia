import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { GroupLinkRow, type GroupLink } from "./group-link-row";

/** The group's link as one row of People: what it says, and its one button. */

const { createJoinLinkAction, refresh } = vi.hoisted(() => ({
  createJoinLinkAction: vi.fn(async () => ({ ok: true })),
  refresh: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/modules/join/actions", () => ({
  createJoinLinkAction,
  setJoinLinkExpiryAction: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const NOW = "2026-08-12T09:00:00.000Z";
const LIVE: GroupLink = {
  status: "active",
  url: "https://balancia.test/join/GROUP",
  expiresAt: "2026-08-19T09:00:00.000Z",
};

function render(link: GroupLink | null, everyoneIsIn = false) {
  return renderWithIntl(
    <GroupLinkRow
      groupId="g1"
      groupName="Lisbon, March"
      link={link}
      everyoneIsIn={everyoneIsIn}
      now={NOW}
    />,
  );
}

beforeEach(() => vi.clearAllMocks());

describe("GroupLinkRow", () => {
  it("hands out a link that works, and says how long it still does", () => {
    render(LIVE);

    expect(screen.getByText("Group link, expires in 7 days")).toBeVisible();
    expect(screen.getByRole("button", { name: "Copy the link" })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Create a new link" }),
    ).not.toBeInTheDocument();
  });

  it("counts in hours near the end, and says when there is none", () => {
    const { unmount } = render({
      ...LIVE,
      expiresAt: "2026-08-12T14:00:00.000Z",
    });
    expect(screen.getByText("Group link, expires in 5 hours")).toBeVisible();
    unmount();

    render({ ...LIVE, expiresAt: null });
    expect(screen.getByText("Group link, never expires")).toBeVisible();
  });

  it.each([
    ["The group link has expired", { ...LIVE, status: "expired" as const }],
    ["The group link is switched off", { ...LIVE, status: "revoked" as const }],
    ["Group link", { ...LIVE, url: null }],
    ["There is no group link yet.", null],
  ])("says “%s”, and offers a new one", async (title, link) => {
    const user = userEvent.setup();
    render(link);

    expect(screen.getByText(title)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Create a new link" }));

    expect(createJoinLinkAction).toHaveBeenCalledWith(
      "g1",
      expect.any(FormData),
    );
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it("says a link is hardly needed once everybody is in", () => {
    render(LIVE, true);

    expect(screen.getByText(/^Everyone is here\./)).toBeVisible();
  });
});
