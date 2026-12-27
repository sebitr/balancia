// @vitest-environment node
import { describe, expect, it } from "vitest";
import { passkeyServerMessage } from "./passkey-client";

const named = (name: string, message: string): Error => {
  const error = new Error(message);
  error.name = name;
  return error;
};

describe("passkeyServerMessage", () => {
  it("passes on the sentence our server wrote", () => {
    // `readError` throws a plain Error carrying the translated sentence.
    const error = new Error("That sign-in request expired. Try again.");

    expect(passkeyServerMessage(error)).toBe(
      "That sign-in request expired. Try again.",
    );
  });

  it("hides what the browser raised, whatever its message says", () => {
    expect(passkeyServerMessage(named("TypeError", "Failed to fetch"))).toBe(
      "",
    );
    expect(
      passkeyServerMessage(
        named("SecurityError", "The operation is insecure."),
      ),
    ).toBe("");
    expect(
      passkeyServerMessage(
        named("NotAllowedError", "The request is not allowed."),
      ),
    ).toBe("");
    expect(
      passkeyServerMessage(named("InvalidStateError", "already registered")),
    ).toBe("");
  });

  it("hides a DOMException, which the browser throws as its own class", () => {
    const error = new DOMException("The user aborted a request.", "AbortError");

    expect(passkeyServerMessage(error)).toBe("");
  });

  it("hides an error from a library that names itself by code", () => {
    // @simplewebauthn/browser raises WebAuthnError, named after its code.
    expect(
      passkeyServerMessage(
        named("ERROR_CEREMONY_ABORTED", "Ceremony was aborted"),
      ),
    ).toBe("");
  });

  it("gives nothing for a value that is not an error", () => {
    expect(passkeyServerMessage("Failed to fetch")).toBe("");
    expect(passkeyServerMessage(undefined)).toBe("");
    expect(passkeyServerMessage(null)).toBe("");
  });
});
