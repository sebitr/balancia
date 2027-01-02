import "server-only";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  AuthenticationRequiredError,
  AuthorizationError,
} from "@/lib/security/authorization";
import { getCurrentActor } from "@/lib/security/actor";
import { isIdempotencyKey } from "@/lib/idempotency";
import { consumeRateLimit, RateLimitedError } from "@/lib/security/rate-limit";
import { resolveApiToken } from "@/modules/api-tokens/service";
import {
  decideScope,
  refusalMessage,
  scopeSatisfies,
  TokenScopeError,
  type ApiRoute,
} from "@/modules/api-tokens/scope";
import { ProofOfWorkError } from "@/lib/security/proof-of-work";
import { PasswordError } from "@/modules/auth/passwords";
import { logger } from "@/lib/logger";
import { isUnsavableText } from "@/lib/db/errors";
import { AllocationError } from "@/modules/expenses/allocation";
import { OpenBalanceError } from "@/modules/balances/open-balance";
import { EditConflictError } from "@/modules/expenses/edit-conflict";
import { EntryReplacedError } from "@/modules/expenses/entry-replaced";
import { AuthError } from "@/modules/auth/service";
import { DuplicateRepaymentError } from "@/modules/settlements/service";
import { MergeError } from "@/modules/groups/merge";
import { JoinError } from "@/modules/join/service";
import { CurrencyConfigurationError } from "@/modules/currencies/conversion";
import {
  InvalidAmountError,
  serializeMoney,
  type Money,
} from "@/modules/currencies/money";
import type { ExpenseSummary } from "@/modules/expenses/service";
import type { SplitInput } from "@/modules/expenses/split";
import type { SettlementSummary } from "@/modules/settlements/service";
import type { ParticipantSummary } from "@/modules/groups/service";
import type { GroupOverview } from "@/modules/groups/overview";
import type { GroupPosition, HomeOverview } from "@/modules/balances/overview";
import type {
  Actor,
  AuthorizationCode,
  GroupAccess,
  UserActor,
} from "@/lib/security/authorization";
import type { ActivityEntry } from "@/modules/activity/service";
import type { PayoutHint } from "@/modules/payouts/hints";
import type {
  RecurringDetail,
  RecurringSummary,
} from "@/modules/recurring/service";
import type { NotificationEntry } from "@/modules/notifications/types";
import type { GroupStats } from "@/modules/groups/group-stats";
import type { MemberStats } from "@/modules/groups/member-stats";
import type {
  SettleUpTransfer,
  SettleUpView,
} from "@/modules/settlements/settle-up";

/**
 * The mobile API's wire format and error contract, in one place.
 *
 * The web app never needed these routes — Server Components read the domain
 * services directly and Server Actions write through them — but a native
 * client cannot speak the RSC protocol, whose action IDs change on every
 * build. These helpers let a thin `route.ts` expose the same service calls
 * over plain JSON without restating the house rules each time:
 *
 *  - Amounts cross as *strings* of minor units and rates as decimal strings,
 *    exactly as in `expenseInputSchema` and the group export — never as JSON
 *    numbers, which would round a large expense before it reached the money
 *    domain.
 *  - Calendar dates stay `YYYY-MM-DD` strings; instants are ISO 8601.
 *  - An authorization failure is a 404, indistinguishable from a group that
 *    does not exist, so group IDs are not probeable (same rule as the export
 *    route). A refusal given to somebody already in the group is the
 *    exception, and says what it is — see `IN_GROUP_STATUS`. Missing
 *    authentication is the one 401.
 *  - Everything is `Cache-Control: private, no-store`: each response is one
 *    person's financial data and must not sit in a shared cache.
 */

/**
 * The actor for one API request: a bearer key if one was presented, otherwise
 * whatever the cookies say.
 *
 * **Only here.** `getCurrentActor()` knows nothing about keys and never will,
 * so a Server Component and a Server Action cannot be reached with one. That
 * is not an accident of where the code sits: cookie-authenticated actions are
 * protected partly by the cookie/origin model — see the CSRF note in
 * `src/proxy.ts` — and widening that path to accept a header would buy nothing
 * and cost the guarantee. It is also what makes minting a key with a key
 * impossible, since the screen that mints them is Server Actions all the way
 * down.
 *
 * `route` and `method` are required, and typed as the route templates in
 * `API_ROUTES` rather than as strings. Every handler already writes both
 * literals for `trackRoute`, so this costs one line — and a handler that
 * forgets them, or invents a path nobody has decided about, does not compile.
 * That is the whole of how scope stays enforced centrally: there is no way to
 * ask this question without saying which route is asking.
 *
 * A pinned key is *not* checked here, because here is the wrong place: the
 * route template says whether a group is named, but the group id itself is in
 * the path, and re-parsing it would be a second source of truth about which
 * group a request is for. The pin travels on the actor as `tokenGroupId` and
 * is spent in `authorizeGroup`, beside the identical rule for guests. What
 * this function does refuse is a pinned key on a route that names *no* group —
 * `GET /api/groups` or the notification inbox — where there would be nothing
 * for the pin to be checked against and it would silently widen to everything.
 */
