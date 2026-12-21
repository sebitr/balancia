import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ImageViewerProps } from "./image-viewer";
import { AttachmentList, type AttachmentListItem } from "./attachment-list";

/* The bin is written elsewhere and tested there; here it is a stand-in that
   shows which row it was given. */
vi.mock("./remove-receipt-button", () => ({
  RemoveReceiptButton: ({
    attachmentId,
    expenseId,
    name,
  }: {
    attachmentId: string;
    expenseId: string;
    name: string;
  }) => (
    <button type="button" data-expense={expenseId}>
      Remove {name} ({attachmentId})
    </button>
  ),
}));

/*
 * The viewer is written elsewhere; here it is a stand-in that shows what it
 * was handed and offers the two ways out it is given.
 */
vi.mock("./image-viewer", () => ({
  ImageViewer: ({
    items,
    index,
    onIndexChange,
    onClose,
    details,
  }: ImageViewerProps) =>
    index === null ? null : (
      <div role="dialog" aria-label="viewer">
        <p data-testid="showing">
          {index}:{items[index]?.name}
        </p>
        <ul data-testid="items">
          {items.map((item) => (
            <li key={item.id}>{item.name}</li>
          ))}
        </ul>
        <div data-testid="details">{details}</div>
        <button type="button" onClick={() => onIndexChange(index + 1)}>
          next
        </button>
        <button type="button" onClick={onClose}>
          close
        </button>
      </div>
    ),
}));

const item = (
  id: string,
  name: string,
  contentType: string,
): AttachmentListItem => ({
  id,
  href: `/api/groups/g1/attachments/${id}`,
  name,
  contentType,
  meta: "Image · 120 kB",
  viewLabel: `View ${name}`,
  downloadLabel: `Download ${name}`,
});

/** A PDF between two photos, and a file the viewer cannot show at the end. */
const MIXED = [
  item("a", "dinner.jpg", "image/jpeg"),
  item("b", "invoice.pdf", "application/pdf"),
  item("c", "taxi.png", "image/png"),
  item("d", "notes.txt", "text/plain"),
];

