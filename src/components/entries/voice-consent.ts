/**
 * Whether the reader's voice may leave the device, and whether it has to.
 *
 * The receipt scanner reads frames on the device and says so. Dictation is not
 * the same shape: Chrome's recogniser is a web service by default — "your
 * audio is sent to a web service for recognition processing, so it won't work
 * offline" — so pressing the button ships a sentence spoken in somebody's
 * kitchen to their browser vendor. That is a thing to be asked about once,
 * not a thing to discover.
 *
 * Newer engines can transcribe on the device instead. Where they can, there
 * is nothing to ask: the audio never goes anywhere, so the reader is never
 * interrupted. The question exists only for the path that leaves.
 */

/**
 * The on-device half of the Web Speech API, which TypeScript's DOM library
 * does not describe. `available` answers for a set of languages; only
 * "available" means the model is on the device *now* — "downloadable" and
 * "downloading" both still mean the words would travel today.
 */
export interface LocalCapableRecognition {
  available?(options: {
    langs: string[];
    processLocally: boolean;
  }): Promise<string>;
}

/** Remembers a reader who has said they do not want asking again. */
const CONSENT_KEY = "balancia:voice-cloud-consent";

/**
 * localStorage throws rather than no-ops in some privacy modes, and a reader
 * who cannot store a preference should be asked again rather than refused.
 */
export function readCloudConsent(): boolean {
  try {
    return window.localStorage.getItem(CONSENT_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeCloudConsent(): void {
  try {
    window.localStorage.setItem(CONSENT_KEY, "1");
  } catch {
    // A consent we cannot persist still holds for this session.
  }
}

/** Test seam, and the way a reader could be given the question back. */
export function forgetCloudConsent(): void {
  try {
    window.localStorage.removeItem(CONSENT_KEY);
  } catch {
    // Nothing stored is nothing to clear.
  }
}

/**
 * Whether this browser is known to survive being asked.
 *
 * `available` comes with Chromium, but the service that answers it comes from
 * whoever built the browser. Where it was left out the method is still there
 * and looks whole; calling it makes the browser kill the page's process. That
 * is not an exception, so no `catch` sees it, and nothing the page can read
 * gives it away beforehand. Samsung Internet did this to every reader who
 * opened the add-entry form (#652).
 *
 * So the browser is asked who it is instead, and only Chrome is taken at its
 * word. This is a list of who may be asked, never of who may not: the next
 * browser with the same hole is one nobody has heard from yet. Being left off
 * costs a reader the consent question, once; being wrongly on it costs them
 * the tab.
 */
function answersSafely(): boolean {
  if (typeof navigator === "undefined") return false;
  const { userAgentData } = navigator as Navigator & {
    userAgentData?: { brands?: readonly { readonly brand: string }[] };
  };
  return (
    userAgentData?.brands?.some(({ brand }) => brand === "Google Chrome") ??
    false
  );
}

/**
 * Whether this engine can transcribe the language on the device right now.
 *
 * Anything other than a plain "available" is treated as no: a model that is
 * merely downloadable is one that has not been downloaded, and asking the
 * reader to wait for it is a different feature. `available` is absent on every
 * engine that predates on-device recognition, which is most of them.
 */
export async function canProcessLocally(
  Recognition: LocalCapableRecognition,
  lang: string,
): Promise<boolean> {
  if (!answersSafely()) return false;
  if (typeof Recognition.available !== "function") return false;
  try {
    const status = await Recognition.available({
      langs: [lang],
      processLocally: true,
    });
    return status === "available";
  } catch {
    // An engine that cannot answer is one we cannot promise anything about.
    return false;
  }
}
