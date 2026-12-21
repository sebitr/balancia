"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * A photo attachment, drawn small.
 *
 * The original, scaled by the browser: there are no thumbnails on the server,
 * and a receipt is already redrawn to at most 2560px on its way up (see
 * `components/expenses/receipt-image.ts`), so the cost of the full file is
 * bounded. `loading="lazy"` keeps a long list of them from all arriving at
 * once.
 *
 * Until it has arrived the square is a quiet wash, and if it never does — a
 * HEIC outside Safari, a file gone from storage — the square shows `fallback`
 * instead of a broken-image icon: the row then reads exactly as a file row
 * always has.
 */
export function AttachmentThumb({
  src,
  alt,
  fallback,
  className,
}: {
  src: string;
  /** The file's name: what the picture is, for a reader who cannot see it. */
  alt: string;
  /** Drawn in the same square when the picture cannot be. */
  fallback: React.ReactNode;
  /** The square's size and radius. */
  className?: string;
}) {
  const [state, setState] = useState<"loading" | "loaded" | "failed">(
    "loading",
  );
  const imageRef = useRef<HTMLImageElement>(null);

  // A picture already in the cache can finish before hydration attaches the
  // handlers below, and then neither of them ever fires.
  useLayoutEffect(() => {
    const image = imageRef.current;
    if (!image?.complete) return;
    setState(image.naturalWidth > 0 ? "loaded" : "failed");
  }, []);

  return (
    <span
      data-state={state}
      className={cn(
        "relative grid shrink-0 place-items-center overflow-hidden bg-secondary text-muted-foreground",
        state === "loading" && "animate-pulse motion-reduce:animate-none",
        className,
      )}
    >
      {state === "failed" ? (
        fallback
      ) : (
        // A plain <img>: the route is authenticated by the session cookie and
        // answers `no-store`, which is not something the image optimiser is
        // for, and there is nothing to resize that the browser cannot.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          ref={imageRef}
          src={src}
          alt={alt}
          loading="lazy"
          decoding="async"
          draggable={false}
          onLoad={() => setState("loaded")}
          onError={() => setState("failed")}
          className={cn(
            "size-full object-cover",
            state === "loading" && "opacity-0",
          )}
        />
      )}
    </span>
  );
}
