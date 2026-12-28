import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { inlineScriptHashes } from "./offline-policy";

const hashOf = (source: string) =>
  `'sha256-${createHash("sha256").update(source, "utf8").digest("base64")}'`;

/**
 * A script left out of this list is a script the browser refuses, and one
 * refused inline script is enough to leave the offline page inert.
 */
describe("the offline page's inline scripts", () => {
  it("hashes to what a browser computes", () => {
    // The example in the CSP specification, so this is not only our own
    // arithmetic agreeing with itself.
    expect(
      inlineScriptHashes(`<script>alert('Hello, world.');</script>`),
    ).toEqual(["'sha256-qznLcsROx4GACP2dm0UCKCzCG+HiZ1guq6ZZDob/Tng='"]);
  });

  it("takes every inline script, whatever it holds and wherever it is", () => {
    const multiline = 'a();\n  b("é · 日本");\n';
    const html = `<html><head><script id="_R_">boot()</script></head><body>
      <script async="">${multiline}</script><p>x</p><script>last()</script></body></html>`;

    expect(inlineScriptHashes(html)).toEqual(
      ["boot()", multiline, "last()"].map(hashOf),
    );
  });

  it("leaves files to 'self', and lists a repeated script once", () => {
    expect(
      inlineScriptHashes(
        `<script src="/_next/static/chunks/a.js" async=""></script><script>a()</script><script>a()</script>`,
      ),
    ).toEqual([hashOf("a()")]);
  });
});
