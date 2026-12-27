import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IntentLink } from "./intent-link";

/**
 * When a link in a long list asks the server for the page behind it.
 *
 * What is asserted is the `prefetch` handed to Next, since the rest is Next's:
 * `false` is never, and `null` is its own default, which is in view.
 */
vi.mock("next/link", () => ({
  default: ({
    prefetch,
    children,
    ...props
  }: React.ComponentProps<"a"> & { prefetch?: boolean | null }) => (
    <a {...props} data-prefetch={String(prefetch)}>
      {children}
    </a>
  ),
}));

function pointer(hovers: boolean): void {
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query) =>
      ({
        matches: query === "(hover: hover)" && hovers,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
}

const link = () => screen.getByRole("link").dataset.prefetch;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("IntentLink", () => {
  it("waits for the pointer where there is one that hovers", () => {
    pointer(true);
    const entered = vi.fn();
    render(
      <IntentLink href="/groups/lisbon" onMouseEnter={entered}>
        Lisbon
      </IntentLink>,
    );
    expect(link()).toBe("false");

    fireEvent.mouseEnter(screen.getByRole("link"));
    expect(link()).toBe("null");
    expect(entered).toHaveBeenCalledTimes(1);
  });

  it("takes the keyboard's focus for the same hint", () => {
    pointer(true);
    render(<IntentLink href="/groups/lisbon">Lisbon</IntentLink>);

    fireEvent.focus(screen.getByRole("link"));
    expect(link()).toBe("null");
  });

  it("prefetches in view on a touch screen, which gives no warning", () => {
    pointer(false);
    render(<IntentLink href="/groups/lisbon">Lisbon</IntentLink>);

    expect(link()).toBe("null");
  });
});