export async function apiActor(
  request: Request,
  route: ApiRoute,
  method: string,
  /**
   * The group the route names, when it names one. Read only on the cookie
   * path, to pick which of a browser's guest sessions answers — the one for
   * this group (see `getCurrentActor`). A key ignores it: its pin is checked
   * by `authorizeGroup` against the same id.
   */
  groupId?: string,
): Promise<Actor | null> {
  const bearer = bearerToken(request);
  if (bearer === null) return getCurrentActor(groupId);

  const decision = scopeForKeys(route, method);

  const token = await resolveApiToken(bearer);
  // Malformed, unknown, revoked, or an account since disabled. One answer for
  // all four: which of them it was is not something a caller holding a dead
  // key needs, and telling them apart would say whether a key had ever existed.
  if (!token) {
    throw new AuthenticationRequiredError("This API key is not valid.");
  }

  const limit = await consumeRateLimit("apiToken", token.tokenId);
  if (!limit.allowed) throw new RateLimitedError(limit.retryAfterSeconds);

  if (!scopeSatisfies(token.scope, decision.requires)) {
    throw new TokenScopeError(
      "This API key is read-only. Mint one with write access for this.",
    );
  }
  if (token.groupId !== null && !decision.pinnable) {
    throw new TokenScopeError(
      "This API key is pinned to one group, and this endpoint is not about a group.",
    );
  }

  return {
    kind: "user",
    userId: token.userId,
    email: token.email,
    name: token.name,
    viaApiToken: true,
    ...(token.groupId === null ? {} : { tokenGroupId: token.groupId }),
  };
}

/** What a key needs on this route, or the documented refusal. */
function scopeForKeys(route: ApiRoute, method: string) {
  const decision = decideScope(route, method);
  if (!decision.allowed) {
    throw new TokenScopeError(refusalMessage(decision.reason));
  }
  return decision;
}

/**
 * The refusal alone, for a route no key may reach that reads its cookies
 * itself: the live stream, which keeps them to ask again. Before the cookies,
 * as in `apiActor`, so that a request made with a key is answered as one
 * whatever session rides along on it.
 */
export function refuseKeys(
  request: Request,
  route: ApiRoute,
  method: string,
): void {
  if (bearerToken(request) !== null) scopeForKeys(route, method);
}

/**
 * The same resolution, narrowed to a signed-in user. Guests are not users, and
 * a key always belongs to one.
 */
export async function apiUser(
  request: Request,
  route: ApiRoute,
  method: string,
): Promise<UserActor | null> {
  const actor = await apiActor(request, route, method);
  return actor?.kind === "user" ? actor : null;
}

/**
 * Whatever followed `Bearer`, or null if the caller offered no bearer at all.
 *
 * Deliberately not validated here. Once somebody has written `Bearer` on a
 * request they are authenticating with a key, and a key that turns out to be
 * gibberish is refused **as a key** — never quietly downgraded to whatever
 * session cookie happens to be riding along on the same request. Sorting out
 * "is this the right shape" from "is this a real key" would only give a caller
 * a way to tell a typo from a revocation, which is not a distinction worth
 * handing out.
 *
 * Another scheme — a `Basic` header some proxy or client library adds of its
 * own accord — is not a bearer attempt and is ignored, so it cannot turn every
 * cookie-authenticated request into a 401.
 */
export function bearerToken(request: Request): string | null {
  const header = request.headers.get("Authorization")?.trim();
  if (!header) return null;
  // A bare `Bearer` with nothing after it matches, and yields "" — a bearer
  // attempt carrying no key, which is refused as one. The alternative reads
  // the same header two ways depending on whether a client's string
  // interpolation happened to produce an empty value.
  const match = /^Bearer(?:\s+(.*))?$/i.exec(header);
  return match ? (match[1]?.trim() ?? "") : null;
}

/** JSON response that no shared cache may keep. */
export function noStore(
  data: unknown,
  init: { status?: number; headers?: Record<string, string> } = {},
) {
  return NextResponse.json(data, {
    status: init.status ?? 200,
    headers: { ...init.headers, "Cache-Control": "private, no-store" },
  });
}

/**
 * The refusals a caller is meant to see, mapped to statuses; anything else is
 * logged (less a failed query's values; see `lib/error-for-log.ts`) and
 * reported as an anonymous 500. Mirrors the Server Action funnel in
 * `lib/actions.ts`, minus translation — this API answers in English and
 * leaves presentation to the client.
 */
