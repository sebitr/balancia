import "server-only";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { getEnv } from "@/lib/env";
import type { Principal } from "@/modules/agent-access/principal";

/**
 * The address a file is sent to, when it is too large to be sent in a call.
 *
 * A tool call is a few hundred kilobytes at most and a model has to write out
 * every byte of what it sends, so a receipt PDF cannot travel in one. Instead
 * `balancia_attach_receipt` — after the person has said yes, where they can be
 * asked — returns an address, and the assistant sends the file there from
 * wherever it keeps it, as a plain multipart upload.
 *
 * The address is a capability, so it is held to what a capability should be:
 *
 *  - **Signed.** An HMAC under a key derived from `AUTH_SECRET`, for this use
 *    only. Nothing in it can be edited, and nothing else's tag fits it.
 *  - **For one expense, and one file name.** The group, the expense and the name
 *    were what the person was shown; the address carries them, so the upload
 *    cannot be pointed anywhere else.
 *  - **Bound to the credential that asked.** Presenting it looks that
 *    credential up again (`resolveLivePrincipal`): revoked since, or narrowed,
 *    and it opens nothing.
 *  - **Short.** Ten minutes.
 *  - **Once.** The nonce is claimed in the database as the upload starts
 *    (`claimOnce`), so a copy of the address in a log or a transcript is no
 *    use after the file it was for has been sent — or has failed, which burns
 *    it too, and the assistant asks again.
 *
 * It authorizes nothing the credential could not do: the upload route runs the
 * same `authorizeGroup` and the same service as every other receipt.
 */

export const UPLOAD_URL_TTL_SECONDS = 10 * 60;

const payloadSchema = z.object({
  /** The credential's kind. */
  k: z.enum(["grant", "key"]),
  /** The credential's id. */
  c: z.uuid(),
  /** The account. */
  u: z.uuid(),
  /** The group. */
  g: z.uuid(),
  /** The expense. */
  e: z.uuid(),
  /** The file's name, as the assistant gave it. Cut again by the service. */
  f: z.string().max(200),
  /** The nonce a use claims. */
  n: z.uuid(),
  /** Expiry, seconds since the epoch. */
  x: z.number().int(),
});

export type UploadPayload = z.infer<typeof payloadSchema>;

function key(): Buffer {
  return createHmac("sha256", getEnv().AUTH_SECRET)
    .update("balancia.mcp-upload.v1")
    .digest();
}

function tagOf(body: string): Buffer {
  return createHmac("sha256", key()).update(body).digest();
}

/** A token for one upload: `<payload>.<tag>`, both base64url. */
export function mintUploadToken(
  principal: Principal,
  target: { groupId: string; expenseId: string; fileName: string },
  now: Date = new Date(),
): { token: string; payload: UploadPayload } {
  const payload: UploadPayload = {
    k: principal.kind,
    c: principal.credentialId,
    u: principal.userId,
    g: target.groupId,
    e: target.expenseId,
    f: target.fileName.slice(0, 200),
    n: randomUUID(),
    x: Math.floor(now.getTime() / 1000) + UPLOAD_URL_TTL_SECONDS,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return {
    token: `${body}.${tagOf(body).toString("base64url")}`,
    payload,
  };
}

/** What a token says, or null if it was edited, is malformed or has expired. */
export function openUploadToken(
  token: string,
  now: Date = new Date(),
): UploadPayload | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, tag] = parts as [string, string];

  const given = Buffer.from(tag, "base64url");
  const expected = tagOf(body);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return null;
  }
  // One spelling of the tag only. The last character of a base64url string
  // carries spare bits that the decoder drops, so several spellings of a tag
  // decode to the same bytes; accepting them would make the token malleable.
  if (given.toString("base64url") !== tag) return null;

  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  const parsed = payloadSchema.safeParse(decoded);
  if (!parsed.success) return null;
  if (parsed.data.x <= Math.floor(now.getTime() / 1000)) return null;
  return parsed.data;
}

/** The address, on this instance's own origin. */
export function uploadUrl(token: string): string {
  return new URL(`/mcp/upload/${token}`, getEnv().appOrigin).href;
}
