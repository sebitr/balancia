import {
  getQueued,
  listQueued,
  markSent,
  recordAttempt,
  removeQueued,
  type QueuedEntry,
} from "./outbox";
import { belongsTo, type DeviceActor } from "./owner";
import { classifyAnswer, isDue, type ReplayVerdict } from "./replay";

/**
 * Sending what was typed offline, once there is somewhere to send it.
 *
 * The queue is drained through the same HTTP endpoints a native client writes
 * through — expenses and settlements, with their own schemas as the bodies —
 * rather than through the Server Actions the form calls when it is online. A
 * Server Action is addressed by an id that changes on every build, and an entry
 * queued before a deploy has to survive one; a URL does not move.
 *
 * Changes go one at a time, in the order they were typed. Four expenses from
 * one dinner are four writes against one group's balances, and sending them
 * together only invites the database to serialise them anyway — with the
 * entries in whatever order the requests happened to land.
 */

export interface FlushSummary {
  readonly written: number;
  readonly retrying: number;
  readonly blocked: number;
}

const NOTHING: FlushSummary = { written: 0, retrying: 0, blocked: 0 };

/** The request one queued change is, on the endpoint a native client uses. */
function requestFor(entry: QueuedEntry) {
  const group = `/api/groups/${entry.groupId}`;
  // The key is what makes any of these safe to send twice.
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "Idempotency-Key": entry.clientKey,
  };
  if (entry.kind === "edit") {
    headers["If-Match"] = `"${entry.baseVersion}"`;
    if (entry.supersedes.length > 0) {
      headers["Balancia-Supersedes"] = entry.supersedes.join(", ");
    }
    return {
      url: `${group}/expenses/${entry.expenseId}`,
      method: "PATCH",
      headers,
    };
  }
  if (entry.kind === "repayment") {
    // The person typed it without seeing the group, so somebody else may have
    // written the same payment down. Asked about until they say it is another.
    if (!entry.allowDuplicate) headers["Balancia-Refuse-Duplicate"] = "true";
    return { url: `${group}/settlements`, method: "POST", headers };
  }
  return { url: `${group}/expenses`, method: "POST", headers };
}

/**
 * One attempt at one change.
 *
 * A thrown `fetch` is a retry and not a failure: offline, DNS, a captive
 * portal, a server that closed the connection mid-request. None of those say
 * anything about whether the change is any good, and the last of them may
 * even have written it — which is exactly the case the idempotency key is
 * carried for. The next attempt sends the same key and the server answers with
 * what it already did.
 */
async function send(entry: QueuedEntry): Promise<ReplayVerdict> {
  const { url, method, headers } = requestFor(entry);
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers,
      // The session cookie is what authorizes this; it is a same-origin
      // request, but say so rather than rely on the default.
      credentials: "same-origin",
      // The route never redirects, so one is something in front of it sending
      // this request to a page of its own.
      redirect: "error",
      body: JSON.stringify(entry.payload),
    });
  } catch {
    return { kind: "retry" };
  }
  return classifyAnswer(
    response.status,
    await jsonBody(response),
    entry.kind ?? "expense",
  );
}

/**
 * What the answer says, when it says it in JSON.
 *
 * Never throws. A body that is not the API's — a proxy's error page, a captive
 * portal — is an answer that says nothing, and not a reason for the flush to
 * lose its place.
 */
async function jsonBody(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

/**
 * The flush under way, if there is one.
 *
 * Module-level, because the triggers overlap by nature: coming back online
 * fires `online`, and it usually fires alongside the tab becoming visible
 * again. Two concurrent drains would each read the same queue and send every
 * entry twice — which the idempotency key would survive, but there is no
 * reason to make it do that work.
 */
let running = false;

/**
 * Whether somebody asked for a flush while one was under way. The queue it is
 * working from was read before then, so a change queued or released since
 * would otherwise wait for the next reconnect.
 */
let again = false;

/**
 * Drains the reader's own part of the queue, and answers with what happened.
 *
 * Only entries typed by `actor` are sent. The request carries whatever session
 * cookie this browser holds, so an entry sent on anybody else's behalf would
 * be written as theirs — the second person to sign in on a shared phone
 * posting the first one's dinner. Anybody else's entries are not counted and
 * not touched: they wait, unchanged, for their author to come back or for a
 * sign-out to clear them.
 *
 * Never throws: a caller is a lifecycle event — a mount, an `online` event —
 * and there is nothing at either of those to catch. Anything that goes wrong
 * leaves the entry queued, which is the safe direction.
 */
export async function flushOutbox({
  actor,
  now = Date.now(),
}: {
  actor: DeviceActor;
  now?: number;
}): Promise<FlushSummary> {
  if (running) {
    again = true;
    return NOTHING;
  }
  running = true;
  try {
    let total = NOTHING;
    do {
      again = false;
      const round = await drain(actor, now);
      total = {
        written: total.written + round.written,
        retrying: round.retrying,
        blocked: round.blocked,
      };
    } while (again);
    return total;
  } finally {
    running = false;
  }
}

async function drain(actor: DeviceActor, now: number): Promise<FlushSummary> {
  const queued = await listQueued();
  let written = 0;
  let retrying = 0;
  let blocked = 0;

  for (const listed of queued) {
    if (!belongsTo(listed.owner, actor)) continue;
    // Read again: since the list was taken it may have been dropped, replaced
    // by a later edit, or sent by another tab.
    const entry = await getQueued(listed.clientKey);
    if (!entry) continue;

    if (entry.status === "blocked") {
      blocked += 1;
      continue;
    }
    if (!isDue(entry, now)) {
      retrying += 1;
      continue;
    }

    const sending = { ...entry, sentAt: now };
    await markSent(entry, now);
    const verdict = await send(sending);

    if (verdict.kind === "written") {
      await removeQueued(entry.clientKey);
      written += 1;
      continue;
    }

    await recordAttempt(sending, {
      status: verdict.kind === "blocked" ? "blocked" : "queued",
      blockedFor: verdict.kind === "blocked" ? verdict.reason : null,
      now,
    });

    if (verdict.kind === "blocked") {
      blocked += 1;
      continue;
    }

    // A retry means the server is not there. Working through the rest of the
    // queue would fail the same way and burn every entry's backoff doing it.
    retrying += 1;
    break;
  }

  return { written, retrying, blocked };
}
