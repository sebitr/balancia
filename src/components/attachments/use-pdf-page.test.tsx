import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

import type { PdfPreview } from "@/lib/pdf/preview";
import { usePdfPage } from "./use-pdf-page";

/**
 * Getting a PDF's page onto the screen: fetch the file with the reader's
 * session, open it, draw the page asked for, and let go of all of it again.
 *
 * pdf.js itself is replaced — jsdom has no canvas to draw on — so what is
 * under test is the plumbing: that nothing is fetched for a file that is not a
 * PDF, that each page gets its own object URL and loses it, that a document is
 * destroyed when it is left, and that each way of failing says so.
 */

const openPdfPreview = vi.fn();
vi.mock("@/lib/pdf/preview", () => ({
  openPdfPreview: (...args: unknown[]) => openPdfPreview(...args),
}));

const SRC = "/api/groups/g1/attachments/p1";

function previewOf(pages: number): PdfPreview & {
  render: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
} {
  return {
    pages,
    render: vi.fn(async (number: number) => new Blob([`page ${number}`])),
    destroy: vi.fn(async () => undefined),
  };
}

let created = 0;
const createObjectURL = vi.fn(() => `blob:page-${++created}`);
const revokeObjectURL = vi.fn();

beforeEach(() => {
  created = 0;
  openPdfPreview.mockReset();
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]))),
  );
  Object.assign(URL, { createObjectURL, revokeObjectURL });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("usePdfPage", () => {
  it("fetches nothing for a file that is not a PDF", () => {
    const { result } = renderHook(() => usePdfPage(null, 1));

    expect(result.current).toEqual({ status: "idle", url: null, pages: 0 });
    expect(fetch).not.toHaveBeenCalled();
    expect(openPdfPreview).not.toHaveBeenCalled();
  });

  it("fetches with the reader's session, opens the file and draws the first page", async () => {
    const preview = previewOf(3);
    openPdfPreview.mockResolvedValue(preview);

    const { result } = renderHook(() => usePdfPage(SRC, 1));
    expect(result.current.status).toBe("loading");

    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(fetch).toHaveBeenCalledWith(SRC, { credentials: "same-origin" });
    expect(result.current).toEqual({
      status: "ready",
      url: "blob:page-1",
      pages: 3,
    });
    expect(preview.render).toHaveBeenCalledWith(1);
  });

  it("draws the page it is turned to and lets go of the one it leaves", async () => {
    const preview = previewOf(3);
    openPdfPreview.mockResolvedValue(preview);

    const { result, rerender } = renderHook(
      ({ page }) => usePdfPage(SRC, page),
      { initialProps: { page: 1 } },
    );
    await waitFor(() => expect(result.current.url).toBe("blob:page-1"));

    rerender({ page: 2 });
    // Never the old page under the new number.
    expect(result.current.status).toBe("loading");
    expect(result.current.url).toBeNull();
    await waitFor(() => expect(result.current.url).toBe("blob:page-2"));

    expect(revokeObjectURL).toHaveBeenCalledWith("blob:page-1");
    // Turning a page does not open the file again.
    expect(openPdfPreview).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps a page number past the end to the last page", async () => {
    const preview = previewOf(2);
    openPdfPreview.mockResolvedValue(preview);

    const { result } = renderHook(() => usePdfPage(SRC, 9));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(preview.render).toHaveBeenLastCalledWith(2);
  });

  it("releases the document and the page when it is left", async () => {
    const preview = previewOf(1);
    openPdfPreview.mockResolvedValue(preview);

    const { result, unmount } = renderHook(() => usePdfPage(SRC, 1));
    await waitFor(() => expect(result.current.status).toBe("ready"));

    unmount();
    expect(preview.destroy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:page-1");
  });

  it("destroys a document that finished opening after it was left", async () => {
    const preview = previewOf(1);
    let finish: (value: PdfPreview) => void = () => undefined;
    openPdfPreview.mockReturnValue(
      new Promise<PdfPreview>((resolve) => {
        finish = resolve;
      }),
    );

    const { unmount } = renderHook(() => usePdfPage(SRC, 1));
    await waitFor(() => expect(openPdfPreview).toHaveBeenCalled());
    unmount();
    finish(preview);

    await waitFor(() => expect(preview.destroy).toHaveBeenCalledTimes(1));
    expect(preview.render).not.toHaveBeenCalled();
  });

  it("fails when the file cannot be fetched", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("no", { status: 404 })),
    );

    const { result } = renderHook(() => usePdfPage(SRC, 1));
    await waitFor(() => expect(result.current.status).toBe("failed"));
    expect(openPdfPreview).not.toHaveBeenCalled();
  });

  it("fails when pdf.js cannot open it, a password-protected file included", async () => {
    openPdfPreview.mockRejectedValue(new Error("password"));

    const { result } = renderHook(() => usePdfPage(SRC, 1));
    await waitFor(() => expect(result.current.status).toBe("failed"));
    expect(result.current.url).toBeNull();
  });

  it("fails on the page that cannot be drawn, and not on the others", async () => {
    const preview = previewOf(2);
    preview.render.mockImplementation(async (number: number) => {
      if (number === 2) throw new Error("bad page");
      return new Blob(["page 1"]);
    });
    openPdfPreview.mockResolvedValue(preview);

    const { result, rerender } = renderHook(
      ({ page }) => usePdfPage(SRC, page),
      { initialProps: { page: 1 } },
    );
    await waitFor(() => expect(result.current.status).toBe("ready"));

    rerender({ page: 2 });
    await waitFor(() => expect(result.current.status).toBe("failed"));
    expect(result.current.pages).toBe(2);

    rerender({ page: 1 });
    await waitFor(() => expect(result.current.status).toBe("ready"));
  });
});
