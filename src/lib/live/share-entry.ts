import type { LiveEntryInput } from "@/modules/live/entry-shape";
import { randomKey } from "@/lib/offline/idb";
import { liveEntriesPath } from "./live-path";

/**
 * An open entry form telling the group about itself.
 *
 * It speaks once the typing pauses and never for a key: a half-typed amount is
 * wrong, and everybody would read it. After that it repeats itself, because
 * the server believes a form for a minute and no longer. That is what clears
 * away a phone that ran out of battery, which cannot say it has stopped.
 *
 * All of it is beside the point of the form. Nothing here is waited for,
 * nothing is reported, and an entry is saved the same whether or not anybody
 * heard about it first.
 */

/** Long enough to be a pause and not the reach for the next digit. */
const PAUSE_MS = 1_200;
/** Three words to the minute the server allows, so one may be lost. */
const REPEAT_MS = 20_000;
/** A form somebody walked away from is not somebody adding an expense. */
const IDLE_MS = 2 * 60_000;

type Part<S extends LiveEntryInput["state"]> = Omit<
  Extract<LiveEntryInput, { state: S }>,
  "id" | "seq"
>;
/** What a form can say while it is open. */
export type Speech = Part<"adding"> | Part<"editing">;
type Word = Speech | Part<"saved"> | Part<"ended">;

export interface EntryShare {
  /** Called on every change; a call is a sign of somebody typing. */
  tell(speech: Speech): void;
  /** The last word: closed, or saved as this entry. Nothing follows it. */
  end(saved?: Omit<Part<"saved">, "state">): void;
}

export function shareEntry(groupId: string): EntryShare {
  const id = randomKey();
  let seq = 0;
  let speech: Speech | null = null;
  let typedAt = 0;
  /** What the group was last told, as text; null when it knows of nothing. */
  let told: string | null = null;
  let over = false;
  let pause: ReturnType<typeof setTimeout> | undefined;

  const say = (word: Word): Promise<void> => {
    seq += 1;
    told = word.state === "ended" ? null : JSON.stringify(word);
    // `keepalive`, so that the word sent while the page goes away arrives.
    return fetch(liveEntriesPath(groupId), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...word, id, seq }),
      keepalive: true,
    }).then(
      ({ status }) => {
        // Not in this group, or not on this server. Too often is only for now.
        if (status >= 400 && status < 500 && status !== 429) quit();
      },
      () => {},
    );
  };

  const speak = () => {
    clearTimeout(pause);
    pause = undefined;
    if (speech && document.visibilityState === "visible") void say(speech);
  };

  const takeBack = () => {
    clearTimeout(pause);
    pause = undefined;
    if (told !== null) void say({ state: "ended" });
  };

  const repeat = setInterval(() => {
    if (told === null || pause !== undefined) return;
    if (Date.now() - typedAt >= IDLE_MS) takeBack();
    else speak();
  }, REPEAT_MS);

  const onVisibility = () => {
    if (document.visibilityState !== "visible" || !speech) return;
    // Coming back to it is as good as a key.
    typedAt = Date.now();
    speak();
  };

  const quit = () => {
    over = true;
    clearTimeout(pause);
    clearInterval(repeat);
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("pagehide", takeBack);
    window.removeEventListener("pageshow", onVisibility);
  };

  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("pagehide", takeBack);
  // A page kept for the back button comes back with its form still in it.
  window.addEventListener("pageshow", onVisibility);

  return {
    tell(next) {
      if (over) return;
      speech = next;
      typedAt = Date.now();
      clearTimeout(pause);
      pause = undefined;
      if (told !== JSON.stringify(next)) pause = setTimeout(speak, PAUSE_MS);
    },
    end(saved) {
      if (over) return;
      quit();
      if (!saved) return takeBack();
      const last = { state: "saved", ...saved } as const;
      // What it was goes ahead of "saved", which alone would not say what.
      if (speech && told !== JSON.stringify(speech)) {
        void say(speech).then(() => say(last));
      } else void say(last);
    },
  };
}
