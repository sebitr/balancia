import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * A bottom sheet on a computer is a dialog, and says so.
 *
 * `SheetContent` takes `desk` to turn a bottom sheet into a centred dialog from
 * `lg` up (see `deskDialogClass`). A sheet without it stays a strip along the
 * foot of a 1440-pixel window, which is how the sheets were drawn before there
 * was a desk at all: stretched across the screen, with the grabber and the
 * swipe a finger on a touchscreen laptop would find, and nothing to say what
 * a computer should do with them.
 *
 * So every `<SheetContent` in `src/components` names a size, or is on the
 * list below with the reason it does not need one. The list is short on
 * purpose: a sheet that a computer never opens still gets a size, because the
 * next person to open it on one should not have to ask.
 *
 * Test fixtures are not checked. They render a sheet to test a component, not
 * to ship one.
 */

/** A `<SheetContent` that is not a dialog on a computer, and why not. */
const ALLOWED: { file: string; why: string }[] = [
  {
    file: "src/components/expenses/filter-sheet.tsx",
    why: "a computer gets the popover panel under the More filters button instead, with every group of filters in view (spec item 2)",
  },
];

const SIZES = ["sm", "md", "lg"];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    if (!entry.name.endsWith(".tsx")) return [];
    if (entry.name.includes(".test.")) return [];
    return [path];
  });
}

/**
 * Every `SheetContent` element in a file, and whether it names a `desk`.
 *
 * Read from the syntax tree rather than the text: a `desk` prop can sit on its
 * own line, come after a comment, or be spelled `desk={ENTRY_DESK}`, and a
 * pattern over the source misses one of those sooner or later.
 */
function sheetContents(
  file: string,
): { line: number; desk: ts.JsxAttribute | undefined }[] {
  const source = readFileSync(file, "utf8");
  const tree = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const found: { line: number; desk: ts.JsxAttribute | undefined }[] = [];
  const visit = (node: ts.Node) => {
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      node.tagName.getText(tree) === "SheetContent"
    ) {
      const desk = node.attributes.properties.find(
        (attribute): attribute is ts.JsxAttribute =>
          ts.isJsxAttribute(attribute) &&
          attribute.name.getText(tree) === "desk",
      );
      const line = tree.getLineAndCharacterOfPosition(node.getStart(tree)).line;
      found.push({ line: line + 1, desk });
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

const files = sourceFiles("src/components");

describe("bottom sheets on a computer", () => {
  it("every SheetContent names a desk size or is on the list with a reason", () => {
    const missing = files.flatMap((file) => {
      if (ALLOWED.some((entry) => entry.file === file)) return [];
      return sheetContents(file)
        .filter(({ desk }) => desk === undefined)
        .map(({ line }) => `${file}:${line}`);
    });
    expect(missing).toEqual([]);
  });

  it("names a size that exists", () => {
    const unknown = files.flatMap((file) =>
      sheetContents(file).flatMap(({ desk, line }) => {
        const value = desk?.initializer;
        // An expression such as `desk={ENTRY_DESK}` is checked where it is
        // defined, not here; a literal is checked here.
        if (value === undefined || !ts.isStringLiteral(value)) return [];
        return SIZES.includes(value.text)
          ? []
          : [`${file}:${line} "${value.text}"`];
      }),
    );
    expect(unknown).toEqual([]);
  });

  it("keeps the allow-list to files that still have a sheet without a desk", () => {
    const stale = ALLOWED.filter(
      ({ file }) => !sheetContents(file).some(({ desk }) => desk === undefined),
    ).map(({ file }) => file);
    expect(stale).toEqual([]);
  });

  it("gives every allow-list entry a reason", () => {
    for (const entry of ALLOWED) {
      expect(entry.why.length).toBeGreaterThan(20);
    }
  });
});
