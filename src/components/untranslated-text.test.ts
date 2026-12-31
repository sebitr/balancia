import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * No screen has words of its own: they come from `messages/`, so that a French
 * reader is shown French.
 *
 * The import screen's whole guide sat in its JSX in English, in every
 * language, and nothing noticed because the page around it was translated.
 */

/** Names, written the same in every language. */
const SAME_EVERYWHERE = new Set([
  "Balancia",
  "APP_URL",
  "Esc",
  "github.com/sebitr/balancia",
]);

/**
 * Drawn where there is no language to read: the page shown when everything
 * around it has failed, in English and French at once, and the picture a link
 * to the site is shared with.
 */
const NO_LANGUAGE = new Set([
  "app/global-error.tsx",
  "app/opengraph-image.tsx",
]);

const root = path.join(process.cwd(), "src");
const files = globSync("{components,app}/**/*.tsx", { cwd: root }).filter(
  (file) => !file.endsWith(".test.tsx") && !NO_LANGUAGE.has(file),
);

function wordsIn(file: string): string[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(path.join(root, file), "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxText(node)) {
      const text = node.text.replace(/&\w+;/g, " ").replace(/\s+/g, " ").trim();
      if (/\p{L}{2}/u.test(text) && !SAME_EVERYWHERE.has(text)) {
        const { line } = source.getLineAndCharacterOfPosition(node.getEnd());
        found.push(`${file}:${line + 1} ${text}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe("the words on a screen", () => {
  it("come from the message files, never from the JSX", () => {
    expect(files.length).toBeGreaterThan(100);
    expect(files.flatMap(wordsIn)).toEqual([]);
  });
});
