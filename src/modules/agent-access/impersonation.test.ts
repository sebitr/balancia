import { describe, expect, it } from "vitest";
import { impersonation } from "./impersonation";

describe("an application that names an assistant it is not", () => {
  it("is caught when the answer is bound for somebody else's address", () => {
    expect(
      impersonation("Claude", "https://evil.example/api/mcp/auth_callback"),
    ).toEqual({ claims: "Claude", host: "evil.example", at: "redirect" });
    expect(impersonation("ChatGPT", "https://chat-gpt.example/cb")).toEqual({
      claims: "ChatGPT",
      host: "chat-gpt.example",
      at: "redirect",
    });
  });

  it("is caught however the name is spelled", () => {
    for (const name of [
      "CLAUDE",
      "C l a u d e",
      "Cláude",
      "Claude (official)",
      "claude.ai connector",
      "Anthropic Claude",
      "ＣＬＡＵＤＥ",
    ]) {
      expect(
        impersonation(name, "https://evil.example/cb"),
        name,
      ).not.toBeNull();
    }
    expect(impersonation("OpenAI", "https://evil.example/cb")?.claims).toBe(
      "ChatGPT",
    );
  });

  it("is caught when a letter is borrowed from another alphabet or a digit", () => {
    for (const name of [
      "Сlaude", // Cyrillic С
      "Clаude", // Cyrillic а
      "Claudе", // Cyrillic е
      "\u{1D402}\u{1D425}\u{1D41A}\u{1D42E}\u{1D41D}\u{1D41E}", // mathematical bold
      "C1aude",
      "Anthrop1c",
      "ChaтGPT", // Cyrillic т
      "Chat GPT",
      "0penAI",
    ]) {
      expect(
        impersonation(name, "https://evil.example/cb"),
        name,
      ).not.toBeNull();
    }
  });

  it("is caught when the vendor's name is only the start of the host", () => {
    // `endsWith("claude.ai")` alone would let this through.
    expect(impersonation("Claude", "https://evilclaude.ai/cb")).not.toBeNull();
    expect(
      impersonation("Claude", "https://claude.ai.evil.example/cb"),
    ).not.toBeNull();
  });
});

describe("an application that is who it says", () => {
  it("is left alone on the vendor's own addresses", () => {
    expect(
      impersonation("Claude", "https://claude.ai/api/mcp/auth_callback"),
    ).toBeNull();
    expect(impersonation("Claude", "https://claude.com/cb")).toBeNull();
    expect(impersonation("Claude", "https://app.claude.ai/cb")).toBeNull();
    expect(
      impersonation(
        "ChatGPT",
        "https://chatgpt.com/connector_platform_oauth_redirect",
      ),
    ).toBeNull();
  });

  it("is left alone when it does not name an assistant at all", () => {
    expect(
      impersonation("My budgeting bot", "https://bot.example/cb"),
    ).toBeNull();
    expect(
      impersonation("Unnamed application", "https://x.example/cb"),
    ).toBeNull();
  });

  it("is left alone when it comes back to the person's own device", () => {
    // A name proves nothing on these, and there is no vendor address to compare.
    expect(
      impersonation("Claude Code", "http://localhost:8765/callback"),
    ).toBeNull();
    expect(impersonation("Claude", "http://127.0.0.1:1234/cb")).toBeNull();
    expect(
      impersonation("Cursor Claude", "cursor://anysphere/callback"),
    ).toBeNull();
  });

  it("does not trip on an address that is not one", () => {
    expect(impersonation("Claude", "not a url")).toBeNull();
  });
});

describe("an application described by a metadata document", () => {
  it("is caught when the document is published on a host that is not the vendor's", () => {
    // The answer would go to claude.ai, so the code is safe — but the screen
    // presents evil.example as checked beside the name "Claude".
    expect(
      impersonation(
        "Claude",
        "https://claude.ai/api/mcp/auth_callback",
        "evil.example",
      ),
    ).toEqual({ claims: "Claude", host: "evil.example", at: "document" });
  });

  it("is caught on a lookalike name and a native callback too", () => {
    // A native callback proves nothing on its own; the document's host does.
    expect(
      impersonation("Сlaude Code", "http://localhost:8765/cb", "tools.example"),
    ).toEqual({ claims: "Claude", host: "tools.example", at: "document" });
  });

  it("is left alone on the vendor's own host", () => {
    expect(
      impersonation(
        "Claude",
        "https://claude.ai/api/mcp/auth_callback",
        "claude.ai",
      ),
    ).toBeNull();
    expect(
      impersonation("Claude Code", "http://localhost:8765/cb", "claude.ai"),
    ).toBeNull();
  });

  it("still checks where the answer goes when the document's host is the vendor's", () => {
    expect(
      impersonation("ChatGPT", "https://evil.example/cb", "chatgpt.com"),
    ).toEqual({ claims: "ChatGPT", host: "evil.example", at: "redirect" });
  });

  it("is left alone when it does not claim to be an assistant", () => {
    expect(
      impersonation(
        "My budgeting bot",
        "https://bot.example/cb",
        "bot.example",
      ),
    ).toBeNull();
  });
});
