import "server-only";
import { createHash } from "node:crypto";
import { BALANCES_SCRIPT } from "./balances-view";
import { BRIDGE_SCRIPT } from "./bridge";
import { ENTRY_SCRIPT } from "./entry-view";
import { OVERVIEW_SCRIPT } from "./groups-overview-view";
import {
  BALANCES_MESSAGES,
  ENTRY_MESSAGES,
  FORMAT_SCRIPT,
  OVERVIEW_MESSAGES,
  viewMessages,
  type ViewMessages,
} from "./messages";
import { OVERVIEW_CSS, VIEW_CSS } from "./theme";

/**
 * A view as the host receives it: one HTML document, its style and its script
 * inline, built once when this module is first imported.
 *
 * The host frames it under a policy of its own (the specification's default
 * refuses every origin, and this server declares none). The document carries a
 * second one, stricter, which a host cannot loosen because both apply:
 * nothing may be fetched, connected to, framed or submitted, and the only
 * script and style that run are the two in this document, named by their
 * SHA-256. So even if member-typed text ever did become markup — the scripts
 * are written so it cannot — an `onerror` attribute or a `<script>` in it would
 * not run, and an `<img>` would load nothing.
 */

function sha256(text: string): string {
  return `'sha256-${createHash("sha256").update(text, "utf8").digest("base64")}'`;
}

function viewDocument(
  title: string,
  script: string,
  messages: ViewMessages,
  css = VIEW_CSS,
): string {
  // One function, so that nothing the view declares is a global another
  // script on the page could reach or replace. Its messages first, in every
  // shipped language, on one line: only the ones this view uses.
  // Indentation dropped, which no string in either script spans a line to
  // notice. That is all the minifying there is: no bundler, by choice.
  const code =
    `(function () {\n"use strict";\nvar MESSAGES = ${JSON.stringify(viewMessages(messages))};\n${FORMAT_SCRIPT}\n${BRIDGE_SCRIPT}\n${script}\n})();`
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "")
      .join("\n");
  if (/<\/script|<!--/i.test(code) || /<\/style/i.test(css)) {
    throw new Error("A view's script or style would end its own tag early.");
  }
  const policy = [
    "default-src 'none'",
    `script-src ${sha256(code)}`,
    `style-src ${sha256(css)}`,
    "img-src 'none'",
    "font-src 'none'",
    "connect-src 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");

  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta http-equiv="Content-Security-Policy" content="${policy}">`,
    `<title>${title}</title>`,
    `<style>${css}</style>`,
    "</head>",
    "<body>",
    '<main id="view" aria-live="polite"></main>',
    `<script>${code}</script>`,
    "</body>",
    "</html>",
  ].join("\n");
}

export const BALANCES_HTML = viewDocument(
  "Group balances",
  BALANCES_SCRIPT,
  BALANCES_MESSAGES,
);
export const ENTRY_HTML = viewDocument("Entry", ENTRY_SCRIPT, ENTRY_MESSAGES);
export const OVERVIEW_HTML = viewDocument(
  "Your groups",
  OVERVIEW_SCRIPT,
  OVERVIEW_MESSAGES,
  OVERVIEW_CSS,
);
