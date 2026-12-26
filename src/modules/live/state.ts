import type { NoticeListener } from "./listener";

/**
 * The streams this process holds, and letting go of them.
 *
 * Apart from `streams.ts` because the shutdown handler needs this half only:
 * it is loaded with the server, before any request, and has no use for the
 * cookies, the database and the rest of what opening a stream takes.
 *
 * On `globalThis` for the reason the pool is: Next.js compiles the
 * instrumentation hook and the routes into separate module graphs, and the
 * handler in the one has to find the streams opened by the other.
 */
export interface LiveStream {
  readonly groupId: string;
  readonly readerId: string;
  /** The group changed: ask, once the changes have settled. */
  nudge(): void;
  close(): void;
}

export interface LiveState {
  readonly streams: Set<LiveStream>;
  readonly listener: NoticeListener;
  linger: NodeJS.Timeout | null;
}

declare global {
  var __balanciaLive: LiveState | undefined;
  /** Apart from the state, which only the first stream makes. */
  var __balanciaLiveStopping: boolean | undefined;
}

/**
 * Ends every stream and the connection behind them, on shutdown and in tests.
 *
 * New ones are refused until it is done, and `forGood` in a process that is
 * going away: the server goes on answering while its jobs finish, and a page
 * let go would otherwise come straight back to it.
 */
export async function closeLiveStreams(
  options: { forGood?: boolean } = {},
): Promise<void> {
  globalThis.__balanciaLiveStopping = true;
  const state = globalThis.__balanciaLive;
  if (state) {
    if (state.linger) clearTimeout(state.linger);
    state.linger = null;
    for (const stream of [...state.streams]) stream.close();
    await state.listener.stop();
  }
  globalThis.__balanciaLiveStopping = options.forGood ?? false;
}
