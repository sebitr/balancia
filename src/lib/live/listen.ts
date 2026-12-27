import type { LiveEntry } from "@/modules/live/entry-shape";
import { livePath } from "./live-path";

/**
 * Hearing how many changes a page does not show, and who is adding or editing
 * an entry, for as long as it is looked at.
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
/**
 * A stream that still said something this long after it opened works: the
 * server's second beat came through, and not only its first words.
 */
const WORKED_MS = 40_000;
const FIRST_GAP_MS = 2_000;
const MAX_GAP_MS = 5 * 60_000;
/** The longest a new page waits for what an earlier one was refused. */
const NEW_PAGE_GAP_MS = 30_000;

/*
 * Kept for the tab and not for the screen: every navigation mounts a new
 * listener, and a server that refuses would hear from each of them. A new
 * page does get one try of its own before long, since what was refused may
 * have been the old one's mark: `EventSource` does not say why.
 */
let failures = 0;
let notBefore = 0;

/** A fresh start: the network came back, or a test begins. */
export function forgetFailures(): void {
  failures = 0;
  notBefore = 0;
}

/** Null for what no version of the server says. */
function parseEntries(data: unknown): LiveEntry[] | null {
  try {
    const entries: unknown = JSON.parse(String(data));
    if (!Array.isArray(entries)) return null;
    return entries.filter(
      (entry: Partial<LiveEntry> | null): entry is LiveEntry =>
        typeof entry?.id === "string" &&
        typeof entry.state === "string" &&
        typeof entry.who?.name === "string" &&
        typeof entry.ttl === "number",
    );
  } catch {
    return null;
  }
}

export function listenToGroup({
  groupId,
  mark,
  onCount,
  onEntries,
}: {
  readonly groupId: string;
  /**
   * What the page was rendered from; see `readGroupMark`. Null on a screen
   * that only asks who else is adding or editing, and is told no count.
   */
  readonly mark: string | null;
  readonly onCount?: (count: number) => void;
  /** Everybody else's open forms, all of them, each time any of it changes. */
  readonly onEntries?: (entries: readonly LiveEntry[]) => void;
}): () => void {
  if (typeof EventSource === "undefined") return () => {};

  let source: EventSource | null = null;
  let openedAt = 0;
  let worked = false;
  let opening: ReturnType<typeof setTimeout> | undefined;
  let watchdog: ReturnType<typeof setTimeout> | undefined;

  const letGo = () => {
    clearTimeout(opening);
    clearTimeout(watchdog);
    opening = undefined;
    source?.close();
    source = null;
  };

  /** Refused, or gone quiet, which is a failure at any age. */
  const fail = () => {
    letGo();
    const gap = Math.min(MAX_GAP_MS, FIRST_GAP_MS * 2 ** failures);
    failures += 1;
    notBefore = Date.now() + gap * (0.75 + Math.random() * 0.25);
    arrange();
  };

  const end = () => {
    if (!worked) return fail();
    // Its time was up, or the server restarted. Spread over a few seconds,
    // since every page it had open is about to do the same.
    letGo();
    notBefore = Date.now() + 1_000 + Math.random() * 4_000;
    arrange();
  };

  const expectWord = (withinMs: number) => {
    clearTimeout(watchdog);
    watchdog = setTimeout(fail, withinMs);
  };

  const open = () => {
    opening = undefined;
    openedAt = Date.now();
    worked = false;
    source = new EventSource(livePath(groupId, mark));
    const heard = () => {
      expectWord(SILENCE_MS);
      if (Date.now() - openedAt >= WORKED_MS) {
        worked = true;
        failures = 0;
      }
    };
    source.onmessage = ({ data }) => {
      heard();
      if (/^\d{1,9}$/.test(String(data))) onCount?.(Number(data));
    };
    source.addEventListener("entries", ({ data }) => {
      heard();
      const entries = parseEntries(data);
      if (entries) onEntries?.(entries);
    });
    // Nothing to say, said so that the silence is not taken for a failure.
    source.addEventListener("beat", heard);
    source.onerror = end;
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
  notBefore = Math.min(notBefore, Date.now() + NEW_PAGE_GAP_MS);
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
