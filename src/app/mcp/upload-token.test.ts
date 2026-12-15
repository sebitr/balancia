import { describe, expect, it, vi } from "vitest";
import type { Principal } from "@/modules/agent-access/principal";

vi.mock("@/lib/env", () => ({
  getEnv: () => ({
    AUTH_SECRET: "test-secret-0123456789abcdef0123456789abcdef",
    appOrigin: "https://balancia.example",
  }),
}));

const { mintUploadToken, openUploadToken, uploadUrl, UPLOAD_URL_TTL_SECONDS } =
  await import("./upload-token");

/**
 * The address a receipt is sent to. It is a capability, so the cases are what
 * somebody holding one would try: edit it, keep it past its time, point it at
 * another expense, or read what it says.
 */

const NOW = new Date("2026-12-15T12:00:00Z");

const principal: Principal = {
  kind: "grant",
  credentialId: "11111111-1111-4111-8111-111111111111",
  userId: "22222222-2222-4222-8222-222222222222",
  email: "ada@example.com",
  name: "Ada",
  scope: "write",
  groupId: null,
  label: "Claude",
  expiresAt: new Date("2030-01-01T00:00:00Z"),
};

const target = {
  groupId: "33333333-3333-4333-8333-333333333333",
  expenseId: "44444444-4444-4444-8444-444444444444",
  fileName: "hornbach-2026-12-04.pdf",
};

describe("the upload address", () => {
  it("opens to the credential, group, expense and file it was made for", () => {
    const { token } = mintUploadToken(principal, target, NOW);
    expect(openUploadToken(token, NOW)).toMatchObject({
      k: "grant",
      c: principal.credentialId,
      u: principal.userId,
      g: target.groupId,
      e: target.expenseId,
      f: target.fileName,
    });
  });

  it("is good for ten minutes and not a second longer", () => {
    const { token } = mintUploadToken(principal, target, NOW);
    const at = (seconds: number) =>
      openUploadToken(token, new Date(NOW.getTime() + seconds * 1000));
    expect(UPLOAD_URL_TTL_SECONDS).toBe(600);
    expect(at(599)).not.toBeNull();
    expect(at(600)).toBeNull();
  });

  it("is refused once any part of it has been edited", () => {
    const { token } = mintUploadToken(principal, target, NOW);
    const [body, tag] = token.split(".") as [string, string];

    const edited = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    edited.e = "55555555-5555-4555-8555-555555555555";
    const forged = Buffer.from(JSON.stringify(edited)).toString("base64url");
    expect(openUploadToken(`${forged}.${tag}`, NOW)).toBeNull();

    expect(openUploadToken(`${body}.${tag.slice(0, -2)}AA`, NOW)).toBeNull();
    expect(openUploadToken(`${body}.`, NOW)).toBeNull();
    expect(openUploadToken(body, NOW)).toBeNull();
    expect(openUploadToken("a.b.c", NOW)).toBeNull();
    expect(openUploadToken("", NOW)).toBeNull();
  });

  it("has one spelling only: the spare bits of the tag's last character change nothing", () => {
    const { token } = mintUploadToken(principal, target, NOW);
    const [body, tag] = token.split(".") as [string, string];
    const alphabet =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    // Flipping the lowest bit of the last character alters only bits the
    // decoder discards, so the bytes are the same.
    const last = alphabet.indexOf(tag.at(-1)!);
    const respelled = `${tag.slice(0, -1)}${alphabet[last ^ 1]}`;
    expect(Buffer.from(respelled, "base64url")).toEqual(
      Buffer.from(tag, "base64url"),
    );
    expect(openUploadToken(`${body}.${respelled}`, NOW)).toBeNull();
    expect(openUploadToken(token, NOW)).not.toBeNull();
  });

  it("gives every address its own nonce, so each can be used once", () => {
    const first = mintUploadToken(principal, target, NOW).payload.n;
    const second = mintUploadToken(principal, target, NOW).payload.n;
    expect(first).not.toBe(second);
  });

  it("is served from this instance's own origin", () => {
    const { token } = mintUploadToken(principal, target, NOW);
    expect(uploadUrl(token)).toBe(
      `https://balancia.example/mcp/upload/${token}`,
    );
  });
});
