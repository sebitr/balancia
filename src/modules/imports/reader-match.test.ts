import { describe, expect, it } from "vitest";
import { likelyReader } from "./reader-match";

/**
 * Which name in a file is probably the person reading it. A guess that is
 * shown to them as a question, so it may be wrong; it may not be made where
 * the file leaves two people it could be.
 */
describe("likelyReader", () => {
  it.each([
    ["Ada Lovelace", "Ada", "Ada Lovelace"],
    ["Ada", "ada lovelace", "Ada"],
    ["Zoé Martin", "Zoe", "Zoé Martin"],
  ])("takes %s for somebody called %s here", (written, here, expected) => {
    expect(likelyReader([written, "Blaise"], here)).toBe(expected);
  });

  it("makes no guess between two people with the same first name", () => {
    expect(likelyReader(["Ada L.", "Ada B.", "Grace"], "Ada")).toBeNull();
  });

  it("does not take a different surname for the same person", () => {
    expect(likelyReader(["Ada Byron"], "Ada Lovelace")).toBeNull();
  });

  it("makes no guess without a name to go on", () => {
    expect(likelyReader(["Blaise"], "Ada")).toBeNull();
    expect(likelyReader([], "Ada")).toBeNull();
    expect(likelyReader(["Blaise"], " ")).toBeNull();
  });
});
