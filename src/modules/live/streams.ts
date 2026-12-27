import "server-only";
import { logger } from "@/lib/logger";
import { resolveHeldActor, type HeldCookies } from "@/lib/security/actor";
import { authorizeGroup, type GroupAccess } from "@/lib/security/authorization";
import { readLiveEntries } from "./entries";
import type { LiveEntry } from "./entry-shape";
import { NoticeListener } from "./listener";
import {
  countChangesSince,
  parseGroupMark,
  readerTag,
  type GroupMark,
} from "./mark";
import { readerIdOf, type GroupNotice } from "./notice";
import type { LiveState, LiveStream } from "./state";

/**
 * The open pages this process is keeping up to date.
 *
 * Each stream answers the same two questions, over and over: how many changes
 * by other people the page it belongs to does not show, and which entries other
 * people are adding or editing at this moment (`entries.ts`). It answers when
 * the stream opens, when PostgreSQL passes on that something happened in the
 * group, and on every beat. Always the whole answer and never what changed in
 * it, which is what makes the rest simple — the beat keeps proxies from
 * dropping a silent connection, checks that the reader may still be here, and
 * repairs whatever was missed while nobody was listening, all by asking again.
 * It is also why this works, some seconds later, behind a pooler that swallows
 * `LISTEN`.
 *
 * A screen that shows no figures of its own to fall behind, such as an open
 * form, has no mark and hears only of the entries.
 *
 * Nothing here is needed for anything else to work. See `docs/live-updates.md`.
 */

export interface LiveTiming {
  /** Below the minute after which most proxies drop a silent connection. */
  readonly beatMs: number;
  /** Several changes in a row are one question to the database. */
  readonly coalesceMs: number;
  /** After this the page asks again, from the start and with its cookies. */
  readonly lifetimeMs: number;
}

const TIMING: LiveTiming = {
  beatMs: 25_000,
  coalesceMs: 300,
  lifetimeMs: 15 * 60_000,
};

/**
 * A stream belongs to a page somebody is looking at, so ten is more windows
 * than one person watches. The process's own cap is for the database: every
 * stream asks it a few small questions per beat.
 */
export const LIVE_LIMITS = { perReader: 10, perProcess: 500 };

/** How long the listening connection outlives the last stream. */
const LINGER_MS = 60_000;

function live(): LiveState {
  if (globalThis.__balanciaLive) return globalThis.__balanciaLive;
  const streams = new Set<LiveStream>();
  const nudge = (concerns: (stream: LiveStream) => boolean) => {
    for (const stream of streams) if (concerns(stream)) stream.nudge();
  };
  globalThis.__balanciaLive = {
    streams,
    listener: new NoticeListener({
      notice: ({ groupId, actorId }: GroupNotice) =>
        nudge(
          (stream) => stream.groupId === groupId && stream.readerId !== actorId,
        ),
      listening: () => nudge(() => true),
    }),
    linger: null,
  };
  return globalThis.__balanciaLive;
}

export type OpenedStream =
  | { readonly ok: true; readonly body: ReadableStream<Uint8Array> }
  | { readonly ok: false; readonly reason: "badMark" | "tooMany" | "busy" };

/**
 * Opens a stream for whoever holds these cookies, or throws what
 * `authorizeGroup` throws.
 *
 * The cookies are kept for as long as the stream lives, because the question
 * "may they still read this group" is asked again every time something is
 * said, from the same start as a page asks it: the session, then the seat.
 */
export async function openLiveStream(input: {
  readonly groupId: string;
  /** Null for a screen that asks only who is adding or editing. */
  readonly mark: string | null;
  readonly held: HeldCookies;
  readonly signal?: AbortSignal;
  readonly timing?: LiveTiming;
  readonly limits?: typeof LIVE_LIMITS;
}): Promise<OpenedStream> {
  const { groupId, held, signal } = input;
  const timing = input.timing ?? TIMING;
  const limits = input.limits ?? LIVE_LIMITS;

  const mark = parseGroupMark(input.mark);
  if (!mark && input.mark !== null) return { ok: false, reason: "badMark" };

  const access = await accessOf(held, groupId);
  const readerId = readerIdOf(access.actor);
  // The page was somebody else's. It says nothing more until it is rendered
  // for whoever is here now, which a reload or the next screen does.
  if (mark && mark.reader !== readerTag(access))
    return { ok: false, reason: "badMark" };

  const state = live();
  if (
    globalThis.__balanciaLiveStopping ||
    state.streams.size >= limits.perProcess
  ) {
    return { ok: false, reason: "busy" };
  }
  let mine = 0;
  for (const stream of state.streams) {
    if (stream.readerId === readerId) mine += 1;
  }
  if (mine >= limits.perReader) return { ok: false, reason: "tooMany" };

  const stream = createStream({ groupId, readerId, held, mark, timing });
  // Before the first question and not after it, or a change between the two
  // would reach nobody.
  state.streams.add(stream);
  if (state.linger) clearTimeout(state.linger);
  state.linger = null;
  state.listener.start();

  signal?.addEventListener("abort", stream.close, { once: true });
  if (signal?.aborted) stream.close();
  try {
    await stream.answer(access);
  } catch (error) {
    stream.close();
    throw error;
  }
  return { ok: true, body: stream.body };
}