export function mobileApiError(
  error: unknown,
  route: string,
  context: Record<string, unknown> = {},
): NextResponse {
  if (error instanceof RateLimitedError) {
    return NextResponse.json(
      { error: error.message },
      {
        status: 429,
        headers: {
          "Retry-After": String(error.retryAfterSeconds),
          "Cache-Control": "private, no-store",
        },
      },
    );
  }
  if (error instanceof AuthenticationRequiredError) {
    return noStore({ error: "Sign in to continue." }, { status: 401 });
  }
  if (error instanceof AuthorizationError) {
    const status = IN_GROUP_STATUS[error.code];
    return status === undefined
      ? noStore({ error: "Not found." }, { status: 404 })
      : noStore({ error: error.message, code: error.code }, { status });
  }
  // Not answered 404 either. A key that is read-only, or pinned, or pointed
  // at the account is being told something about itself,
  // and the holder needs it in order to mint a better one — see the note on
  // `TokenScopeError`. Nothing about the group is disclosed either way.
  if (error instanceof TokenScopeError) {
    return noStore({ error: error.message }, { status: 403 });
  }
  // A request to take a seat that is not this reader's to answer, or no
  // longer anybody's — see `REQUEST_STATUS`. Any other JoinError is a web
  // join flow's, which no route here reaches, and stays the logged 500.
  if (error instanceof JoinError) {
    const status = REQUEST_STATUS[error.code];
    if (status !== undefined) {
      return noStore({ error: error.message, code: error.code }, { status });
    }
  }
  // An edit made from a copy somebody has since changed. 409 with a code a
  // client can branch on without reading the sentence: the answer is to fetch
  // the entry again, show it, and let the person decide. See `ifMatchVersion`.
  if (error instanceof EditConflictError) {
    return noStore({ error: error.message, code: error.code }, { status: 409 });
  }
  // A queued repayment that looks already recorded: ask again without the
  // header to record it anyway.
  if (error instanceof DuplicateRepaymentError) {
    return noStore({ error: error.message, code: error.code }, { status: 409 });
  }
  // A restore of something that was replaced: both would count.
  if (error instanceof EntryReplacedError) {
    return noStore({ error: error.message, code: error.code }, { status: 409 });
  }
  // Two places that cannot be merged, or a merge no longer waiting or no
  // longer to be undone: what is asked for does not fit how things stand now.
  if (error instanceof MergeError) {
    return noStore({ error: error.message, code: error.code }, { status: 409 });
  }
  // Credential refusals carry deliberately non-enumerating messages, so they
  // are safe to pass through; see the note on SAFE_ERRORS in lib/actions.ts.
  if (error instanceof AuthError) {
    return noStore({ error: error.message }, { status: 401 });
  }
  if (
    error instanceof AllocationError ||
    error instanceof InvalidAmountError ||
    error instanceof CurrencyConfigurationError ||
    // Somebody who still owes or is owed cannot be removed, and a repayment
    // naming somebody removed may only settle what they left outstanding.
    // Both name the person and say what to do instead; a 404 could not.
    error instanceof OpenBalanceError ||
    // The password policy, and the proof of work an instance may ask a signup
    // for. Both are things the caller can fix and try again, and both carry a
    // sentence saying which — so 422 with the reason rather than the 500 an
    // unhandled error becomes.
    error instanceof PasswordError ||
    error instanceof ProofOfWorkError
  ) {
    return noStore({ error: error.message }, { status: 422 });
  }

  // The one database refusal that is the caller's to fix.
  if (isUnsavableText(error)) {
    return noStore(
      {
        error:
          "This text contains a character that cannot be saved. Remove it and try again.",
        code: "unsavableText",
      },
      { status: 400 },
    );
  }

  logger.error({ err: error, ...context }, `${route} failed`);
  return noStore({ error: "Unavailable." }, { status: 500 });
}

/**
 * The refusals given to somebody already in the group, and the status each
 * answers with instead of 404. The body is `{error, code}`: the English
 * sentence, and the code a client branches on.
 *
 * Every other `AuthorizationError` stays the anonymous 404, and two of them
 * must: the bare refusal an outsider gets (`noGroupAccess`) and "that item is
 * not in this group" (`notInGroup`) are what keep a group id or an entry id
 * from being probed. A code left out of this table falls to that 404 as well,
 * so a refusal added later discloses nothing until somebody decides it may —
 * `mobile.test.ts` finds every code the services throw and fails until each
 * one has been decided.
 *
 * Each of these is thrown only after `authorizeGroup` has let the caller in,
 * so its status tells them nothing they could not already read: that the
 * group exists, and what their role in it allows, come back on every group
 * read. The 404 cost the other way. A client told "Not found." about its own
 * group has every reason to think the group has gone — the web's own offline
 * queue did, and told somebody whose entry named a person removed while they
 * were offline that they had lost the group.
 */
const IN_GROUP_STATUS: Partial<Record<AuthorizationCode, 403 | 409 | 422>> = {
  // The request names somebody it may not: removed from the group, or never
  // in it. A made-up id and another group's participant get the same answer,
  // so nothing outside the group is disclosed. It is the same kind of refusal
  // as a bad split — the entry is fine but for who is on it, and a person has
  // to pick again — so it is the same 422.
  participantNotInGroup: 422,
  importParticipantUnknown: 422,
  // A person picked from the reader's other groups whom the reader shares no
  // open group with any more (`seatKnownPerson`). Says nothing about anybody:
  // a stale handle and a made-up one are the same 422.
  personNotKnown: 422,
  // The group's own state forbids it, whoever asks and however often: the
  // owner cannot be taken out of their own group, nor leave it while it is
  // theirs, a person who signs in has no use for a guest link, and an
  // archived group takes no changes until it is restored.
  ownerNotRemovable: 409,
  ownerCannotLeave: 409,
  participantHasAccount: 409,
  groupArchived: 409,
  // That account already has a seat here, or a request waiting for it.
  personAlreadyInGroup: 409,
  // A guest seat an owner already asked an account to take (board D2).
  seatAlreadyAsked: 409,
  // An entry with as many comments as it can hold.
  tooManyComments: 409,
  // Somebody may do this, and it is not the caller: an owner-only action asked
  // for by a member or a guest, another person's own name and address, an
  // instance setting.
  noPermission: 403,
  notYourAccount: 403,
  notYourComment: 403,
  adminRequired: 403,
};

