import {
  PdfError,
  classify,
  loadPdfjs,
  openPdfTask,
  rasterizePage,
} from "./read-pdf";

/**
 * A PDF receipt, drawn a page at a time for somebody to look at.
 *
 * `readPdf` opens a document to find out what it says; this opens the same
 * document to show it. The file never goes to a browser plug-in or an
 * `<iframe>`: the attachment route answers `Content-Disposition: attachment`
 * under a `sandbox` policy so that a PDF can never run in the app's origin,
 * and that is a promise worth keeping. pdf.js parses the bytes instead, with
 * its scripting off, and the page comes out as a picture the viewer already
 * knows how to zoom.
 *
 * Pages are drawn when asked for, one at a time, so a 40-page statement costs
 * what its first page does until somebody turns to the next.
 */

/**
 * The longer side of a drawn page, in pixels.
 *
 * What a receipt photo is reduced to on its way up (see `receipt-image.ts`),
 * so a PDF and a photograph of the same slip zoom to the same sharpness.
 */
export const PREVIEW_SIDE = 2560;

export interface PdfPreview {
  /** How many pages the file has. At least one. */
  readonly pages: number;
  /** Page `number` (from 1) as a PNG. Rejects with a `PdfError`. */
  render(number: number): Promise<Blob>;
  /** Releases the document. Safe to call twice. */
  destroy(): Promise<void>;
}

/** Opens a PDF for viewing. Rejects with a `PdfError`. */
export async function openPdfPreview(data: Uint8Array): Promise<PdfPreview> {
  const pdfjs = await loadPdfjs();
  const task = openPdfTask(pdfjs, data);

  let document;
  try {
    document = await task.promise;
    if (document.numPages < 1) {
      throw new PdfError("empty", "That PDF has no pages");
    }
  } catch (failure) {
    await task.destroy().catch(() => undefined);
    throw classify(failure);
  }

  const pages = document.numPages;
  let destroyed = false;

  return {
    pages,
    async render(number) {
      if (destroyed) throw new PdfError("unreadable", "That PDF was closed");
      try {
        const page = await document.getPage(
          Math.min(Math.max(1, Math.trunc(number)), pages),
        );
        return await rasterizePage(page, PREVIEW_SIDE);
      } catch (failure) {
        throw classify(failure);
      }
    },
    async destroy() {
      if (destroyed) return;
      destroyed = true;
      await task.destroy();
    },
  };
}
