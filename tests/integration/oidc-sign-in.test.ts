import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { oauthIdentities, passkeys, users } from "@/lib/db/schema";
import { resetEnvCache } from "@/lib/env";
import {
  AuthError,
  getLinkedOidcIdentity,
  linkAppleIdentity,
  linkOidcIdentity,
  signInWithApple,
  signInWithOidc,
  unlinkAppleIdentity,
  unlinkOidcIdentity,
} from "@/modules/auth/service";
import { proveAddress } from "@/modules/auth/address-proof";
import { resolveSession } from "@/modules/auth/sessions";
import { createTestUser } from "../helpers/factories";

/**
 * Which local account a verified single sign-on identity belongs to.
 *
 * The protocol half is unit-tested in src/modules/auth/oidc.test.ts. What is
 * decided here is who gets in, and getting it wrong is an account takeover, so
 * the refusals matter more than the happy path.
 */

const ISSUER = "https://auth.example.test/realms/home";

const OIDC = {
  OIDC_ISSUER: ISSUER,
  OIDC_CLIENT_ID: "balancia",
  OIDC_CLIENT_SECRET: "a-client-secret",
} as const;

beforeEach(() => {
  Object.assign(process.env, OIDC);
  resetEnvCache();
});

afterEach(() => {
  for (const key of Object.keys(OIDC)) delete process.env[key];
  delete process.env.ALLOW_REGISTRATION;
  resetEnvCache();
});

function identity(
  overrides: Partial<Parameters<typeof signInWithOidc>[0]> = {},
) {
  return {
    issuer: ISSUER,
    subject: randomUUID(),
    email: `sso-${randomUUID()}@example.test`,
    emailVerified: true,
    name: "Ada Lovelace",
    ...overrides,
  };
}

async function verifiedUser(email: string) {
  const user = await createTestUser();
  await getDb()
    .update(users)
    .set({ email, emailVerifiedAt: new Date() })
    .where(eq(users.id, user.userId));
  return user;
}

const linksOf = (userId: string) =>
  getDb()
    .select()
    .from(oauthIdentities)
    .where(eq(oauthIdentities.userId, userId));