/**
 * The refusals of a request to take a seat (`modules/join/requests.ts`), and
 * the status each answers with. The body is `{error, code}`, as above.
 *
 * `requestGone` is one answer for four facts: the request was answered,
 * withdrawn, made for another account, or never minted. The service cannot
 * tell the third from the fourth on purpose — the row is looked up with the
 * reader's account in the predicate — so the answer must not either, or a
 * request id would say whether it was somebody else's. 410 rather than the
 * anonymous 404, because that 404 is what tells a client a *group* is out of
 * reach, and a stale card is no reason to drop one. `mobile.test.ts` reads
 * the service for every code it throws and fails until each is placed here.
 */
const REQUEST_STATUS: Readonly<Record<string, 410>> = {
  requestGone: 410,
};

/** 422 with the schema's own message — they are written as user-facing prose. */
export function invalidInput(error: z.ZodError): NextResponse {
  return noStore(
    { error: error.issues[0]?.message ?? "Check the request." },
    { status: 422 },
  );
}

/**
 * Body reader that treats malformed JSON as input, not as a crash: the caller
 * gets `undefined` and answers 400 instead of tripping the 500 funnel.
 */
export async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}

const uuidSchema = z.uuid();

/**
 * Path segments become SQL parameters, and PostgreSQL throws on a malformed
 * UUID before any row is consulted. Refusing here keeps garbage IDs on the
 * 404 path, where they belong, rather than the 500 one.
 */
export function isUuid(value: string): boolean {
  return uuidSchema.safeParse(value).success;
}

/**
 * The `Idempotency-Key` header, when the caller sent a usable one.
 *
 * A key makes a write safe to repeat: the second call answers with what the
 * first one created rather than creating a second. The browser's offline
 * outbox mints one per queued entry and replays under it, and a native client
 * with a queue of its own should do the same.
 *
 * A UUID is required rather than any opaque token, and a malformed header is
 * ignored rather than refused. Both follow from what the key is for: it is a
 * safety net, and a client that sends a key this route cannot store is better
 * served by its write landing once than by a 400 it will retry forever. The
 * length ceiling is the only thing standing between a header and an unbounded
 * unique index, and a UUID gives it for free.
 */
export function idempotencyKey(request: Request): string | undefined {
  const header = request.headers.get("Idempotency-Key")?.trim();
  return isIdempotencyKey(header) ? header : undefined;
}

/** As many replaced edits as one queued edit may name. */
const SUPERSEDES_LIMIT = 20;

/**
 * The keys of the queued edits this one replaces, off `Balancia-Supersedes`:
 * a comma-separated list, anything that is not a key left out. See
 * `updateExpense`.
 */
export function supersededKeys(request: Request): string[] {
  const header = request.headers.get("Balancia-Supersedes") ?? "";
  return header
    .split(",")
    .map((key) => key.trim())
    .filter((key) => isIdempotencyKey(key))
    .slice(-SUPERSEDES_LIMIT);
}

/**
 * Whether a repayment should be held back if one like it is already recorded —
 * what an offline queue asks, since its author could not see the group. See
 * `DuplicateRepaymentError`.
 */
export function refusesDuplicate(request: Request): boolean {
  return request.headers.get("Balancia-Refuse-Duplicate") === "true";
}

/**
 * An entry's version as an `ETag`: the opaque token, quoted.
 *
 * Sent on the single-entry reads so a client can hand it straight back as
 * `If-Match`. The same token is also in the body as `version`, for a client
 * that keeps the entry and not the response it came in.
 */
export function versionTag(version: string): string {
  return `"${version}"`;
}

/**
 * The version an edit says it was made from, off `If-Match`.
 *
 * Optional, and the default is the old behaviour: no header, or `*`, and the
 * edit applies whatever has happened since — which is what every client built
 * before this existed still gets. A client that sends one gets the check, and
 * a 409 when somebody else changed the entry first.
 *
 * `W/` is taken off rather than refused. RFC 9110 has `If-Match` compare
 * strongly, but a proxy that compresses the response — nginx does, by default
 * — marks the ETag weak on the way out, and a self-hosted instance behind one
 * would then refuse every edit its own client made. The token is ours and
 * compared exactly either way.
 *
 * Anything that is not one of our tokens is passed through as it is, and fails
 * to match: a precondition the caller asked for is never quietly dropped.
 * Several tags in one header are not something any of our clients sends, and
 * are treated the same way.
 */
export function ifMatchVersion(request: Request): string | undefined {
  const header = request.headers.get("If-Match")?.trim();
  if (!header || header === "*") return undefined;
  const tag = header.startsWith("W/") ? header.slice(2) : header;
  return tag.length >= 2 && tag.startsWith('"') && tag.endsWith('"')
    ? tag.slice(1, -1)
    : tag;
}

function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

function minor(value: bigint): string {
  return value.toString();
}

function minorOrNull(value: bigint | null): string | null {
  return value === null ? null : value.toString();
}

/** `GroupAccess` as the client sees it: the group, who I am in it, my powers. */
export function serializeAccess(access: GroupAccess) {
  return {
    group: {
      id: access.group.id,
      name: access.group.name,
      currencyMode: access.group.currencyMode,
      baseCurrency: access.group.baseCurrency,
      timezone: access.group.timezone,
      archivedAt: iso(access.group.archivedAt),
    },
    role: access.role,
    participantId: access.participantId,
    permissions: access.permissions,
  };
}

