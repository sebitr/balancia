import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { renderWithIntl } from "../../../tests/helpers/intl";
import { ImageViewer, type ViewerItem } from "./image-viewer";
import { usePdfPage, type PdfPageState } from "./use-pdf-page";

/**
 * A PDF in the viewer: drawn a page at a time, and zoomed like a photograph.
 *
 * pdf.js and its canvas are not what is under test here — jsdom has neither —
 * so the hook that draws a page is replaced by one that says what state it is
 * in. What is asserted is what the reader is shown for each, and that the
 * keys keep their jobs: ← → between attachments, Page Up and Page Down
 * between pages.
 */

vi.mock("./use-pdf-page", () => ({ usePdfPage: vi.fn() }));

const ITEMS: ViewerItem[] = [
  {
    id: "a",
    src: "/api/attachments/a/download",
    name: "till-slip.jpg",
    contentType: "image/jpeg",
  },
  {
    id: "p",
    src: "/api/attachments/p/download",
    name: "invoice.pdf",
    contentType: "application/pdf",
  },
];

function ready(
  pages: number,
): (src: string | null, page: number) => PdfPageState {
  return (src, page) =>
    src === null
      ? { status: "idle", url: null, pages: 0 }
      : { status: "ready", url: `blob:page-${page}`, pages };
}

function Harness({ start = 1 }: { start?: number }) {
  const [index, setIndex] = useState<number | null>(start);
  return (
    <ImageViewer
      items={ITEMS}
      index={index}
      onIndexChange={setIndex}
      onClose={() => setIndex(null)}
    />
  );
}

function picture(): HTMLImageElement {
  const element = document.querySelector<HTMLImageElement>(
    '[data-slot="image-viewer-stage"] img',
  );
  if (!element) throw new Error("no picture");
  return element;
}

beforeEach(() => {
  window.history.replaceState(null, "");
  vi.mocked(usePdfPage).mockReset();
  vi.mocked(usePdfPage).mockImplementation(ready(3));
});

describe("a PDF in the viewer", () => {
  it("is fetched only for a PDF, and shows the page the hook drew", async () => {
    renderWithIntl(<Harness start={0} />);
    // On the photograph nothing is asked of the PDF code.
    expect(usePdfPage).toHaveBeenLastCalledWith(null, 1);
    expect(picture()).toHaveAttribute("src", "/api/attachments/a/download");

    await userEvent.setup().keyboard("{ArrowRight}");
    expect(usePdfPage).toHaveBeenLastCalledWith(
      "/api/attachments/p/download",
      1,
    );
    expect(picture()).toHaveAttribute("src", "blob:page-1");
    expect(picture()).toHaveAttribute("alt", "invoice.pdf, page 1 of 3");
  });

  it("says it is loading until the page is drawn, and draws no picture meanwhile", () => {
    vi.mocked(usePdfPage).mockReturnValue({
      status: "loading",
      url: null,
      pages: 0,
    });
    renderWithIntl(<Harness />);

    expect(screen.getByRole("status")).toHaveTextContent("Loading the PDF");
    expect(
      document.querySelector('[data-slot="image-viewer-stage"] img'),
    ).toBeNull();
  });

  it("turns the page with Page Down and Page Up, and stops at either end", async () => {
    const user = userEvent.setup();
    renderWithIntl(<Harness />);
    expect(
      screen.getByText("Page 1 of 3", { exact: false }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Previous page" }),
    ).toBeDisabled();

    await user.keyboard("{PageDown}");
    expect(usePdfPage).toHaveBeenLastCalledWith(
      "/api/attachments/p/download",
      2,
    );
    expect(picture()).toHaveAttribute("src", "blob:page-2");

    await user.keyboard("{PageDown}{PageDown}");
    expect(picture()).toHaveAttribute("src", "blob:page-3");
    expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();

    await user.keyboard("{PageUp}");
    expect(picture()).toHaveAttribute("src", "blob:page-2");
  });

  it("turns the page from its buttons too", async () => {
    const user = userEvent.setup();
    renderWithIntl(<Harness />);

    await user.click(screen.getByRole("button", { name: "Next page" }));
    expect(picture()).toHaveAttribute("src", "blob:page-2");
    await user.click(screen.getByRole("button", { name: "Previous page" }));
    expect(picture()).toHaveAttribute("src", "blob:page-1");
  });

  it("keeps ← and → for moving between attachments, and starts the next PDF at page one", async () => {
    const user = userEvent.setup();
    renderWithIntl(<Harness />);

    await user.keyboard("{PageDown}");
    expect(picture()).toHaveAttribute("src", "blob:page-2");

    await user.keyboard("{ArrowLeft}");
    expect(screen.getByRole("dialog")).toHaveAccessibleName("till-slip.jpg");

    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("dialog")).toHaveAccessibleName("invoice.pdf");
    expect(usePdfPage).toHaveBeenLastCalledWith(
      "/api/attachments/p/download",
      1,
    );
  });

  it("zooms a drawn page like any picture, and a new page starts at fit", async () => {
    const user = userEvent.setup();
    renderWithIntl(<Harness />);
    fireEvent.load(picture());

    await user.keyboard("+");
    expect(picture().style.transform).toContain("scale(1.5)");

    await user.keyboard("{PageDown}");
    expect(picture().style.transform).toContain("scale(1)");
  });

  it("offers no page controls for a one-page PDF", () => {
    vi.mocked(usePdfPage).mockImplementation(ready(1));
    renderWithIntl(<Harness />);

    expect(screen.queryByRole("button", { name: "Next page" })).toBeNull();
    expect(screen.queryByText(/Page 1 of/)).toBeNull();
    expect(picture()).toHaveAttribute("alt", "invoice.pdf");
  });

  it("says so, and offers the download, when the PDF cannot be drawn", () => {
    vi.mocked(usePdfPage).mockReturnValue({
      status: "failed",
      url: null,
      pages: 0,
    });
    renderWithIntl(<Harness />);

    expect(screen.getByRole("alert")).toHaveTextContent(
      "This PDF can’t be shown here.",
    );
    expect(
      screen.getAllByRole("link", { name: "Download" }).length,
    ).toBeGreaterThan(0);
  });

  it("draws a PDF's tile in the strip as a document mark, not as a picture", () => {
    renderWithIntl(<Harness />);

    const strip = screen.getByRole("navigation", { name: "Images" });
    // The photograph's tile is a picture of it; the PDF's is not an <img>,
    // which would only ask for the whole file to fail at drawing it.
    expect(strip.querySelectorAll("img")).toHaveLength(1);
    expect(strip.querySelector("img")).toHaveAttribute(
      "src",
      "/api/attachments/a/download",
    );
  });
});