const code = async (attempt: Promise<unknown>) => {
  const error = await attempt.then(
    () => null,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(AuthError);
  return (error as AuthError).code;
};

describe("signing in for the first time", () => {
  it("creates an account, links it, and starts a usable session", async () => {
    const who = identity();

    const result = await signInWithOidc(who);

    expect(result.user).toMatchObject({
      name: "Ada Lovelace",
      email: who.email,
      emailVerified: true,
    });
    expect((await resolveSession(result.session.token))?.userId).toBe(
      result.user.userId,
    );
    expect(await linksOf(result.user.userId)).toMatchObject([
      { provider: "oidc", issuer: ISSUER, subject: who.subject },
    ]);
  });

  it("leaves the address unverified if the provider did not verify it", async () => {
    const result = await signInWithOidc(identity({ emailVerified: false }));
    expect(result.user.emailVerified).toBe(false);
  });

  it("loses that link when the owner of the inbox proves the address", async () => {
    const result = await signInWithOidc(identity({ emailVerified: false }));

    await proveAddress(result.user.userId, { db: getDb(), password: "drop" });

    expect(await linksOf(result.user.userId)).toEqual([]);
    expect(await resolveSession(result.session.token)).toBeNull();
  });

  it("refuses without an address", async () => {
    expect(await code(signInWithOidc(identity({ email: null })))).toBe(
      "oidcNoEmail",
    );
  });

  it("creates nothing on a closed instance", async () => {
    process.env.ALLOW_REGISTRATION = "false";
    resetEnvCache();
    const who = identity();

    expect(await code(signInWithOidc(who))).toBe("registrationClosed");

    const rows = await getDb()
      .select()
      .from(users)
      .where(eq(users.email, who.email!));
    expect(rows).toEqual([]);
  });
});

describe("signing in again", () => {
  it("matches on issuer and subject, not the address", async () => {
    const who = identity();
    const first = await signInWithOidc(who);

    const second = await signInWithOidc({
      ...who,
      email: `changed-${randomUUID()}@example.test`,
      emailVerified: false,
    });

    expect(second.user.userId).toBe(first.user.userId);
    expect(second.user.email).toBe(who.email);
  });

  it("does not take the same subject from another issuer", async () => {
    const who = identity();
    const first = await signInWithOidc(who);

    const other = await signInWithOidc(
      identity({
        issuer: "https://other.example.test",
        subject: who.subject,
      }),
    );

    expect(other.user.userId).not.toBe(first.user.userId);
  });

  it("does not need an address", async () => {
    const who = identity();
    const first = await signInWithOidc(who);

    const again = await signInWithOidc({
      ...who,
      email: null,
      emailVerified: false,
    });

    expect(again.user.userId).toBe(first.user.userId);
  });

  it("works on a closed instance", async () => {
    const who = identity();
    await signInWithOidc(who);
    process.env.ALLOW_REGISTRATION = "false";
    resetEnvCache();

    await expect(signInWithOidc(who)).resolves.toBeTruthy();
  });

  it("refuses a disabled account", async () => {
    const who = identity();
    const first = await signInWithOidc(who);
    await getDb()
      .update(users)
      .set({ disabledAt: new Date() })
      .where(eq(users.id, first.user.userId));

    expect(await code(signInWithOidc(who))).toBe("invalidCredentials");
  });
});

describe("an address that already has an account", () => {
  const email = () => `taken-${randomUUID()}@example.test`;

  it("is linked when both sides verified it, even on a closed instance", async () => {
    const address = email();
    const user = await verifiedUser(address);
    process.env.ALLOW_REGISTRATION = "false";
    resetEnvCache();

    const result = await signInWithOidc(
      identity({ email: address.toUpperCase() }),
    );

    expect(result.user.userId).toBe(user.userId);
    expect(await linksOf(user.userId)).toHaveLength(1);
  });

  it("is refused when the provider did not verify it", async () => {
    const address = email();
    const user = await verifiedUser(address);

    expect(
      await code(
        signInWithOidc(identity({ email: address, emailVerified: false })),
      ),
    ).toBe("oidcEmailTaken");
    expect(await linksOf(user.userId)).toEqual([]);
  });

  it("is refused when this instance did not verify it", async () => {
    const address = email();
    const user = await createTestUser();
    await getDb()
      .update(users)
      .set({ email: address, emailVerifiedAt: null })
      .where(eq(users.id, user.userId));

    expect(await code(signInWithOidc(identity({ email: address })))).toBe(
      "oidcEmailTaken",
    );
    expect(await linksOf(user.userId)).toEqual([]);
  });

  it("is refused when the account already has another subject here", async () => {
    // The provider handing an old address to somebody new: the subject says it
    // is not the same person, whatever the address says.
    const address = email();
    const first = await signInWithOidc(identity({ email: address }));

    expect(await code(signInWithOidc(identity({ email: address })))).toBe(
      "oidcEmailTaken",
    );
    expect(await linksOf(first.user.userId)).toHaveLength(1);
  });

  it("is linked again after the operator moves to another provider", async () => {
    const address = email();
    const user = await verifiedUser(address);
    await signInWithOidc(identity({ email: address }));
    const moved = "https://new.example.test";
    process.env.OIDC_ISSUER = moved;
    resetEnvCache();

    const result = await signInWithOidc(
      identity({ issuer: moved, email: address }),
    );

    expect(result.user.userId).toBe(user.userId);
  });

  it("is refused for a disabled account, and nothing is linked", async () => {
    const address = email();
    const user = await verifiedUser(address);
    await getDb()
      .update(users)
      .set({ disabledAt: new Date() })
      .where(eq(users.id, user.userId));

    expect(await code(signInWithOidc(identity({ email: address })))).toBe(
      "invalidCredentials",
    );
    expect(await linksOf(user.userId)).toEqual([]);
  });
});

describe("linking from the security page", () => {
  it("links whatever the address says", async () => {
    const user = await createTestUser();
    const who = identity({ emailVerified: false });

    await linkOidcIdentity(user.userId, who);

    expect(await getLinkedOidcIdentity(user.userId)).toMatchObject({
      email: who.email,
    });
    expect((await signInWithOidc(who)).user.userId).toBe(user.userId);
  });

  it("refuses somebody else's identity, and a second one", async () => {
    const who = identity();
    const owner = await createTestUser();
    const other = await createTestUser();
    await linkOidcIdentity(owner.userId, who);

    expect(await code(linkOidcIdentity(other.userId, who))).toBe(
      "oidcLinkedElsewhere",
    );
    expect(await code(linkOidcIdentity(owner.userId, who))).toBe(
      "oidcAlreadyLinked",
    );
    expect(await code(linkOidcIdentity(owner.userId, identity()))).toBe(
      "oidcAlreadyLinked",
    );
  });

  it("shows nothing for a provider this instance no longer uses", async () => {
    const user = await createTestUser();
    await linkOidcIdentity(user.userId, identity());
    process.env.OIDC_ISSUER = "https://new.example.test";
    resetEnvCache();

    expect(await getLinkedOidcIdentity(user.userId)).toBeNull();
  });
});

describe("unlinking", () => {
  const addPasskey = (userId: string) =>
    getDb().insert(passkeys).values({
      userId,
      credentialId: randomUUID(),
      publicKey: "key",
    });

  const apple = () => ({
    subject: randomUUID(),
    email: null,
    isPrivateEmail: false,
  });

  function enableApple() {
    Object.assign(process.env, {
      APP_URL: "https://balancia.example.test",
      APPLE_CLIENT_ID: "app.example",
      APPLE_TEAM_ID: "A1B2C3D4E5",
      APPLE_KEY_ID: "ABC1234567",
      APPLE_PRIVATE_KEY:
        "-----BEGIN PRIVATE KEY-----\\nx\\n-----END PRIVATE KEY-----",
    });
    resetEnvCache();
  }

  const appUrl = process.env.APP_URL;
  afterEach(() => {
    for (const key of [
      "APPLE_CLIENT_ID",
      "APPLE_TEAM_ID",
      "APPLE_KEY_ID",
      "APPLE_PRIVATE_KEY",
    ]) {
      delete process.env[key];
    }
    if (appUrl === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = appUrl;
    resetEnvCache();
  });

  it("refuses to take away the only way in", async () => {
    const result = await signInWithOidc(identity());

    expect(await code(unlinkOidcIdentity(result.user.userId))).toBe(
      "oidcOnlyCredential",
    );
    expect(await linksOf(result.user.userId)).toHaveLength(1);
  });

  it("is allowed with a password", async () => {
    const user = await createTestUser();
    await getDb()
      .update(users)
      .set({ passwordHash: "scrypt$whatever" })
      .where(eq(users.id, user.userId));
    await linkOidcIdentity(user.userId, identity());

    await unlinkOidcIdentity(user.userId);

    expect(await linksOf(user.userId)).toEqual([]);
    expect(await code(unlinkOidcIdentity(user.userId))).toBe("oidcNotLinked");
  });

  it("is allowed with a passkey", async () => {
    const result = await signInWithOidc(identity());
    await addPasskey(result.user.userId);

    await unlinkOidcIdentity(result.user.userId);

    expect(await linksOf(result.user.userId)).toEqual([]);
  });

  it("is allowed with Apple, and Apple with this", async () => {
    enableApple();
    const first = await signInWithOidc(identity());
    await linkAppleIdentity(first.user.userId, apple());
    await unlinkOidcIdentity(first.user.userId);

    const second = await signInWithOidc(identity());
    await linkAppleIdentity(second.user.userId, apple());
    await unlinkAppleIdentity(second.user.userId);

    expect(await linksOf(second.user.userId)).toMatchObject([
      { provider: "oidc" },
    ]);
  });

  it("does not count a provider that is switched off", async () => {
    const result = await signInWithOidc(identity());
    await linkAppleIdentity(result.user.userId, apple());

    // Apple is not configured here, so that link opens nothing.
    expect(await code(unlinkOidcIdentity(result.user.userId))).toBe(
      "oidcOnlyCredential",
    );

    enableApple();
    for (const key of Object.keys(OIDC)) delete process.env[key];
    resetEnvCache();
    // And single sign-on switched off does not keep Apple removable.
    expect(await code(unlinkAppleIdentity(result.user.userId))).toBe(
      "appleOnlyCredential",
    );
  });

  it("does not count a password a mail-sending instance refuses", async () => {
    process.env.SMTP_HOST = "mail.example.test";
    process.env.SMTP_FROM = "balancia@example.test";
    resetEnvCache();
    try {
      const result = await signInWithOidc(identity({ emailVerified: false }));
      await getDb()
        .update(users)
        .set({ passwordHash: "scrypt$whatever" })
        .where(eq(users.id, result.user.userId));

      expect(await code(unlinkOidcIdentity(result.user.userId))).toBe(
        "oidcOnlyCredential",
      );
    } finally {
      delete process.env.SMTP_HOST;
      delete process.env.SMTP_FROM;
      resetEnvCache();
    }
  });

  it("does not count a link to a former provider", async () => {
    const created = await signInWithApple({
      subject: randomUUID(),
      email: `a-${randomUUID()}@example.test`,
      emailVerified: true,
      isPrivateEmail: false,
    });
    await linkOidcIdentity(
      created.user.userId,
      identity({ issuer: "https://former.example.test" }),
    );

    expect(await code(unlinkAppleIdentity(created.user.userId))).toBe(
      "appleOnlyCredential",
    );
  });
});

describe("the database", () => {
  it("keeps an issuer on every single sign-on row and no Apple one", async () => {
    const user = await createTestUser();
    const insert = (provider: "apple" | "oidc", issuer: string) =>
      getDb().execute(
        sql`INSERT INTO oauth_identities (user_id, provider, issuer, subject)
            VALUES (${user.userId}, ${provider}, ${issuer}, ${randomUUID()})`,
      );

    await expect(insert("oidc", "")).rejects.toThrow();
    await expect(insert("apple", ISSUER)).rejects.toThrow();
  });
});