/**
 * One person in the group, as this reader may see them.
 *
 * A guest reads less than a member does. An invitation link is a bearer
 * credential that gets forwarded, and two things on a participant row are no
 * business of whoever it was forwarded to: the email address — which for the
 * owner is the address they sign in with, copied onto their row when the group
 * was made — and the id of the account behind a name. So a guest's copy
 * carries neither. The keys are absent rather than null, and `hasAccount`
 * answers the one question the id was read for: whether this is somebody who
 * signs in, or a name somebody typed.
 *
 * A signed-in reader gets the row exactly as before, which is the shape the
 * native client decodes, and beside it the two marks the People screen draws:
 * a request waiting, and payout details that would be lost.
 */
export function serializeParticipant(
  participant: ParticipantSummary,
  reader: Pick<GroupAccess, "actor">,
  /** The places with payout details saved, from `seatsWithPayoutsFor`. */
  payouts: ReadonlySet<string>,
) {
  const rest = {
    role: participant.role,
    createdAt: participant.createdAt.toISOString(),
    hasActiveInvitation: participant.hasActiveInvitation,
    invitationCreatedAt: iso(participant.invitationCreatedAt),
    invitationExpiresAt: iso(participant.invitationExpiresAt),
    invitationLastUsedAt: iso(participant.invitationLastUsedAt),
  };

  if (reader.actor.kind === "guest") {
    return {
      id: participant.id,
      displayName: participant.displayName,
      hasAccount: participant.userId !== null,
      ...rest,
    };
  }

  return {
    id: participant.id,
    displayName: participant.displayName,
    email: participant.email,
    userId: participant.userId,
    ...rest,
    // An account has been asked to take this place and has not answered yet.
    awaitingAnswer: participant.awaitingAnswer,
    // That they are saved, never what they say: ending a guest's access
    // deletes them, and whoever can do that is asked first.
    savedPayouts: payouts.has(participant.id),
  };
}

export function serializeActivity(entry: ActivityEntry) {
  return {
    id: entry.id,
    action: entry.action,
    entityType: entry.entityType,
    // The copy's own id, on the group it was made from: another group, which
    // most of the people reading this one were never in.
    entityId: entry.action === "group.copied" ? null : entry.entityId,
    metadata: entry.metadata,
    actorLabel: entry.actorLabel,
    actorType: entry.actorType,
    actorParticipantId: entry.actorParticipantId,
    // True when an AI assistant made the change through `/mcp`. Additive: a
    // client that does not know it ignores it.
    viaAssistant: entry.viaAssistant === true,
    createdAt: entry.createdAt.toISOString(),
  };
}

export function serializeRecurring(template: RecurringSummary) {
  return {
    id: template.id,
    direction: template.direction,
    description: template.description,
    category: template.category,
    subcategory: template.subcategory,
    amount: minor(template.amount),
    currency: template.currency,
    frequency: template.frequency,
    interval: template.interval,
    weekday: template.weekday,
    dayOfMonth: template.dayOfMonth,
    monthOfYear: template.monthOfYear,
    startDate: template.startDate,
    endDate: template.endDate,
    nextRunAt: iso(template.nextRunAt),
    lastRunAt: iso(template.lastRunAt),
    pausedAt: iso(template.pausedAt),
    timezone: template.timezone,
    generatedCount: template.generatedCount,
    stoppedBy: template.stoppedBy,
  };
}

/**
 * One template with everything an edit sends back: the body `PUT` takes, as
 * it stands, plus where an edit may start. `startDate` is the date the rule
 * runs from now — after an edit, the day that edit started it again.
 */
export function serializeRecurringDetail(template: RecurringDetail) {
  return {
    id: template.id,
    direction: template.direction,
    description: template.description,
    notes: template.notes,
    category: template.category,
    subcategory: template.subcategory,
    amount: minor(template.amount),
    currency: template.currency,
    exchangeRate: template.exchangeRate,
    payers: template.payers,
    splitMethod: template.splitMethod,
    splitEntries: template.splitEntries,
    frequency: template.frequency,
    interval: template.interval,
    weekday: template.weekday,
    weekOfMonth:
      template.weekOfMonth === null ? null : String(template.weekOfMonth),
    dayOfMonth: template.dayOfMonth,
    monthOfYear: template.monthOfYear,
    startDate: template.startDate,
    endDate: template.endDate,
    count: template.occurrenceCount,
    pausedAt: iso(template.pausedAt),
    timezone: template.timezone,
    generatedCount: template.generatedCount,
    editFrom: template.edit.from,
    editEarliest: template.edit.earliest,
  };
}

export function serializeNotification(entry: NotificationEntry) {
  return {
    id: entry.id,
    groupId: entry.groupId,
    type: entry.type,
    category: entry.category,
    entityType: entry.entityType,
    entityId: entry.entityId,
    actorLabel: entry.actorLabel,
    payload: entry.payload,
    createdAt: entry.createdAt.toISOString(),
    readAt: iso(entry.readAt),
  };
}

