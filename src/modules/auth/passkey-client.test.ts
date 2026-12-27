// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  armPasskeyAutofill,
  cancelPasskeyCeremony,
  passkeyServerMessage,
  signInWithPasskey,
} from "./passkey-client";

/**
 * Two requests on one page, and which of them may cancel the other.
 *
 * The browser allows one WebAuthn request at a time and the library's rule is
 * that the newest wins. That is right when somebody presses the button over a
 * waiting autofill request and wrong the other way about: the autofill request
 * is one nobody asked for, and starting it late used to close the prompt the
 * reader had just opened. The library is the real one here, since its abort is
 * what is being kept in order; only the browser and the server are stand-ins.
 */

interface Request {
  readonly mediation: "modal" | "conditional";
  readonly signal: AbortSignal;
}

let requests: Request[];
/** Set by a test that wants to hold the library between its probe and `get`. */
let probe: Promise<boolean>;

function gate<T>(): { promise: Promise<T>; open: (value: T) => void } {
  let open!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (open = resolve));
  return { promise, open };
}

const handout = (): Response =>
  Response.json({ challenge: "Y2hhbGxlbmdl", rpId: "localhost" });

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  requests = [];
  probe = Promise.resolve(true);

  const PublicKeyCredential = Object.assign(function () {}, {
    isConditionalMediationAvailable: () => probe,
  });
  vi.stubGlobal("PublicKeyCredential", PublicKeyCredential);

  // Pending until aborted, which is what a prompt nobody has answered is.
  const get = (options: CredentialRequestOptions) => {
    const signal = options.signal!;
    requests.push({
      mediation: options.mediation === "conditional" ? "conditional" : "modal",
      signal,
    });
    return new Promise((_, reject) => {
      if (signal.aborted) reject(signal.reason);
      signal.addEventListener("abort", () => reject(signal.reason));
    });
  };
  Object.defineProperty(navigator, "credentials", {
    configurable: true,
    value: { get },
  });

  document.body.innerHTML = '<input autocomplete="username webauthn" />';
});

afterEach(async () => {
  // The library and the module each remember the request a test left open.
  cancelPasskeyCeremony();
  await settle();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "credentials");
  document.body.innerHTML = "";
});

describe("the button's request and the field's", () => {
  it("lets the button take over from a waiting autofill request", async () => {
    vi.stubGlobal("fetch", async () => handout());

    const armed = armPasskeyAutofill();
    armed.catch(() => {});
    await vi.waitFor(() => expect(requests).toHaveLength(1));

    signInWithPasskey().catch(() => {});
    await vi.waitFor(() => expect(requests).toHaveLength(2));

    expect(requests.map((r) => r.mediation)).toEqual(["conditional", "modal"]);
    await expect(armed).rejects.toMatchObject({ name: "AbortError" });
    expect(requests[1].signal.aborted).toBe(false);
  });

  it("does not arm over a prompt opened while the options were being fetched", async () => {
    const slow = gate<Response>();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockReturnValueOnce(slow.promise)
        .mockImplementation(async () => handout()),
    );

    const armed = armPasskeyAutofill();
    signInWithPasskey().catch(() => {});
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    slow.open(handout());

    await expect(armed).resolves.toBe(false);
    expect(requests.map((r) => r.mediation)).toEqual(["modal"]);
    expect(requests[0].signal.aborted).toBe(false);
  });

  it("does not arm over a prompt that is already open", async () => {
    // Coming back to the tab arms the field again, and the way back may well
    // have been from the password manager answering this very prompt.
    vi.stubGlobal("fetch", async () => handout());

    signInWithPasskey().catch(() => {});
    await vi.waitFor(() => expect(requests).toHaveLength(1));

    await expect(armPasskeyAutofill()).resolves.toBe(false);
    expect(requests[0].signal.aborted).toBe(false);
  });

  it("waits out an autofill request that is on its way to the browser", async () => {
    vi.stubGlobal("fetch", async () => handout());
    const asking = gate<boolean>();
    probe = asking.promise;

    // Past every check of ours, and held inside the library.
    armPasskeyAutofill().catch(() => {});
    await settle();
    signInWithPasskey().catch(() => {});
    await settle();
    asking.open(true);

    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(requests.map((r) => r.mediation)).toEqual(["conditional", "modal"]);
    expect(requests[1].signal.aborted).toBe(false);
  });

  it("arms again once the prompt has been dismissed", async () => {
    vi.stubGlobal("fetch", async () => handout());

    const pressed = signInWithPasskey();
    pressed.catch(() => {});
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    cancelPasskeyCeremony();
    await expect(pressed).rejects.toMatchObject({ name: "AbortError" });

    armPasskeyAutofill().catch(() => {});
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1].mediation).toBe("conditional");
  });
});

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
