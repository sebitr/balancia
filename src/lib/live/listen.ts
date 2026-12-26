import { livePath } from "./live-path";

/**
 * Hearing how many changes a page does not show, for as long as it is looked
 * at.
 *
 * `EventSource` for the transport, and nothing of its reconnecting: it tries
 * again every few seconds for ever, and gives up for good on a refusal. Here
 * every failure waits longer than the one before, up to five minutes, because
 * a server that cannot give this page a stream is otherwise working and has
 * better things to do. Nothing is reported either way. The page behaves as it
 * did before there was a stream, which is not an error.
 */

/** Tapping through screens opens nothing; stopping on one does. */
const SETTLE_MS = 1_000;
/** The server says something at once, or something is holding it back. */
const FIRST_WORD_MS = 20_000;
/** Two beats of the server's (`LiveTiming.beatMs`) and some slack. */
const SILENCE_MS = 60_000;
/** A stream that lasted this long worked, however it ended. */
const WORKED_MS = 60_000;
const FIRST_GAP_MS = 2_000;
const MAX_GAP_MS = 5 * 60_000;

/*
 * Kept for the tab and not for the screen: every navigation mounts a new
 * listener, and a server that refuses would hear from each of them.
 */
let failures = 0;
let notBefore = 0;

/** A fresh start: the network came back, or a test begins. */
export function forgetFailures(): void {
  failures = 0;
  notBefore = 0;
}

export function listenToGroup({
  groupId,
  mark,
  onCount,
}: {
  readonly groupId: string;
  /** What the page was rendered from; see `readGroupMark`. */
  readonly mark: string;
  readonly onCount: (count: number) => void;
}): () => void {
  if (typeof EventSource === "undefined") return () => {};

  let source: EventSource | null = null;
  let openedAt = 0;
  let opening: ReturnType<typeof setTimeout> | undefined;
  let watchdog: ReturnType<typeof setTimeout> | undefined;

  const letGo = () => {
    clearTimeout(opening);
    clearTimeout(watchdog);
    opening = undefined;
    source?.close();
    source = null;
  };

  const lose = () => {
    letGo();
    if (Date.now() - openedAt >= WORKED_MS) {
      // Its time was up, or the server restarted. Spread over a few seconds,
      // since every page it had open is about to do the same.
      failures = 0;
      notBefore = Date.now() + 1_000 + Math.random() * 4_000;
    } else {
      const gap = Math.min(MAX_GAP_MS, FIRST_GAP_MS * 2 ** failures);
      failures += 1;
      notBefore = Date.now() + gap * (0.75 + Math.random() * 0.25);
    }
    arrange();
  };

  const expectWord = (withinMs: number) => {
    clearTimeout(watchdog);
    watchdog = setTimeout(lose, withinMs);
  };

  const open = () => {
    opening = undefined;
    openedAt = Date.now();
    source = new EventSource(livePath(groupId, mark));
    source.onmessage = ({ data }) => {
      expectWord(SILENCE_MS);
      if (/^\d{1,9}$/.test(String(data))) onCount(Number(data));
    };
    source.onerror = lose;
    expectWord(FIRST_WORD_MS);
  };

  /** Brings what is open in line with whether anybody is looking. */
  function arrange() {
    if (document.visibilityState !== "visible" || !navigator.onLine) {
      letGo();
    } else if (!source && opening === undefined) {
      opening = setTimeout(open, Math.max(SETTLE_MS, notBefore - Date.now()));
    }
  }

  const onOnline = () => {
    letGo();
    forgetFailures();
    arrange();
  };

  document.addEventListener("visibilitychange", arrange);
  window.addEventListener("offline", arrange);
  window.addEventListener("online", onOnline);
  // A page kept for the back button may hold no connection.
  window.addEventListener("pagehide", letGo);
  window.addEventListener("pageshow", arrange);
  arrange();

  return () => {
    document.removeEventListener("visibilitychange", arrange);
    window.removeEventListener("offline", arrange);
    window.removeEventListener("online", onOnline);
    window.removeEventListener("pagehide", letGo);
    window.removeEventListener("pageshow", arrange);
    letGo();
  };
}
