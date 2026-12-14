import { describe, expect, it } from "vitest";
import { isSignedOutPage } from "./signed-out-pages";

describe("isSignedOutPage", () => {
  it("covers the homepage and the comparison pages in every language", () => {
    for (const path of [
      "/",
      "/fr",
      "/splitwise-alternative",
      "/fr/alternative-tricount",
    ]) {
      expect(isSignedOutPage(path), path).toBe(true);
    }
  });

  it("covers the sign-up and sign-in screens", () => {
    for (const path of ["/register", "/sign-in", "/forgot-password"]) {
      expect(isSignedOutPage(path), path).toBe(true);
    }
  });

  it("leaves the signed-in screens to the page cache", () => {
    for (const path of ["/dashboard", "/groups/abc", "/settings", "/offline"]) {
      expect(isSignedOutPage(path), path).toBe(false);
    }
  });
});
