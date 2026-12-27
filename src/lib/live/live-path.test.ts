import { describe, expect, it } from "vitest";
import { isLivePath, livePath } from "./live-path";

describe("the live stream's address", () => {
  it("is the one the service worker leaves alone, and the only one", () => {
    const { pathname } = new URL(livePath("g1", "1.2.all"), "https://x.test");
    expect(isLivePath(pathname)).toBe(true);
    // A screen with nothing to fall behind on has no mark to give.
    expect(livePath("g1", null)).toBe("/api/groups/g1/live");
    for (const path of [
      "/api/groups/g1/activity",
      "/api/groups/live",
      "/api/groups/g1/live/other",
      "/groups/g1/live",
    ]) {
      expect(isLivePath(path), path).toBe(false);
    }
  });
});