export function serializeExpense(expense: ExpenseSummary) {
  return {
    id: expense.id,
    direction: expense.direction,
    description: expense.description,
    notes: expense.notes,
    category: expense.category,
    subcategory: expense.subcategory,
    amount: minor(expense.amount),
    currency: expense.currency,
    convertedAmount: minorOrNull(expense.convertedAmount),
    convertedCurrency: expense.convertedCurrency,
    exchangeRate: expense.exchangeRate,
    splitMethod: expense.splitMethod,
    expenseDate: expense.expenseDate,
    createdAt: expense.createdAt.toISOString(),
    attachmentCount: expense.attachmentCount,
    recurringExpenseId: expense.recurringExpenseId,
    payers: expense.payers.map((payer) => ({
      participantId: payer.participantId,
      displayName: payer.displayName,
      amount: minor(payer.amount),
      convertedAmount: minorOrNull(payer.convertedAmount),
    })),
    shares: expense.shares.map((share) => ({
      participantId: share.participantId,
      displayName: share.displayName,
      amount: minor(share.amount),
      convertedAmount: minorOrNull(share.convertedAmount),
    })),
  };
}

/** The raw split inputs, so an edit screen reopens at what was typed. */
export function serializeSplitInput(splitInput: SplitInput | null) {
  if (!splitInput) return null;
  return {
    method: splitInput.method,
    entries: splitInput.entries.map((entry) => ({
      participantId: entry.participantId,
      value: entry.value ?? null,
    })),
  };
}

export function serializeSettlement(settlement: SettlementSummary) {
  return {
    id: settlement.id,
    fromParticipantId: settlement.fromParticipantId,
    fromName: settlement.fromName,
    toParticipantId: settlement.toParticipantId,
    toName: settlement.toName,
    amount: minor(settlement.amount),
    currency: settlement.currency,
    convertedAmount: minorOrNull(settlement.convertedAmount),
    convertedCurrency: settlement.convertedCurrency,
    exchangeRate: settlement.exchangeRate,
    settledOn: settlement.settledOn,
    notes: settlement.notes,
    createdAt: settlement.createdAt.toISOString(),
    // Paid between two places since merged into one: the same person at
    // both ends, changing nobody's balance. See docs/mobile-api.md.
    betweenOwnPlaces: settlement.betweenOwnPlaces,
  };
}

export function serializeGroupOverview(overview: GroupOverview) {
  return {
    participantCount: overview.participantCount,
    expenseCount: overview.expenseCount,
    span: overview.span,
    lastOpenedAt: iso(overview.lastOpenedAt),
    positions: overview.positions.map((position) => ({
      currency: position.currency,
      amount: minor(position.amount),
      counterparties: position.counterparties.map((counterparty) => ({
        participantId: counterparty.participantId,
        name: counterparty.name,
        amount: minor(counterparty.amount),
      })),
      breakdown: {
        paid: minor(position.breakdown.paid),
        share: minor(position.breakdown.share),
        revenueReceived: minor(position.breakdown.revenueReceived),
        revenueCredited: minor(position.breakdown.revenueCredited),
        settlementsPaid: minor(position.breakdown.settlementsPaid),
        settlementsReceived: minor(position.breakdown.settlementsReceived),
        otherAdjustments: minor(position.breakdown.otherAdjustments),
      },
    })),
    spendingPeriods: overview.spendingPeriods.map((period) => ({
      key: period.key,
      stats: period.stats.map((stat) => ({
        currency: stat.currency,
        groupSpent: minor(stat.groupSpent),
        youPaid: minor(stat.youPaid),
        yourShare: minor(stat.yourShare),
      })),
    })),
    // Every currency with activity, each carrying its own balances and the
    // transfers that clear it. `rows` and `suggestions` below are the same
    // figures flattened across currencies, which is what the one-currency
    // screen reads; a group with two of them needs them kept apart, and
    // regrouping the flat lists on the client would mean the client deciding
    // an ordering the server has already decided.
    //
    // The count is also the rule for which of the two overviews a group gets:
    // more than one currency here and the screen collapses per currency.
    currencies: overview.currencies.map((entry) => ({
      currency: entry.currency,
      totalSpent: minor(entry.totalSpent),
      expenseCount: entry.expenseCount,
      position: minor(entry.position),
      members: entry.members.map((member) => ({
        participantId: member.participantId,
        name: member.name,
        currency: member.currency,
        amount: minor(member.amount),
        isSelf: member.isSelf,
      })),
      transfers: entry.transfers.map((transfer) => ({
        fromParticipantId: transfer.fromParticipantId,
        fromName: transfer.fromName,
        toParticipantId: transfer.toParticipantId,
        toName: transfer.toName,
        currency: transfer.currency,
        amount: minor(transfer.amount),
        fromIsSelf: transfer.fromIsSelf,
        toIsSelf: transfer.toIsSelf,
      })),
    })),
    rows: overview.rows.map((row) => ({
      participantId: row.participantId,
      name: row.name,
      currency: row.currency,
      amount: minor(row.amount),
      isSelf: row.isSelf,
    })),
    suggestions: overview.suggestions.map((suggestion) => ({
      fromParticipantId: suggestion.fromParticipantId,
      fromName: suggestion.fromName,
      toParticipantId: suggestion.toParticipantId,
      toName: suggestion.toName,
      currency: suggestion.currency,
      amount: minor(suggestion.amount),
      fromIsSelf: suggestion.fromIsSelf,
      toIsSelf: suggestion.toIsSelf,
    })),
  };
}

function serializeMoneyOrNull(value: Money | null) {
  return value ? serializeMoney(value) : null;
}

