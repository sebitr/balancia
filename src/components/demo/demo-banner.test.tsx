import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DemoBanner } from "./demo-banner";

const env = vi.hoisted(() => ({ DEMO_MODE: false }));
vi.mock("@/lib/env", () => ({ getEnv: () => env }));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));

/*
 * The menu takes the banner's height off its own only while the banner is in
 * the document (`globals.css`), so what keeps a real instance unchanged is
 * that nothing is drawn there at all.
 */
describe("DemoBanner", () => {
  it("draws nothing on a real instance", async () => {
    env.DEMO_MODE = false;
    expect(await DemoBanner()).toBeNull();
  });

  it("holds the top of a desktop window at the height the menu takes off", async () => {
    env.DEMO_MODE = true;
    render(await DemoBanner());
    const banner = screen.getByText("bannerBody").closest("[data-slot]");
    expect(banner).toHaveAttribute("data-slot", "demo-banner");
    expect(banner).toHaveClass("lg:sticky", "lg:top-0");
    expect(banner).toHaveClass("lg:h-(--demo-banner-h)");
  });
});
