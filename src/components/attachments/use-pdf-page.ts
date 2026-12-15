"use client";

import { useEffect, useState } from "react";
import type { PdfPreview } from "@/lib/pdf/preview";

/**
 * One page of a PDF attachment, as a picture the viewer can show.
 *
 * `src` is the authenticated download route. It is fetched with the reader's
 * session like any other request to it, opened with pdf.js, and the page asked
 * for is drawn to a PNG held as an object URL. Pdf.js is imported on first use,
 * so a reader who never opens a PDF never pays for its 1.1 MB.
 *
 * Two effects, because the two things change at different speeds: the doc
 * once per file, the page every time somebody turns it. Each throws away what
 * it made when it is replaced — the doc is destroyed, the object URL
 * revoked — and each ignores a result that arrives after that.
 *
 * Pass `null` for a file that is not a PDF and nothing is fetched.
 */

export interface PdfPageState {
  readonly status: "idle" | "loading" | "ready" | "failed";
  /** The drawn page, while `status` is `ready`. */
  readonly url: string | null;
  /** How many pages the file has; 0 until it is open. */
  readonly pages: number;
}

const IDLE: PdfPageState = { status: "idle", url: null, pages: 0 };
const LOADING: PdfPageState = { status: "loading", url: null, pages: 0 };

type Opened =
  | { readonly src: string; readonly preview: PdfPreview }
  | { readonly src: string; readonly failed: true };

type Drawn =
  | { readonly src: string; readonly page: number; readonly url: string }
  | { readonly src: string; readonly page: number; readonly failed: true };

export function usePdfPage(src: string | null, page: number): PdfPageState {
  const [opened, setOpened] = useState<Opened | null>(null);
  const [drawn, setDrawn] = useState<Drawn | null>(null);

  useEffect(() => {
    if (src === null) return;
    let cancelled = false;
    let preview: PdfPreview | null = null;

    (async () => {
      try {
        const response = await fetch(src, { credentials: "same-origin" });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = new Uint8Array(await response.arrayBuffer());
        const { openPdfPreview } = await import("@/lib/pdf/preview");
        const opening = await openPdfPreview(data);
        if (cancelled) {
          void opening.destroy();
          return;
        }
        preview = opening;
        setOpened({ src, preview: opening });
      } catch {
        if (!cancelled) setOpened({ src, failed: true });
      }
    })();

    return () => {
      cancelled = true;
      void preview?.destroy();
    };
  }, [src]);

  const doc =
    opened && opened.src === src && "preview" in opened ? opened.preview : null;
  const pages = doc?.pages ?? 0;
  const wanted = pages > 0 ? Math.min(Math.max(1, page), pages) : page;

  useEffect(() => {
    if (src === null || doc === null) return;
    let cancelled = false;
    let url: string | null = null;

    doc
      .render(wanted)
      .then((image) => {
        if (cancelled) return;
        url = URL.createObjectURL(image);
        setDrawn({ src, page: wanted, url });
      })
      .catch(() => {
        if (!cancelled) setDrawn({ src, page: wanted, failed: true });
      });

    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [src, doc, wanted]);

  if (src === null) return IDLE;
  if (opened?.src === src && "failed" in opened) {
    return { status: "failed", url: null, pages: 0 };
  }
  if (doc === null) return LOADING;
  if (drawn?.src === src && drawn.page === wanted) {
    return "failed" in drawn
      ? { status: "failed", url: null, pages }
      : { status: "ready", url: drawn.url, pages };
  }
  return { status: "loading", url: null, pages };
}
