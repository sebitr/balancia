import { beforeEach, describe, expect, it } from "vitest";
import { resetEnvCache } from "@/lib/env";
import { seal } from "@/lib/security/secret-box";
import { passwordCredential } from "./passwords";
import {
  REGISTRATION_COOKIE_TTL_SECONDS,
  encodeRegistration,
  registeredHere,
} from "./registration-browser";

/**
 * The cookie that lets a confirmation link sign in the browser that asked
 * for it, and only that browser.
 *
 * Everything it is worth is in what it refuses: another registration's value, a
 * value past its day, a value somebody wrote themselves. The route that reads
 * it is tested against a real database in `verify-email.test.ts`.
 */

// Which password each registration set, as `registerUser` names it.
const ADA = passwordCredential("scrypt$the-hash-stored-for-ada");
const GRACE = passwordCredential("scrypt$the-hash-stored-for-grace");

beforeEach(() => {
  process.env.AUTH_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
  process.env.DATABASE_URL = "postgres://balancia:pw@localhost:5432/balancia";
  process.env.APP_URL = "https://balancia.example.com";
  resetEnvCache();
});

describe("registeredHere", () => {
  it("recognises the password this browser registered with", () => {
    expect(registeredHere(encodeRegistration(ADA), ADA)).toBe(true);
  });

  it("says nothing for the password of another registration", () => {
    expect(registeredHere(encodeRegistration(GRACE), ADA)).toBe(false);
  });

  it("stops counting when the link it vouches for would have", () => {
    const issued = new Date("2026-09-01T08:00:00Z");
    const value = encodeRegistration(ADA, issued);
    const justBefore = new Date(
      issued.getTime() + REGISTRATION_COOKIE_TTL_SECONDS * 1000 - 1,
    );
    const after = new Date(
      issued.getTime() + REGISTRATION_COOKIE_TTL_SECONDS * 1000,
    );

    expect(registeredHere(value, ADA, justBefore)).toBe(true);
    expect(registeredHere(value, ADA, after)).toBe(false);
  });

  it("refuses a value nobody sealed for this purpose", () => {
    // What somebody who can write a cookie for this host could plant: the
    // payload is right, and it opens under no key this module uses.
    const planted = seal(
      "join-link",
      JSON.stringify({ credential: ADA, expiresAt: Date.now() + 60_000 }),
    );

    expect(registeredHere(planted, ADA)).toBe(false);
    expect(registeredHere(`{"credential":"${ADA}"}`, ADA)).toBe(false);
    expect(registeredHere(undefined, ADA)).toBe(false);
  });
});