function serializeGroupPosition(position: GroupPosition) {
  return {
    group: {
      id: position.group.id,
      name: position.group.name,
      description: position.group.description,
      icon: position.group.icon,
      iconColor: position.group.iconColor,
      currencyMode: position.group.currencyMode,
      baseCurrency: position.group.baseCurrency,
      timezone: position.group.timezone,
      archivedAt: iso(position.group.archivedAt),
      role: position.group.role,
      participantCount: position.group.participantCount,
      participantId: position.group.participantId,
      lastActivityAt: position.group.lastActivityAt.toISOString(),
      memberNames: position.group.memberNames,
    },
    amounts: position.amounts.map(serializeMoney),
    net: serializeMoneyOrNull(position.net),
    owedTo: position.owedTo,
  };
}

export function serializeHomeOverview(overview: HomeOverview) {
  return {
    displayCurrency: overview.displayCurrency,
    netPosition: overview.netPosition
      ? {
          owedToYou: serializeMoney(overview.netPosition.owedToYou),
          youOwe: serializeMoney(overview.netPosition.youOwe),
          net: serializeMoney(overview.netPosition.net),
          owedGroupCount: overview.netPosition.owedGroupCount,
          owingGroupCount: overview.netPosition.owingGroupCount,
        }
      : null,
    currencyTotals: overview.currencyTotals.map((total) => ({
      currency: total.currency,
      owedToYou: serializeMoney(total.owedToYou),
      youOwe: serializeMoney(total.youOwe),
    })),
    ratesAsOf: overview.ratesAsOf,
    converted: overview.converted,
    groupCount: overview.groupCount,
    lastCleared: overview.lastCleared
      ? {
          at: overview.lastCleared.at.toISOString(),
          groupName: overview.lastCleared.groupName,
        }
      : null,
    buckets: {
      needsYou: overview.buckets.needsYou.map(serializeGroupPosition),
      youAreOwed: overview.buckets.youAreOwed.map(serializeGroupPosition),
      settled: overview.buckets.settled.map(serializeGroupPosition),
      archived: overview.buckets.archived.map(serializeGroupPosition),
    },
  };
}

/**
 * A group's statistics, whole.
 *
 * One payload for the whole screen, exactly as the web page reads it: three
 * windows, every currency and the all-time records come out of one call, so a
 * client's range switcher costs no round trip and cannot show two blocks read
 * at different instants.
 *
 * Percentages stay JSON numbers. They are ratios the server has already
 * rounded to the one decimal the screens print — not money, and nothing
 * downstream does arithmetic on them.
 */
export function serializeGroupStats(stats: GroupStats) {
  return {
    ranges: stats.ranges.map((range) => ({
      key: range.key,
      granularity: range.granularity,
      months: range.months,
      currencies: range.currencies.map((entry) => ({
        currency: entry.currency,
        totalSpent: minor(entry.totalSpent),
        netTotalSpent: minor(entry.netTotalSpent),
        entryCount: entry.entryCount,
        medianEntry: minor(entry.medianEntry),
        perPersonMonth: minor(entry.perPersonMonth),
        netPerPersonMonth: minor(entry.netPerPersonMonth),
        flows: {
          spent: minor(entry.flows.spent),
          spentCount: entry.flows.spentCount,
          revenue: minor(entry.flows.revenue),
          revenueCount: entry.flows.revenueCount,
          settled: minor(entry.flows.settled),
          settledCount: entry.flows.settledCount,
        },
        buckets: entry.buckets.map((bucket) => ({
          start: bucket.start,
          amount: minor(bucket.amount),
          entryCount: bucket.entryCount,
        })),
        bucketMean: minor(entry.bucketMean),
        trendPercent: entry.trendPercent,
        members: entry.members.map((member) => ({
          participantId: member.participantId,
          name: member.name,
          isSelf: member.isSelf,
          paid: minor(member.paid),
          share: minor(member.share),
          net: minor(member.net),
          open: minor(member.open),
        })),
        categories: entry.categories.map((slice) => ({
          category: slice.category,
          known: slice.known,
          amount: minor(slice.amount),
          percent: slice.percent,
          remainder: minor(slice.remainder),
          children: slice.children.map((child) => ({
            subcategory: child.subcategory,
            amount: minor(child.amount),
            percent: child.percent,
          })),
        })),
        topThreePercent: entry.topThreePercent,
        weekdays: entry.weekdays.map((day) => ({
          weekday: day.weekday,
          entryCount: day.entryCount,
          amount: minor(day.amount),
        })),
      })),
    })),
    records: stats.records.map((records) => ({
      currency: records.currency,
      biggestEntry: records.biggestEntry
        ? {
            description: records.biggestEntry.description,
            category: records.biggestEntry.category,
            subcategory: records.biggestEntry.subcategory,
            date: records.biggestEntry.date,
            amount: minor(records.biggestEntry.amount),
            paidBy: records.biggestEntry.paidBy,
          }
        : null,
      longestOpen: records.longestOpen,
      longestSquare: records.longestSquare,
      busiestWeek: records.busiestWeek
        ? {
            start: records.busiestWeek.start,
            entryCount: records.busiestWeek.entryCount,
            amount: minor(records.busiestWeek.amount),
          }
        : null,
      quietestMonth: records.quietestMonth
        ? {
            month: records.quietestMonth.month,
            entryCount: records.quietestMonth.entryCount,
            amount: minor(records.quietestMonth.amount),
          }
        : null,
    })),
    currencies: stats.currencies,
    firstEntry: stats.firstEntry,
    memberCount: stats.memberCount,
  };
}