describe("an entry's files", () => {
  it("hands the viewer the photos and the PDF, and opens it on the row pressed", async () => {
    const user = userEvent.setup();
    render(<AttachmentList items={MIXED} details={<p>the expense</p>} />);

    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(screen.getByRole("button", { name: "View taxi.png" }));

    // The text file is not in it, so the order is the list's own.
    expect(screen.getByTestId("showing")).toHaveTextContent("2:taxi.png");
    const handed = within(screen.getByTestId("items")).getAllByRole("listitem");
    expect(handed.map((li) => li.textContent)).toEqual([
      "dinner.jpg",
      "invoice.pdf",
      "taxi.png",
    ]);
    expect(screen.getByTestId("details")).toHaveTextContent("the expense");
  });

  it("opens the first photo at the start", async () => {
    const user = userEvent.setup();
    render(<AttachmentList items={MIXED} />);

    await user.click(screen.getByRole("button", { name: "View dinner.jpg" }));
    expect(screen.getByTestId("showing")).toHaveTextContent("0:dinner.jpg");
  });

  it("follows the viewer when it moves on to another photo", async () => {
    const user = userEvent.setup();
    render(<AttachmentList items={MIXED} />);

    await user.click(screen.getByRole("button", { name: "View dinner.jpg" }));
    await user.click(screen.getByRole("button", { name: "next" }));
    expect(screen.getByTestId("showing")).toHaveTextContent("1:invoice.pdf");
  });

  it("opens a PDF in the viewer, and keeps its download a link of its own", async () => {
    const user = userEvent.setup();
    render(<AttachmentList items={MIXED} />);

    await user.click(screen.getByRole("button", { name: "View invoice.pdf" }));
    expect(screen.getByTestId("showing")).toHaveTextContent("1:invoice.pdf");
    await user.click(screen.getByRole("button", { name: "close" }));

    const download = screen.getByRole("link", { name: "Download invoice.pdf" });
    expect(download).toHaveAttribute("href", "/api/groups/g1/attachments/b");
    expect(download).toHaveAttribute("download");
  });

  it("closes, and gives focus back to the row that opened it", async () => {
    const user = userEvent.setup();
    render(<AttachmentList items={MIXED} />);

    const row = screen.getByRole("button", { name: "View dinner.jpg" });
    await user.click(row);
    // Swiped on to the next photo before closing: still the row pressed.
    await user.click(screen.getByRole("button", { name: "next" }));
    await user.click(screen.getByRole("button", { name: "close" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(row).toHaveFocus();
  });

  it("keeps a photo's download a link of its own, beside the row", () => {
    render(<AttachmentList items={MIXED} />);

    const download = screen.getByRole("link", { name: "Download taxi.png" });
    expect(download).toHaveAttribute("href", "/api/groups/g1/attachments/c");
    expect(download).toHaveAttribute("download");
    // Not inside the button: two targets, not one nested in the other.
    expect(
      screen.getByRole("button", { name: "View taxi.png" }),
    ).not.toContainElement(download);
  });

  it("leaves any other file downloading as before", () => {
    render(<AttachmentList items={MIXED} />);

    const link = screen.getByRole("link", { name: /notes\.txt/ });
    expect(link).toHaveAttribute("href", "/api/groups/g1/attachments/d");
    expect(link).toHaveAttribute("download");
    expect(screen.queryByRole("button", { name: "View notes.txt" })).toBeNull();
  });

  it("draws each photo as a thumbnail of the same route, named by its file", () => {
    render(<AttachmentList items={MIXED} />);

    const thumb = screen.getByAltText("taxi.png");
    expect(thumb.tagName).toBe("IMG");
    expect(thumb).toHaveAttribute("src", "/api/groups/g1/attachments/c");
    expect(thumb).toHaveAttribute("loading", "lazy");
    expect(thumb).toHaveAttribute("decoding", "async");
    // Only the two photos have one: a PDF has no picture to scale, and asking
    // for one would download the whole file to find that out.
    expect(document.querySelectorAll("img")).toHaveLength(2);
    expect(screen.queryByAltText("invoice.pdf")).toBeNull();
  });

  it("falls back to the file mark when a photo will not draw", () => {
    render(<AttachmentList items={MIXED} />);

    const thumb = screen.getByAltText("dinner.jpg");
    const square = thumb.parentElement as HTMLElement;
    expect(square).toHaveAttribute("data-state", "loading");

    fireEvent.error(thumb);

    expect(screen.queryByAltText("dinner.jpg")).toBeNull();
    expect(square).toHaveAttribute("data-state", "failed");
    expect(square.querySelector("svg")).not.toBeNull();
    // The row still opens the viewer: the photo may yet draw there.
    expect(
      screen.getByRole("button", { name: "View dinner.jpg" }),
    ).toBeInTheDocument();
  });

  it("shows the photo once it has arrived", () => {
    render(<AttachmentList items={MIXED} />);

    const thumb = screen.getByAltText("taxi.png");
    fireEvent.load(thumb);
    expect(thumb.parentElement).toHaveAttribute("data-state", "loaded");
    expect(thumb).not.toHaveClass("opacity-0");
  });

  it("renders no viewer at all when there is nothing it can show", () => {
    render(<AttachmentList items={[MIXED[3]]} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("link")).toHaveAttribute("download");
  });
});

describe("taking a file off the entry", () => {
  it("offers a bin on every row, photos and other files alike, once told which entry", () => {
    render(
      <AttachmentList
        items={MIXED}
        removal={{ groupId: "g1", expenseId: "e1" }}
      />,
    );

    for (const [id, name] of [
      ["a", "dinner.jpg"],
      ["b", "invoice.pdf"],
      ["c", "taxi.png"],
      ["d", "notes.txt"],
    ]) {
      expect(
        screen.getByRole("button", { name: `Remove ${name} (${id})` }),
      ).toHaveAttribute("data-expense", "e1");
    }
  });

  it("offers none to a reader who may not, and the rows are as they were", () => {
    render(<AttachmentList items={MIXED} />);

    expect(screen.queryByRole("button", { name: /^Remove/ })).toBeNull();
    expect(
      screen.getByRole("button", { name: "View dinner.jpg" }),
    ).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Download taxi.png" }),
    ).toBeVisible();
  });
});
