import { act } from "react";
import { fireEvent, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../tests/helpers/intl";
import type { listenToGroup } from "@/lib/live/listen";
import { LiveChanges } from "./live-changes";

/**
 * The button that offers what somebody else changed. What it is told comes
 * from `listenToGroup`, which has a suite of its own; here it is a function
 * the test calls.
 */

const { router, path, listen, stop } = vi.hoisted(() => ({
  router: { refresh: vi.fn() },
  path: { value: "/groups/g1" },
  listen: vi.fn<typeof listenToGroup>(),
  stop: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => path.value,
}));
vi.mock("@/lib/live/listen", () => ({ listenToGroup: listen }));

const hear = (count: number) =>
  act(() => listen.mock.lastCall![0].onCount(count));
const button = () => screen.queryByRole("button");
const page = (mark: string | null) => (
  <main>
    <LiveChanges groupId="g1" mark={mark} />
  </main>
);

beforeEach(() => {
  vi.clearAllMocks();
  listen.mockReturnValue(stop);
  path.value = "/groups/g1";
});

describe("changes somebody else made", () => {
  it("are offered with their number, and nothing is offered before", () => {
    renderWithIntl(page("1.0.all"), { area: "group" });
    expect(listen.mock.lastCall![0]).toMatchObject({
      groupId: "g1",
      mark: "1.0.all",
    });
    expect(button()).toBeNull();
    hear(0);
    expect(button()).toBeNull();
    hear(1);
    expect(button()).toHaveTextContent("1 change. Show it");
    hear(2);
    expect(button()).toHaveTextContent("2 changes. Show them");
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("are shown on a press, and the button goes with the new page", () => {
    const { container, rerender } = renderWithIntl(page("1.0.all"));
    hear(2);
    button()!.focus();
    fireEvent.click(button()!);
    expect(router.refresh).toHaveBeenCalledTimes(1);

    rerender(page("2.2.all"));
    expect(button()).toBeNull();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(listen.mock.lastCall![0].mark).toBe("2.2.all");
    // Whoever pressed it with a keyboard is at the start of the page, and not
    // at the start of the document.
    expect(container.querySelector("[aria-live]")).toHaveFocus();
  });

  it("stop being offered by any other refresh, without moving the focus", () => {
    const { rerender } = renderWithIntl(page("1.0.all"));
    hear(1);
    rerender(page("2.1.all"));
    expect(button()).toBeNull();
    expect(document.body).toHaveFocus();
  });

  it("are announced once, politely, however many follow", () => {
    const { container, rerender } = renderWithIntl(page("1.0.all"));
    const said = container.querySelector("[aria-live]")!;
    expect(said).toHaveAttribute("aria-live", "polite");
    expect(said).toBeEmptyDOMElement();
    hear(1);
    const words = said.textContent;
    expect(words).toMatch(/changed/);
    hear(5);
    expect(said.textContent).toBe(words);
    rerender(page("2.5.all"));
    expect(said).toBeEmptyDOMElement();
  });

  it("wait while the entry drawer is open over the page", () => {
    const { rerender } = renderWithIntl(page("1.0.all"));
    hear(1);
    path.value = "/groups/g1/expenses/new";
    rerender(page("1.0.all"));
    expect(button()).toBeNull();
    path.value = "/groups/g1";
    rerender(page("1.0.all"));
    expect(button()).not.toBeNull();
  });

  it("are not offered offline, where they could not be fetched", () => {
    renderWithIntl(page("1.0.all"));
    hear(1);
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    act(() => void window.dispatchEvent(new Event("offline")));
    expect(button()).toBeNull();
    online.mockRestore();
  });

  it("are never asked about without a mark, as in a demo", () => {
    const { container } = renderWithIntl(page(null));
    expect(listen).not.toHaveBeenCalled();
    expect(container.querySelector("main")).toBeEmptyDOMElement();
  });

  it.each([
    ["fr", "2 changements. Les afficher"],
    ["de", "2 Änderungen. Anzeigen"],
  ] as const)("speak %s", (locale, words) => {
    renderWithIntl(page("1.0.all"), { locale });
    hear(2);
    expect(button()).toHaveTextContent(words);
  });
});
