import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * What the offline page allows to run, which is not what other pages allow.
 *
 * Every other page is rendered for the request that asked for it, so its
 * scripts carry the nonce its policy names. `/offline` is one file written by
 * `next build`, and has to be: it is what the service worker keeps for when
 * there is no server. No nonce can be in it, and under `'strict-dynamic'` a
 * browser then refuses every script on the page. What was left was a heading
 * over nothing: no groups, and no language but English.
 *
 * A file that never changes can say exactly what is in it instead. The policy
 * lists the hash of each inline script, and `'self'` covers the chunks. An
 * inline script that is not in the file is still refused, as everywhere else.
 *
 * The hashes are read from the file the server answers with, not written down
 * by a build step, so the two cannot disagree. That holds while Next serves
 * the file as built: nothing may `revalidatePath("/", "layout")`, or give this
 * route a `revalidate`, without taking the hashes from what is rendered then.
 */

/** Where `next build` leaves the page, in a checkout and in the image alike. */
const OFFLINE_HTML = [".next", "server", "app", "offline.html"];

/** A CSP source for each inline script in a page, each one once. */
export function inlineScriptHashes(html: string): string[] {
  const hashes = new Set<string>();
  for (const [, attributes = "", source = ""] of html.matchAll(
    /<script\b([^>]*)>([\s\S]*?)<\/script>/gi,
  )) {
    if (/\ssrc\s*=/i.test(attributes)) continue;
    hashes.add(
      `'sha256-${createHash("sha256").update(source, "utf8").digest("base64")}'`,
    );
  }
  return [...hashes];
}

let sources: readonly string[] | null | undefined;

/**
 * `script-src` for the offline page, or null where there is no built file to
 * read, as under `next dev`. The caller then keeps the policy every other
 * page has.
 *
 * Read once: the file is part of the build this process is running.
 */
export function offlineScriptSources(): readonly string[] | null {
  if (sources === undefined) {
    try {
      const html = readFileSync(
        path.join(/* turbopackIgnore: true */ process.cwd(), ...OFFLINE_HTML),
        "utf8",
      );
      sources = ["'self'", ...inlineScriptHashes(html)];
    } catch {
      sources = null;
    }
  }
  return sources;
}
