import { beforeEach, describe, expect, it } from "vitest";
import { resetEnvCache } from "@/lib/env";
import {
  createPendingSignIn as createApplePending,
  encodePendingSignIn as encodeApplePending,
} from "./apple-state";
import {
  createPendingOidcSignIn,
  decodePendingOidcSignIn,
  encodePendingOidcSignIn,
  OIDC_STATE_TTL_SECONDS,
} from "./oidc-state";
import { isValidCodeVerifier } from "@/modules/agent-access/pkce";

const NOW = new Date("2026-08-14T12:00:00.000Z");
const LINK = {
  userId: "1b4e28ba-2fa1-4d2e-9c1a-6f0d3f6a9a11",
  sessionId: "6fa459ea-ee8a-4ca4-894e-db77e160355e",
};

beforeEach(() => {
  process.env.AUTH_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
  process.env.DATABASE_URL = "postgres://balancia:pw@localhost:5432/balancia";
  process.env.APP_URL = "https://balancia.example.com";
  resetEnvCache();
});

describe("the pending single sign-on cookie", () => {
  it("round-trips, with three fresh random values", () => {
    const pending = createPendingOidcSignIn({ link: LINK, now: NOW });
    const other = createPendingOidcSignIn({ now: NOW });

    expect(
      decodePendingOidcSignIn(encodePendingOidcSignIn(pending), NOW),
    ).toEqual(pending);
    expect(isValidCodeVerifier(pending.codeVerifier)).toBe(true);
    const values = [pending, other].flatMap((p) => [
      p.state,
      p.nonce,
      p.codeVerifier,
    ]);
    expect(new Set(values).size).toBe(6);
  });

  it("is worth nothing once it has ended", () => {
    const raw = encodePendingOidcSignIn(createPendingOidcSignIn({ now: NOW }));
    const later = new Date(NOW.getTime() + OIDC_STATE_TTL_SECONDS * 1000);
    expect(decodePendingOidcSignIn(raw, later)).toBeNull();
  });

  it("cannot be altered", () => {
    const raw = encodePendingOidcSignIn(createPendingOidcSignIn({ now: NOW }));
    const [payload, signature] = raw.split(".");
    const forged = Buffer.from(
      JSON.stringify({
        ...JSON.parse(Buffer.from(payload, "base64url").toString("utf8")),
        link: LINK,
      }),
    ).toString("base64url");
    expect(decodePendingOidcSignIn(`${forged}.${signature}`, NOW)).toBeNull();
    expect(decodePendingOidcSignIn(payload, NOW)).toBeNull();
    expect(decodePendingOidcSignIn(undefined, NOW)).toBeNull();
  });

  it("does not take the Apple cookie for its own", () => {
    const apple = createApplePending({ now: NOW });
    const raw = encodeApplePending({
      ...apple,
      ...{ codeVerifier: "a".repeat(43) },
    });
    expect(decodePendingOidcSignIn(raw, NOW)).toBeNull();
  });
});