async function accessOf(
  held: HeldCookies,
  groupId: string,
): Promise<GroupAccess> {
  return authorizeGroup(await resolveHeldActor(held, groupId), groupId);
}

function createStream({
  groupId,
  readerId,
  held,
  mark,
  timing,
}: {
  groupId: string;
  readerId: string;
  held: HeldCookies;
  mark: GroupMark | null;
  timing: LiveTiming;
}) {
  const encoder = new TextEncoder();
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  let settling: NodeJS.Timeout | null = null;
  let asking = false;
  let askAgain = false;

  const close = () => {
    if (!controller) return;
    const ending = controller;
    controller = null;
    clearInterval(beat);
    clearTimeout(end);
    if (settling) clearTimeout(settling);
    forget(stream);
    try {
      ending.close();
    } catch {
      // The browser had already gone.
    }
  };

  const write = (message: string) => {
    controller?.enqueue(encoder.encode(message));
  };

  let saidEntries = false;
  const sayEntries = (entries: readonly LiveEntry[]) => {
    // Nobody adding anything is the ordinary state, and goes without saying
    // until it has been otherwise.
    if (entries.length === 0 && !saidEntries) return false;
    saidEntries = entries.length > 0;
    write(`event: entries\ndata: ${JSON.stringify(entries)}\n\n`);
    return true;
  };

  const answer = async (access: GroupAccess) => {
    const [count, entries] = await Promise.all([
      mark && countChangesSince(access, mark),
      readLiveEntries(access),
    ]);
    const said = sayEntries(entries);
    if (count !== null) write(`data: ${count}\n\n`);
    // Something has to be said on every beat, or a proxy hangs up, and the
    // page takes the silence for a stream that died.
    else if (!said) write("event: beat\ndata: -\n\n");
  };

  const ask = async () => {
    // One question at a time. A change that arrives meanwhile may have missed
    // the count being taken, so it is taken once more.
    askAgain = true;
    if (asking) return;
    asking = true;
    try {
      while (askAgain && controller) {
        askAgain = false;
        const access = await accessOf(held, groupId);
        // A session that ended can leave a guest's cookie behind it, and that
        // is somebody else reading: whose changes are "their own" is not the
        // same, and nor is the page.
        if (readerIdOf(access.actor) !== readerId) return close();
        await answer(access);
      }
    } catch (error) {
      // No longer allowed to read the group, or it could not be checked.
      // Either way nothing more is said, and the page asks again in a while.
      logger.debug({ err: error }, "A live stream ended");
      close();
    } finally {
      asking = false;
    }
  };

  const body = new ReadableStream<Uint8Array>({
    start: (opened) => {
      controller = opened;
    },
    cancel: () => close(),
  });

  // Neither may keep a process alive that has nothing else to do.
  const beat = setInterval(() => void ask(), timing.beatMs);
  beat.unref();
  const end = setTimeout(close, timing.lifetimeMs);
  end.unref();

  const stream = {
    groupId,
    readerId,
    body,
    answer,
    close,
    nudge: () => {
      settling ??= setTimeout(() => {
        settling = null;
        void ask();
      }, timing.coalesceMs);
    },
  };
  return stream;
}

/** Taken off the list; the last one out leaves the light on for a minute. */
function forget(stream: LiveStream): void {
  const state = live();
  state.streams.delete(stream);
  if (state.streams.size > 0 || state.linger) return;
  if (globalThis.__balanciaLiveStopping) return;
  // Moving between two screens of a group closes a stream and opens another.
  state.linger = setTimeout(() => {
    state.linger = null;
    void state.listener.stop();
  }, LINGER_MS);
  state.linger.unref();
}