/**
 * One member's statistics, whole — the same shape rule as the group's.
 *
 * The activity heatmap crosses in full rather than as a sparse map: it is
 * always `ACTIVITY_DAYS` long with the quiet days filled in, and a client that
 * had to fill them itself would be re-deciding where the window starts.
 */
export function serializeMemberStats(stats: MemberStats) {
  return {
    ranges: stats.ranges.map((range) => ({
      key: range.key,
      granularity: range.granularity,
      months: range.months,
      currencies: range.currencies.map((entry) => ({
        currency: entry.currency,
        paid: minor(entry.paid),
        share: minor(entry.share),
        entryCount: entry.entryCount,
        groupSpent: minor(entry.groupSpent),
        payerIndex: entry.payerIndex,
        sharePercent: entry.sharePercent,
        rank: entry.rank,
        evenPercent: entry.evenPercent,
        medianPercent: entry.medianPercent,
        members: entry.members.map((member) => ({
          participantId: member.participantId,
          name: member.name,
          percent: member.percent,
          isSubject: member.isSubject,
        })),
        buckets: entry.buckets.map((bucket) => ({
          start: bucket.start,
          paid: minor(bucket.paid),
          share: minor(bucket.share),
        })),
        categories: entry.categories.map((slice) => ({
          category: slice.category,
          amount: minor(slice.amount),
          percent: slice.percent,
        })),
        partners: entry.partners.map((partner) => ({
          participantId: partner.participantId,
          name: partner.name,
          entryCount: partner.entryCount,
          amount: minor(partner.amount),
        })),
        topPartnerPercent: entry.topPartnerPercent,
      })),
    })),
    activity: {
      days: stats.activity.days.map((day) => ({
        date: day.date,
        count: day.count,
        amounts: day.amounts.map((amount) => ({
          currency: amount.currency,
          amount: minor(amount.amount),
        })),
      })),
      longestRun: stats.activity.longestRun,
      currentRun: stats.activity.currentRun,
    },
    records: stats.records.map((records) => ({
      currency: records.currency,
      biggestBill: records.biggestBill
        ? {
            description: records.biggestBill.description,
            category: records.biggestBill.category,
            date: records.biggestBill.date,
            amount: minor(records.biggestBill.amount),
          }
        : null,
      longestDebt: records.longestDebt,
      fastestSettle: records.fastestSettle,
      quietestMonth: records.quietestMonth
        ? {
            month: records.quietestMonth.month,
            entryCount: records.quietestMonth.entryCount,
            amount: minor(records.quietestMonth.amount),
          }
        : null,
    })),
    firstEntry: stats.firstEntry,
    currencies: stats.currencies,
  };
}

/** One suggested transfer, as both settle-up blocks write it. */
function serializeTransfer(transfer: SettleUpTransfer) {
  return {
    fromParticipantId: transfer.fromParticipantId,
    fromName: transfer.fromName,
    toParticipantId: transfer.toParticipantId,
    toName: transfer.toName,
    currency: transfer.currency,
    amount: minor(transfer.amount),
    fromIsSelf: transfer.fromIsSelf,
    toIsSelf: transfer.toIsSelf,
  };
}

/**
 * The shortest set of transfers that clears the group.
 *
 * `yours` and `others` stay apart on the wire because the split is the
 * screen's whole point: one is a list of things the reader can do, the other
 * is there so the figures add up. `lastSettled` is only populated when nothing
 * is left to settle, and a client should read an empty list as "no room for
 * it" rather than "no repayments have ever happened".
 */
export function serializeSettleUp(
  view: SettleUpView,
  /**
   * How to pay each debt, when the caller has looked them up.
   *
   * Passed in rather than read here: this file serializes, and reaching into
   * the payouts tables from a serializer would put a second permission
   * decision somewhere nobody looks for one.
   */
  payoutHints: readonly PayoutHint[] = [],
) {
  return {
    currencies: view.currencies.map((entry) => ({
      currency: entry.currency,
      yours: entry.yours.map(serializeTransfer),
      others: entry.others.map(serializeTransfer),
    })),
    transferCount: view.transferCount,
    payoutHints: payoutHints.map((hint) => ({
      participantId: hint.participantId,
      currency: hint.currency,
      methods: hint.methods.map((entry) => ({
        method: entry.method,
        detail: entry.detail,
        // Per method, because a code is no longer only ever the bank's: Pix
        // and Swish each have one of their own. Added beside the pair below
        // rather than replacing it, so a client built against the old shape
        // keeps reading the leading code exactly where it always was.
        qr: entry.qr
          ? { standard: entry.qr.standard, payload: entry.qr.payload }
          : null,
        qrMissing: entry.qrMissing,
      })),
      qr: hint.qr
        ? { standard: hint.qr.standard, payload: hint.qr.payload }
        : null,
      qrMissing: hint.qrMissing,
    })),
    lastSettled: view.lastSettled.map((repayment) => ({
      id: repayment.id,
      fromName: repayment.fromName,
      toName: repayment.toName,
      amount: minor(repayment.amount),
      currency: repayment.currency,
      settledOn: repayment.settledOn,
      paymentMethod: repayment.paymentMethod,
    })),
  };
}
