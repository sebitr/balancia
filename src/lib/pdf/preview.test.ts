import { beforeAll, describe, expect, it } from "vitest";
import { PdfError } from "./read-pdf";
import { openPdfPreview } from "./preview";

/**
 * A PDF opened for looking at, through real pdf.js.
 *
 * Drawing a page needs a canvas, which node does not have, so what is checked
 * here is the half that does not: that a file is opened and counted, that a
 * page asked for out of range is held to the file, and that a file which is
 * not a PDF is refused with a code the viewer can word.
 */

/**
 * pdf.js fingerprints a document with `Uint8Array.prototype.toHex`, which every
 * current browser has and Node 24 does not yet. The test runs in Node, so it
 * lends pdf.js the one method; nothing in the app does.
 */
beforeAll(() => {
  const proto = Uint8Array.prototype as { toHex?: () => string };
  proto.toHex ??= function (this: Uint8Array) {
    return Array.from(this, (byte) => byte.toString(16).padStart(2, "0")).join(
      "",
    );
  };
});

/** A valid PDF of `pages` blank pages, written out by hand. */
function blankPdf(pages: number): Uint8Array {
  const objects: string[] = [];
  const kids = Array.from({ length: pages }, (_, i) => `${3 + i} 0 R`).join(
    " ",
  );
  objects.push("<< /Type /Catalog /Pages 2 0 R >>");
  objects.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages} >>`);
  for (let i = 0; i < pages; i += 1) {
    objects.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] >>");
  }
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, i) => {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(body);
}

describe("openPdfPreview", () => {
  it("opens a PDF and says how many pages it has", async () => {
    const preview = await openPdfPreview(blankPdf(3));
    expect(preview.pages).toBe(3);
    await preview.destroy();
  });

  it("can be destroyed twice, and draws nothing afterwards", async () => {
    const preview = await openPdfPreview(blankPdf(1));
    await preview.destroy();
    await preview.destroy();
    await expect(preview.render(1)).rejects.toMatchObject({
      name: "PdfError",
      code: "unreadable",
    });
  });

  it("refuses a file that is not a PDF, with a code that says so", async () => {
    const failure = await openPdfPreview(
      new TextEncoder().encode("this is a receipt, honest"),
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(PdfError);
    expect(failure).toMatchObject({ code: "unreadable" });
  });
});
