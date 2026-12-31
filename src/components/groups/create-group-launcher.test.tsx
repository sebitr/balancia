import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { CreateGroupLauncher } from "./create-group-launcher";

const address = vi.hoisted(() => ({ query: "" }));

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useSearchParams: () => new URLSearchParams(address.query),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/modules/groups/actions", () => ({
  createGroupAction: vi.fn(),
  listKnownPeopleAction: vi.fn(),
}));
vi.mock("@/modules/join/actions", () => ({ setJoinLinkExpiryAction: vi.fn() }));

function open(query: string) {
  address.query = query;
  window.history.replaceState(null, "", `/dashboard?${query}`);
  renderWithIntl(
    <CreateGroupLauncher
      defaultName="Seb"
      defaultTimezone="UTC"
      preferredCurrency={null}
    />,
  );
}

beforeEach(() => window.history.replaceState(null, "", "/"));

describe("CreateGroupLauncher", () => {
  it("opens a plain new group from ?new", () => {
    open("new");
    expect(
      screen.getByRole("dialog", { name: "New group" }),
    ).toBeInTheDocument();
  });

  it("opens one for an import from ?new&import, and clears both on closing", async () => {
    open("new&import&tab=1");
    expect(
      screen.getByRole("dialog", { name: "A group for your import" }),
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(window.location.search).toBe("?tab=1");
  });
});
