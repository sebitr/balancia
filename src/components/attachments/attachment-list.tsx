"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Download } from "lucide-react";
import { FileGlyph, FileRow, ROW } from "@/components/entries/detail-blocks";
import { fileKindOf } from "@/components/entries/file-meta";
import { cn } from "@/lib/utils";
import { AttachmentThumb } from "./attachment-thumb";
import { ImageViewer, type ViewerItem } from "./image-viewer";
import { RemoveReceiptButton } from "./remove-receipt-button";

/**
 * An entry's files, as rows: a photo or a PDF opens in the viewer, anything
 * else downloads.
 *
 * Rendered by a Server Component, so every prop is data — the words included,
 * worded on the server per row, since a function cannot cross that line. The
 * `details` beside the receipt is a node the server has already rendered.
 *
 * The viewer is handed the photos and PDFs only, so its index counts those: the
 * third row can be the viewer's second item when some other file sits above
 * it. Each row is mapped by id, never by its position in this list.
 */

export interface AttachmentListItem {
  readonly id: string;
  /** The authenticated download route, which is also the picture's source. */
  readonly href: string;
  readonly name: string;
  readonly contentType: string;
  /** "Image · 142 kB", already worded. */
  readonly meta: string;
  /** "View {name}", for the row that opens the viewer. */
  readonly viewLabel: string;
  /** "Download {name}", for the link beside it. */
  readonly downloadLabel: string;
}

export function AttachmentList({
  items,
  details,
  removal,
}: {
  items: readonly AttachmentListItem[];
  /**
   * Which entry these files belong to, when the reader may take one off it.
   * Absent, no row offers to: the server has already decided who may, so a
   * reader who may not is never shown a control that would be refused.
   */
  removal?: { readonly groupId: string; readonly expenseId: string };
  /** The entry, shown beside the receipt from `lg` up. */
  details?: React.ReactNode;
}) {
  const images = useMemo<ViewerItem[]>(
    () =>
      items
        .filter((item) => fileKindOf(item.contentType) !== "file")
        .map((item) => ({
          id: item.id,
          src: item.href,
          name: item.name,
          contentType: item.contentType,
        })),
    [items],
  );
  const positionOf = useMemo(
    () => new Map(images.map((image, index) => [image.id, index])),
    [images],
  );

  const [index, setIndex] = useState<number | null>(null);

  /*
   * Where focus goes back to when the viewer closes: the row that opened it,
   * whichever photo the reader had swiped on to by then.
   *
   * Radix's dialog returns focus to whatever was focused when it opened, and
   * the click focuses the row first so that is this row — Safari does not
   * focus a button on click. The effect is the same promise for a viewer
   * that closes without its dialog having taken focus at all.
   */
  const opener = useRef<HTMLButtonElement | null>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (index !== null) {
      wasOpen.current = true;
      return;
    }
    if (!wasOpen.current) return;
    wasOpen.current = false;
    const row = opener.current;
    if (row?.isConnected && document.activeElement !== row) {
      row.focus();
    }
  }, [index]);

  return (
    <>
      {items.map((item) => {
        const position = positionOf.get(item.id);
        if (position === undefined) {
          const row = (
            <FileRow
              key={item.id}
              href={item.href}
              name={item.name}
              meta={item.meta}
            />
          );
          if (!removal) return row;
          return (
            <div key={item.id} className="flex items-stretch">
              <div className="min-w-0 flex-1">{row}</div>
              <RemoveReceiptButton
                {...removal}
                attachmentId={item.id}
                name={item.name}
              />
            </div>
          );
        }
        return (
          <div key={item.id} className="flex min-h-[56px] items-stretch">
            <button
              type="button"
              aria-label={item.viewLabel}
              aria-haspopup="dialog"
              onClick={(event) => {
                opener.current = event.currentTarget;
                event.currentTarget.focus();
                setIndex(position);
              }}
              className={cn(
                ROW,
                "min-w-0 flex-1 gap-3 pr-1 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset active:bg-accent",
              )}
            >
              {fileKindOf(item.contentType) === "pdf" ? (
                // A PDF has no picture to scale, and asking the browser to
                // draw one would download the whole file to find that out.
                <span className="grid size-10 shrink-0 place-items-center rounded-[10px] bg-secondary text-muted-foreground">
                  <FileGlyph />
                </span>
              ) : (
                <AttachmentThumb
                  src={item.href}
                  alt={item.name}
                  className="size-10 rounded-[10px]"
                  fallback={<FileGlyph />}
                />
              )}
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-semibold">
                  {item.name}
                </span>
                <span className="text-2xs text-muted-foreground">
                  {item.meta}
                </span>
              </span>
            </button>
            {/* Downloading stays one press from the row, as it was before
                there was a viewer, and is its own target: a link, so the
                browser's own "save as" works on it too. */}
            <a
              href={item.href}
              download
              aria-label={item.downloadLabel}
              className="grid w-12 shrink-0 place-items-center pr-1.5 text-muted-foreground transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset active:bg-accent"
            >
              <Download aria-hidden="true" className="size-[18px]" />
            </a>
            {removal && (
              <RemoveReceiptButton
                {...removal}
                attachmentId={item.id}
                name={item.name}
              />
            )}
          </div>
        );
      })}

      {images.length > 0 && (
        <ImageViewer
          items={images}
          index={index}
          onIndexChange={setIndex}
          onClose={() => setIndex(null)}
          details={details}
        />
      )}
    </>
  );
}
