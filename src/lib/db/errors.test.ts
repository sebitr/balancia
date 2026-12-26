import { describe, expect, it } from "vitest";
import { isUnsavableText } from "./errors";

const wrapped = (code: string) =>
  new Error("Failed query", {
    cause: Object.assign(new Error("refused"), { code }),
  });

describe("isUnsavableText", () => {
  it.each([
    ["a text column", "22021"],
    ["a jsonb column", "22P05"],
  ])("knows a NUL refused by %s", (_, code) => {
    expect(isUnsavableText(wrapped(code))).toBe(true);
    expect(isUnsavableText(Object.assign(new Error(), { code }))).toBe(true);
  });

  it("is nothing else", () => {
    expect(isUnsavableText(wrapped("23505"))).toBe(false);
    expect(isUnsavableText(new Error("22021"))).toBe(false);
    expect(isUnsavableText(null)).toBe(false);
  });
});
