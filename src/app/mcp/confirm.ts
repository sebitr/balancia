import "server-only";
import { createHash, createHmac, randomUUID } from "node:crypto";
import {
  CLIENT_CAPABILITIES_META_KEY,
  createRequestStateCodec,
  inputRequired,
  inputResponse,
  PROTOCOL_VERSION_META_KEY,
  type InputRequiredResult,
  type ServerContext,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { rateLimits } from "@/lib/db/schema";
import { getEnv } from "@/lib/env";
import type { Principal } from "@/modules/agent-access/principal";

/**
 * The person, not the model, says yes to each change.
 *
 * A connection that may write to every group can read text a member typed in
 * one group and be talked into a change in another — copying group B's
 * figures into an expense's notes in group A, say. Every step is one the
 * account may take, so no permission check refuses it, and the model cannot
 * reliably tell the instruction from the data it came in. What can tell them
 * apart is the person. So before an expense is added or changed, a repayment
 * recorded or an entry deleted, the server asks them directly, through the
 * client, with a message the *server* wrote from what it resolved: the group,
 * the amount, who paid, who shares, the date, and every piece of text another
 * member typed in quotation marks.
 *
 * ## How it travels
 *
 * On the 2026-07-28 revision a tool may answer `input_required`: a form-mode
 * elicitation for the client to show, and a `requestState` for it to send back
 * with the answer when it calls the tool again (the multi-round-trip flow).
 * Nothing is held on the server between the two calls — any replica answers
 * either — so the state carries what the server needs to know the second call
 * is the one the person was shown:
 *
 *  - It is sealed with the SDK's codec (`createRequestStateCodec`, HMAC-SHA256)
 *    under a key derived from `AUTH_SECRET`, as the consent form is
 *    (`consent-token.ts`). A state that has been edited is refused.
 *  - It is bound to the credential and the account that asked. Another
 *    connection, another key of the same person's included, cannot use it.
 *  - It names the tool, and holds a digest of the exact change resolved for the
 *    first call: group, people, amounts, currency, date, entry, every field. The
 *    second call is resolved again from scratch, and if what it resolves to is
 *    not what the person saw, they are asked again — the answer they gave was
 *    about something else.
 *  - Where the change is taking something away — an entry, a receipt — the
 *    digest holds the entry's version, and the state says which entry it was.
 *    A yes that comes back after an edit is refused and said to be, rather
 *    than turned into a new question (`PendingChange.entry`).
 *  - It lasts five minutes.
 *  - It works once. The specification says a TTL and a binding bound a replay
 *    window but do not make a state single-use, and that a server for which
 *    that matters must enforce it itself. A state's nonce is claimed in the
 *    database as the write is let through (`claimOnce`), so a retried call that
 *    carries the same answer is refused rather than written twice.
 *
 * The state authorizes nothing. The second call goes through `resolveGroup`,
 * the permission checks and the services exactly as the first did; all the
 * state can do is say that the person has seen *this* change.
 *
 * ## Without elicitation
 *
 * A client that has not said it can show a form — and every client of the 2025
 * revisions, which this stateless server cannot send a request to in the middle
 * of a call — gets what it got before this existed: the change is written, and
 * the client's own "allow this tool?" prompt is the confirmation. Whether that
 * should become stricter is the owner's decision, not this file's, and it is
 * made in exactly one place: `confirmationRoute`.
 */

/** The key the client answers under. */
const CONFIRM = "confirm";

/** How long a person has to answer, and a state lasts. */
export const CONFIRMATION_TTL_SECONDS = 5 * 60;

export const DECLINED = "Nothing was changed: the person declined.";

/**
 * What the person is asked to fill in: nothing. Accept, decline and cancel are
 * the answer; a field to tick as well would be the same question twice.
 */
const NOTHING_TO_FILL = { type: "object" as const, properties: {} };

/** How a change goes ahead. */
export type ConfirmationRoute =
  /** Ask the person through the client, and write only on their yes. */
  | "ask"
  /** Write without asking, as before elicitation existed. */
  | "write"
  /** Refuse: the change needs a person to say yes, and none can be asked. */
  | "refuse";

/**
 * Whether the client can show the person a form, on a request it can answer.
 *
 * Only the 2026-07-28 revision carries the client's capabilities on every
 * request, and only its `input_required` answer reaches a client of a server
 * that keeps no session. A 2025 client may have said it supports elicitation
 * when it connected, but that was a different request to a different server
 * instance, and `elicitation/create` would need a channel back to it that a
 * stateless server does not have.
 */
export function canAskThePerson(ctx: ServerContext): boolean {
  const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
  const version = envelope?.[PROTOCOL_VERSION_META_KEY];
  if (typeof version !== "string" || version < "2026-07-28") return false;
  const capabilities = envelope?.[CLIENT_CAPABILITIES_META_KEY] as
    { elicitation?: Record<string, unknown> } | undefined;
  const elicitation = capabilities?.elicitation;
  if (elicitation === undefined || elicitation === null) return false;
  // An empty object is form mode, for compatibility; otherwise form is named.
  return Object.keys(elicitation).length === 0 || "form" in elicitation;
}

/**
 * The policy: whether a change is asked about, written, or refused.
 *
 * Asked whenever the client can ask. Otherwise written, which is how every
 * change was made before this — deliberately unchanged, because tying an
 * unconfirmed write to one group, or refusing it, is the owner's call (see
 * `todo/now/mcp-confirm-writes.md`). A stricter rule is one line here, e.g.
 * `principal.groupId === null ? "refuse" : "write"` for "a connection to every
 * group writes only where a person can confirm".
 */
export function confirmationRoute(
  ctx: ServerContext,
  principal: Principal,
): ConfirmationRoute {
  void principal;
  return canAskThePerson(ctx) ? "ask" : "write";
}

/* ----------------------------- the state ----------------------------- */

const payloadSchema = z.object({
  /** The tool. */
  t: z.string(),
  /** A digest of the resolved change. */
  d: z.string(),
  /** A digest of which entry it is, apart from what it says. */
  s: z.string().optional(),
  /** The nonce a write claims. */
  n: z.uuid(),
  /** Expiry, seconds since the epoch: how long the claim must be kept. */
  x: z.number().int(),
});

export type ConfirmationPayload = z.infer<typeof payloadSchema>;

/** The codec's key: derived from `AUTH_SECRET`, for this one use. */
function key(): Uint8Array {
  return createHmac("sha256", getEnv().AUTH_SECRET)
    .update("balancia.mcp-confirmation.v1")
    .digest();
}

function codecFor(principal: Principal) {
  return createRequestStateCodec<ConfirmationPayload>({
    key: key(),
    ttlSeconds: CONFIRMATION_TTL_SECONDS,
    // Kept out of the readable payload: the codec stores only an HMAC tag.
    bind: () => `${principal.credentialId}\0${principal.userId}`,
  });
}

/** The fingerprint of a change: what the person is shown is what is written. */
export function digestOf(tool: string, change: unknown): string {
  return createHash("sha256")
    .update(
      JSON.stringify([tool, change], (_key, value: unknown) =>
        typeof value === "bigint" ? value.toString() : value,
      ),
    )
    .digest("base64url");
}

export async function sealConfirmation(
  principal: Principal,
  ctx: ServerContext,
  tool: string,
  digest: string,
  subject?: string,
): Promise<string> {
  return codecFor(principal).mint(
    {
      t: tool,
      d: digest,
      ...(subject === undefined ? {} : { s: subject }),
      n: randomUUID(),
      x: Math.floor(Date.now() / 1000) + CONFIRMATION_TTL_SECONDS,
    },
    ctx,
  );
}

export type Opened =
  | { readonly kind: "valid"; readonly payload: ConfirmationPayload }
  /** Out of time: worth asking again. */
  | { readonly kind: "expired" }
  /** Edited, malformed, or another credential's. */
  | { readonly kind: "invalid" };

export async function openConfirmation(
  principal: Principal,
  ctx: ServerContext,
  state: string,
): Promise<Opened> {
  let decoded: unknown;
  try {
    decoded = await codecFor(principal).verify(state, ctx);
  } catch (error) {
    return error instanceof Error && error.message === "expired"
      ? { kind: "expired" }
      : { kind: "invalid" };
  }
  const parsed = payloadSchema.safeParse(decoded);
  return parsed.success
    ? { kind: "valid", payload: parsed.data }
    : { kind: "invalid" };
}

/**
 * Marks a state's nonce used, or reports that it already was.
 *
 * A row in `rate_limits` rather than a table of its own: that table is already
 * a set of short-lived keys with a unique index and a sweep, which is all this
 * is. The window start is the state's expiry, so the worker's prune (rows a day
 * past their window) removes it a day after nobody could present it anyway.
 * The insert decides: two calls racing with one state cannot both claim it.
 */
export async function claimOnce(
  payload: Pick<ConfirmationPayload, "n" | "x">,
  kind = "mcpConfirmation",
): Promise<boolean> {
  const claimed = await getDb()
    .insert(rateLimits)
    .values({
      bucket: `${kind}:${payload.n}`,
      windowStart: new Date(payload.x * 1000),
      count: 1,
      updatedAt: new Date(),
    })
    .onConflictDoNothing({
      target: [rateLimits.bucket, rateLimits.windowStart],
    })
    .returning({ id: rateLimits.id });
  return claimed.length === 1;
}

/* ----------------------------- the question ----------------------------- */

/**
 * The answer a tool gives instead of writing: the question for the person.
 *
 * Thrown from inside a tool's body so that nothing after the question runs,
 * and caught by the funnel in `support.ts`, which returns it as it stands.
 */
export class AskThePerson extends Error {
  constructor(readonly result: InputRequiredResult) {
    super("The person has to confirm this change.");
    this.name = "AskThePerson";
  }
}

/** One change, as the server resolved it. */
export interface PendingChange {
  /** Everything the write depends on. Digested; never shown. */
  readonly change: unknown;
  /** What the person reads. Built only when they are asked. */
  readonly message: () => Promise<string> | string;
  /**
   * A refusal the write would end in anyway, checked before the person is
   * asked rather than after they said yes — the duplicate check, say. It runs
   * again, under its lock, when the change is written.
   */
  readonly beforeAsking?: () => Promise<void>;
  /**
   * For a change to something that exists and could be edited before the
   * answer comes back. `subject` says which entry, without its version — the
   * version belongs in `change` — and `changed` is what the tool answers when
   * the yes turns out to be for an earlier version of it.
   */
  readonly entry?: { readonly subject: unknown; readonly changed: string };
}

/** What `consider` decided about a change the person was, or will be, asked about. */
export type Verdict =
  | { readonly kind: "write" }
  | { readonly kind: "declined" }
  /** A yes for an entry that has been edited since. */
  | { readonly kind: "changed"; readonly message: string }
  /** Already used: the write happened, or is happening, under it. */
  | { readonly kind: "replayed" }
  | { readonly kind: "invalid" }
  | { readonly kind: "ask"; readonly result: InputRequiredResult };

/**
 * Decides what to do with a change, given the call that carries it.
 *
 * A call with no state, or with an answer to a different change, or with one
 * that ran out of time, is answered with the question. A call with this
 * change's state and the person's yes is let through, once. A no, or a cancel,
 * is a no. A state that fails its seal or belongs to another credential is
 * refused outright: that is somebody trying it on, and the person is not asked
 * about a change somebody else's state was minted for.
 */
export async function consider(
  tool: string,
  principal: Principal,
  ctx: ServerContext,
  pending: PendingChange,
): Promise<Verdict> {
  const digest = digestOf(tool, pending.change);
  const subject = pending.entry && digestOf(tool, pending.entry.subject);
  const state = ctx.mcpReq.requestState();

  if (typeof state === "string") {
    const opened = await openConfirmation(principal, ctx, state);
    if (opened.kind === "invalid") return { kind: "invalid" };
    if (opened.kind === "valid" && opened.payload.t === tool) {
      const same = opened.payload.d === digest;
      const answer = inputResponse(ctx.mcpReq.inputResponses, CONFIRM);
      const edited =
        !same && subject !== undefined && opened.payload.s === subject;
      if ((same || edited) && answer.kind === "elicit") {
        if (answer.action !== "accept") return { kind: "declined" };
        if (edited) {
          return { kind: "changed", message: pending.entry!.changed };
        }
        return (await claimOnce(opened.payload))
          ? { kind: "write" }
          : { kind: "replayed" };
      }
    }
  }

  await pending.beforeAsking?.();
  return {
    kind: "ask",
    result: inputRequired({
      inputRequests: {
        [CONFIRM]: inputRequired.elicit({
          mode: "form",
          message: await pending.message(),
          requestedSchema: NOTHING_TO_FILL,
        }),
      },
      requestState: await sealConfirmation(
        principal,
        ctx,
        tool,
        digest,
        subject,
      ),
    }),
  };
}

/* ----------------------------- the message ----------------------------- */

/**
 * Text another member typed, as the question shows it: quoted, cut, and on
 * one line, so it cannot pass for a line the server wrote.
 */
export function quoted(text: string, max = 80): string {
  const line = text.replace(/\s+/g, " ").trim();
  const cut = line.length > max ? `${line.slice(0, max)}…` : line;
  return `"${cut.replaceAll('"', "'")}"`;
}

/** The line every question ends with, because every one quotes somebody. */
export const QUOTED_TEXT_NOTE =
  "Text in quotation marks was typed by members of the group.";
