"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Download,
  ExternalLink,
  FileText,
  FileX,
  ImageOff,
  Minus,
  Plus,
  XIcon,
} from "lucide-react";

import { cn } from "@/lib/utils";
import { DialogOverlay } from "@/components/ui/dialog";
import { useOpeningFocus } from "@/components/ui/opening-focus";
import { fileKindOf } from "@/components/entries/file-meta";
import {
  NO_INSETS,
  PAN_STEP,
  clamp,
  stepIndex,
  type Insets,
  type Size,
} from "./pan-zoom-math";
import { usePdfPage } from "./use-pdf-page";
import { SETTLE_MS, usePanZoom } from "./use-pan-zoom";

/** One attachment the viewer can show: a photo, or a PDF drawn page by page. */
export interface ViewerItem {
  readonly id: string;
  /** The authenticated download route; the same one the download link uses. */
  readonly src: string;
  readonly name: string;
  readonly contentType: string;
}

export interface ImageViewerProps {
  readonly items: readonly ViewerItem[];
  /** The item on show, or `null` while the viewer is closed. */
  readonly index: number | null;
  readonly onIndexChange: (index: number) => void;
  readonly onClose: () => void;
  /** The expense beside the receipt, from `lg` up. */
  readonly details?: ReactNode;
}

/**
 * A receipt photo, full screen, on plum.
 *
 * The viewer is dark in both themes. A photo of a till slip is mostly white
 * paper, and on cream it has no edge; on the brand's darkest plum it does, and
 * so does every other photo. Its controls are white on that plum for the same
 * reason, which is why they are drawn here rather than borrowed from `Button`,
 * whose rings and hovers are tuned for the app's own surfaces.
 *
 * It is a Base UI dialog underneath, so the focus trap, Escape, the scroll lock
 * and focus going back to whatever opened it all come from there.
 * What is added:
 *
 *  - gestures, in `use-pan-zoom.ts`, and their arithmetic in
 *    `pan-zoom-math.ts`;
 *  - the keyboard: ← → between pictures, + − 0 for the zoom, and the arrows
 *    pan instead once zoomed in;
 *  - Back closes it. On a phone the viewer looks like a screen, so Back is
 *    what people press to leave it, and leaving the expense instead would be
 *    the wrong screen gone. See `useBackCloses`.
 *
 * `details` is drawn once. Below `lg` it sits under the thumbnails at the
 * foot of the screen; from `lg` it is the right-hand panel. CSS moves it,
 * because drawing it twice with one copy hidden would hand a screen reader
 * two of it.
 */
export function ImageViewer({
  items,
  index,
  onIndexChange,
  onClose,
  details,
}: ImageViewerProps): ReactNode {
  const open = index !== null && items.length > 0;

  useBackCloses(open, onClose);
  const restoreFocus = useFocusReturn(open);

  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      {open ? (
        <ViewerSurface
          items={items}
          index={clamp(index, 0, items.length - 1)}
          onIndexChange={onIndexChange}
          onClose={onClose}
          details={details}
          returnFocusTo={restoreFocus}
        />
      ) : null}
    </DialogPrimitive.Root>
  );
}

/** The brand's darkest plum: the same behind a photo in either theme. */
const SCRIM = "bg-[#1c0d22]";

/**
 * The viewer's own controls: white on plum, a 44px target, and a white ring
 * for focus — the accent's ring is tuned for cream and card surfaces, and the
 * default accent is plum, which on plum is no ring at all.
 */
const CONTROL =
  "inline-flex size-11 shrink-0 items-center justify-center rounded-full text-white outline-none transition-colors hover:bg-white/10 focus-visible:ring-3 focus-visible:ring-white disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-5";

/** How a picture eases back to rest after a gesture or a step of the zoom. */
const EASE = `transform ${SETTLE_MS}ms cubic-bezier(0.2,0,0,1)`;

interface SurfaceProps {
  readonly items: readonly ViewerItem[];
  readonly index: number;
  readonly onIndexChange: (index: number) => void;
  readonly onClose: () => void;
  readonly details?: ReactNode;
  readonly returnFocusTo: () => HTMLElement | true;
}

type Status = "loading" | "loaded" | "failed";

function ViewerSurface({
  items,
  index,
  onIndexChange,
  onClose,
  details,
  returnFocusTo,
}: SurfaceProps) {
  const { surfaceRef, initialFocus } = useOpeningFocus();
  const t = useTranslations("attachmentViewer");
  const tCommon = useTranslations("common");
  const format = useFormatter();
  const item = items[index];
  const count = items.length;
  const hasPrevious = index > 0;
  const hasNext = index < count - 1;
  const hasDetails = details !== undefined && details !== null;

  // What is known of the picture on show. Keyed by id, so moving to another
  // starts it loading without an effect to reset anything.
  const [media, setMedia] = useState<{
    id: string;
    status: Status;
    natural: Size;
  }>({ id: "", status: "loading", natural: { width: 0, height: 0 } });
  // A PDF is drawn to a picture, a page at a time, and the picture is what
  // everything below zooms. Its pages are not items: ← → still move between
  // attachments, and Page Up and Page Down turn the page.
  const isPdf = fileKindOf(item.contentType) === "pdf";
  const [turned, setTurned] = useState({ id: "", page: 1 });
  // Arriving at a file, however it is arrived at, is arriving at its first
  // page, as it is arriving at a photograph at fit.
  if (turned.id !== item.id) setTurned({ id: item.id, page: 1 });
  const requested = turned.id === item.id ? turned.page : 1;
  const pdf = usePdfPage(isPdf ? item.src : null, requested);
  const pageCount = isPdf ? pdf.pages : 0;
  const page = clamp(requested, 1, Math.max(1, pageCount));
  const mediaKey = isPdf ? `${item.id}#${page}` : item.id;
  const pictureSrc = isPdf ? pdf.url : item.src;

  const seen =
    media.id === mediaKey
      ? media
      : {
          id: mediaKey,
          status: "loading" as Status,
          natural: { width: 0, height: 0 },
        };
  const current = {
    ...seen,
    status: (isPdf && pdf.status === "failed"
      ? "failed"
      : isPdf && pdf.status !== "ready"
        ? "loading"
        : seen.status) as Status,
  };

  const turnPage = useCallback(
    (direction: -1 | 1) => {
      const next = clamp(page + direction, 1, Math.max(1, pageCount));
      if (next !== page) setTurned({ id: item.id, page: next });
    },
    [page, pageCount, item.id],
  );
  const hasPages = pageCount > 1;

  const [chrome, setChrome] = useState(true);

  const go = useCallback(
    (direction: -1 | 1) => {
      const next = stepIndex(index, direction, count);
      if (next !== index) onIndexChange(next);
    },
    [index, count, onIndexChange],
  );

  const {
    insets: chromeInsets,
    column: columnRef,
    top: topRef,
    foot: footRef,
    zoom: zoomRef,
    thumbnails: thumbnailsRef,
  } = useChromeInsets();

  const { stageRef, ...view } = usePanZoom({
    natural: current.natural,
    insets: chromeInsets,
    hasPrevious,
    hasNext,
    resetKey: mediaKey,
    onNavigate: go,
    onDismiss: onClose,
    onTap: () => setChrome((shown) => !shown),
    onTouchZoom: () => setChrome(false),
  });

  usePreloadNeighbours(items, index);

  const reducedMotion = useReducedMotion();
  const pulling = view.offset.y !== 0;
  const shrink = pulling ? 1 - (1 - view.scrim) * 0.25 : 1;
  // The fit box: the stage less the chrome over its top and bottom. The
  // picture, its skeleton and its failure card are all drawn in it.
  const box = {
    top: view.insets.top,
    height: `calc(100% - ${view.insets.top + view.insets.bottom}px)`,
  };
  const picture = {
    ...box,
    transform: `translate3d(${view.transform.x + view.offset.x}px, ${
      view.transform.y + view.offset.y
    }px, 0) scale(${view.transform.scale * shrink})`,
    transition: view.settling && !reducedMotion ? EASE : "none",
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (
      event.defaultPrevented ||
      event.altKey ||
      event.metaKey ||
      event.ctrlKey
    )
      return;
    const target = event.target as HTMLElement;
    if (target.closest("input, textarea, select, [contenteditable='true']"))
      return;
    switch (event.key) {
      case "ArrowLeft":
        if (view.zoomed) view.pan({ x: PAN_STEP, y: 0 });
        else go(-1);
        break;
      case "ArrowRight":
        if (view.zoomed) view.pan({ x: -PAN_STEP, y: 0 });
        else go(1);
        break;
      case "ArrowUp":
        if (!view.zoomed) return;
        view.pan({ x: 0, y: PAN_STEP });
        break;
      case "ArrowDown":
        if (!view.zoomed) return;
        view.pan({ x: 0, y: -PAN_STEP });
        break;
      case "+":
      case "=":
        view.zoomIn();
        break;
      case "-":
      case "_":
        view.zoomOut();
        break;
      case "0":
        view.fit();
        break;
      case "PageUp":
        if (!hasPages) return;
        turnPage(-1);
        break;
      case "PageDown":
        if (!hasPages) return;
        turnPage(1);
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  const hidden = !chrome;
  const fade = cn(
    "transition-opacity duration-200 motion-reduce:transition-none",
    hidden && "pointer-events-none opacity-0",
  );

  return (
    <DialogPrimitive.Portal>
      <DialogOverlay
        className={cn(
          SCRIM,
          "supports-backdrop-filter:backdrop-blur-none motion-reduce:animate-none",
        )}
        style={{ opacity: view.scrim }}
      />
      <DialogPrimitive.Popup
        ref={surfaceRef}
        initialFocus={initialFocus}
        data-slot="image-viewer"
        data-chrome={chrome ? "shown" : "hidden"}
        onKeyDown={onKeyDown}
        finalFocus={returnFocusTo}
        // Somebody tabbing to a control the viewer had faded out sees it come
        // back rather than focusing something invisible.
        onFocusCapture={(event) => {
          if (event.target !== event.currentTarget) setChrome(true);
        }}
        className={cn(
          "fixed inset-0 z-50 text-white outline-none",
          hasDetails && "lg:grid lg:grid-cols-[minmax(0,1fr)_340px]",
        )}
      >
        <DialogPrimitive.Description className="sr-only">
          {t("description", { total: count })}
        </DialogPrimitive.Description>

        <div
          ref={columnRef}
          data-slot="image-viewer-column"
          className="absolute inset-0 overflow-hidden lg:relative lg:inset-auto lg:h-dvh"
        >
          <div
            ref={stageRef}
            data-slot="image-viewer-stage"
            data-zoomed={view.zoomed ? "" : undefined}
            className={cn(
              "absolute inset-0 touch-none overflow-hidden select-none",
              view.zoomed
                ? "cursor-grab active:cursor-grabbing"
                : "cursor-zoom-in",
            )}
          >
            {current.status === "loading" ? (
              <div
                role="status"
                className="absolute inset-x-0 flex items-center justify-center p-10"
                style={box}
              >
                <span className="sr-only">
                  {isPdf ? t("loadingPdf") : t("loading")}
                </span>
                <div className="aspect-[3/4] max-h-full w-2/3 max-w-sm rounded-xl bg-white/10 motion-safe:animate-pulse" />
              </div>
            ) : null}

            {current.status === "failed" ? (
              <div
                role="alert"
                className="absolute inset-x-0 flex flex-col items-center justify-center gap-3 p-8 text-center"
                style={box}
              >
                {isPdf ? (
                  <FileX aria-hidden className="size-10 text-white/60" />
                ) : (
                  <ImageOff aria-hidden className="size-10 text-white/60" />
                )}
                <p className="text-base font-medium">
                  {isPdf ? t("unavailablePdf") : t("unavailable")}
                </p>
                <p className="max-w-xs text-sm text-white/70">
                  {t("unavailableHint")}
                </p>
                <a
                  href={item.src}
                  download={item.name}
                  className="mt-2 inline-flex h-11 items-center gap-2 rounded-full bg-white px-5 text-sm font-medium text-[#1c0d22] outline-none focus-visible:ring-3 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-[#1c0d22]"
                >
                  <Download aria-hidden className="size-4" />
                  {t("download")}
                </a>
              </div>
            ) : pictureSrc ? (
              /* An authenticated download route, zoomed past its own size:
                 nothing for the image optimiser to resize, and it could not
                 fetch the route with the reader's session anyway. */
              // eslint-disable-next-line @next/next/no-img-element -- as above
              <img
                key={mediaKey}
                src={pictureSrc}
                alt={
                  hasPages
                    ? t("pageAlt", {
                        name: item.name,
                        current: page,
                        total: pageCount,
                      })
                    : item.name
                }
                draggable={false}
                decoding="async"
                onLoad={(event) => {
                  const image = event.currentTarget;
                  setMedia({
                    id: mediaKey,
                    status: "loaded",
                    natural: {
                      width: image.naturalWidth,
                      height: image.naturalHeight,
                    },
                  });
                }}
                onError={() =>
                  setMedia({
                    id: mediaKey,
                    status: "failed",
                    natural: { width: 0, height: 0 },
                  })
                }
                className={cn(
                  "pointer-events-none absolute inset-x-0 w-full object-contain will-change-transform",
                  current.status === "loaded" ? "opacity-100" : "opacity-0",
                  "transition-opacity duration-200 motion-reduce:transition-none",
                )}
                style={picture}
              />
            ) : null}
          </div>

          <header
            ref={topRef}
            data-slot="image-viewer-top"
            className={cn(
              "absolute inset-x-0 top-0 flex items-center gap-1 bg-linear-to-b from-[#1c0d22] to-transparent px-2 pt-[max(0.5rem,env(safe-area-inset-top))] pb-6",
              fade,
            )}
          >
            <DialogPrimitive.Close className={CONTROL}>
              <XIcon aria-hidden />
              <span className="sr-only">{tCommon("close")}</span>
            </DialogPrimitive.Close>
            <div className="min-w-0 flex-1 px-1">
              <DialogPrimitive.Title className="truncate text-sm font-medium">
                {item.name}
              </DialogPrimitive.Title>
              {count > 1 || hasPages ? (
                <p
                  className="text-xs text-white/70 tabular-nums"
                  aria-live="polite"
                >
                  {[
                    count > 1
                      ? t("counter", { current: index + 1, total: count })
                      : null,
                    hasPages
                      ? t("page", { current: page, total: pageCount })
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              ) : null}
            </div>
            {hasPages ? (
              <>
                <button
                  type="button"
                  onClick={() => turnPage(-1)}
                  disabled={page <= 1}
                  aria-label={t("previousPage")}
                  aria-keyshortcuts="PageUp"
                  className={CONTROL}
                >
                  <ChevronUp aria-hidden />
                </button>
                <button
                  type="button"
                  onClick={() => turnPage(1)}
                  disabled={page >= pageCount}
                  aria-label={t("nextPage")}
                  aria-keyshortcuts="PageDown"
                  className={CONTROL}
                >
                  <ChevronDown aria-hidden />
                </button>
              </>
            ) : null}
            <a
              href={item.src}
              download={item.name}
              className={CONTROL}
              aria-label={t("download")}
            >
              <Download aria-hidden />
            </a>
            <a
              href={item.src}
              target="_blank"
              rel="noopener"
              className={cn(
                CONTROL,
                "hidden w-auto gap-2 px-3 text-sm lg:inline-flex",
              )}
            >
              <ExternalLink aria-hidden className="size-4!" />
              {t("openOriginal")}
            </a>
          </header>

          {count > 1 ? (
            <>
              <button
                type="button"
                onClick={() => go(-1)}
                disabled={!hasPrevious}
                aria-label={t("previous")}
                className={cn(
                  CONTROL,
                  "absolute top-1/2 left-4 hidden -translate-y-1/2 bg-white/10 lg:inline-flex",
                  fade,
                )}
              >
                <ChevronLeft aria-hidden />
              </button>
              <button
                type="button"
                onClick={() => go(1)}
                disabled={!hasNext}
                aria-label={t("next")}
                className={cn(
                  CONTROL,
                  "absolute top-1/2 right-4 hidden -translate-y-1/2 bg-white/10 lg:inline-flex",
                  fade,
                )}
              >
                <ChevronRight aria-hidden />
              </button>
            </>
          ) : null}

          <div
            ref={zoomRef}
            data-slot="image-viewer-zoom"
            className={cn(
              // The row is as wide as the stage, so it lets presses through to
              // the picture everywhere but on the pill itself.
              "pointer-events-none absolute inset-x-0 bottom-6 hidden flex-col items-center gap-2 lg:flex",
              fade,
            )}
          >
            <div
              role="group"
              aria-label={t("zoom")}
              className={cn(
                "flex items-center gap-1 rounded-full bg-[#1c0d22]/90 p-1 shadow-lg ring-1 ring-white/15",
                chrome && "pointer-events-auto",
              )}
            >
              <button
                type="button"
                onClick={view.zoomOut}
                disabled={!view.zoomed}
                aria-label={t("zoomOut")}
                aria-keyshortcuts="-"
                className={CONTROL}
              >
                <Minus aria-hidden />
              </button>
              <button
                type="button"
                onClick={view.fit}
                aria-label={t("fitLabel")}
                aria-keyshortcuts="0"
                className={cn(
                  CONTROL,
                  "w-auto min-w-16 px-3 text-sm tabular-nums",
                )}
              >
                {view.zoomed
                  ? format.number(view.transform.scale, {
                      style: "percent",
                      maximumFractionDigits: 0,
                    })
                  : t("fit")}
              </button>
              <button
                type="button"
                onClick={view.zoomIn}
                aria-label={t("zoomIn")}
                aria-keyshortcuts="+"
                className={CONTROL}
              >
                <Plus aria-hidden />
              </button>
            </div>
            <p aria-hidden className="text-xs text-white/60">
              {count > 1 ? (
                <>
                  <Key>←</Key> <Key>→</Key> {t("keysBrowse")}
                  <span className="px-2">·</span>
                </>
              ) : null}
              <Key>{t("escapeKey")}</Key> {t("keysClose")}
            </p>
          </div>

          {view.zoomed && hidden ? (
            <p
              aria-hidden
              className="pointer-events-none absolute inset-x-0 top-[max(1rem,env(safe-area-inset-top))] mx-auto w-fit rounded-full bg-[#1c0d22]/80 px-3 py-1 text-xs text-white/80 tabular-nums lg:hidden"
            >
              {t("zoomedHint", { scale: view.transform.scale })}
            </p>
          ) : null}
        </div>

        {count > 1 || hasDetails ? (
          <div
            ref={footRef}
            data-slot="image-viewer-foot"
            className={cn(
              "absolute inset-x-0 bottom-0 flex flex-col gap-3 bg-linear-to-t from-[#1c0d22] via-[#1c0d22]/90 to-transparent px-4 pt-8 pb-[max(1rem,env(safe-area-inset-bottom))]",
              "lg:static lg:h-dvh lg:overflow-y-auto lg:border-l lg:border-white/10 lg:bg-[#25122d] lg:bg-none lg:p-5",
              fade,
              "lg:pointer-events-auto lg:opacity-100",
              // Without a panel there is no box to draw from `lg`; the
              // thumbnails inside place themselves on the stage.
              !hasDetails && "lg:contents",
            )}
          >
            {count > 1 ? (
              <nav
                ref={thumbnailsRef}
                data-slot="image-viewer-thumbnails"
                aria-label={t("thumbnails")}
                className={cn(
                  // From `lg` the strip sits at the stage's foot, left of
                  // the zoom pill, and fades with the rest of the chrome; the
                  // panel it lives in on a phone does not.
                  "lg:absolute lg:bottom-6 lg:left-6 lg:max-w-[calc(50%-10rem)] lg:transition-opacity lg:duration-200 lg:motion-reduce:transition-none",
                  hidden && "lg:pointer-events-none lg:opacity-0",
                )}
              >
                <ul className="-mx-1 flex gap-2 overflow-x-auto px-1 py-1">
                  {items.map((thumb, position) => (
                    <li key={thumb.id} className="shrink-0">
                      <button
                        type="button"
                        onClick={() => onIndexChange(position)}
                        aria-label={t("show", { name: thumb.name })}
                        aria-current={position === index ? "true" : undefined}
                        className={cn(
                          "block size-12 overflow-hidden rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-white",
                          position === index
                            ? "ring-2 ring-primary ring-offset-2 ring-offset-white"
                            : "opacity-60 hover:opacity-100",
                        )}
                      >
                        {fileKindOf(thumb.contentType) === "pdf" ? (
                          // Drawing a page for every tile would open every PDF
                          // at once; a document glyph says what it is.
                          <span className="grid size-full place-items-center bg-white/10 text-white/80">
                            <FileText aria-hidden className="size-5" />
                          </span>
                        ) : (
                          // eslint-disable-next-line @next/next/no-img-element -- as above
                          <img
                            src={thumb.src}
                            alt=""
                            draggable={false}
                            loading="lazy"
                            decoding="async"
                            className="size-full object-cover"
                          />
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
              </nav>
            ) : null}
            {hasDetails ? (
              <section aria-label={t("details")} className="text-foreground">
                {details}
              </section>
            ) : null}
          </div>
        ) : null}
      </DialogPrimitive.Popup>
    </DialogPrimitive.Portal>
  );
}

/**
 * How much of the stage the chrome covers, measured rather than assumed.
 *
 * The top bar's height is fixed but the foot's is not: on a phone it holds
 * the thumbnails and the expense's summary card, which is as tall as what the
 * expense has to say. So each piece is watched with a ResizeObserver and the
 * insets are read off where it actually lies over the stage. A piece that is
 * not drawn (`display: none`, as the zoom pill is on a phone) has no box, and
 * one that sits beside the stage rather than over it (the panel from `lg`)
 * does not overlap it; neither counts.
 *
 * Only layout is read, never opacity, so the insets do not move when the
 * chrome fades — which is what keeps the picture still when it does.
 */
function useChromeInsets() {
  const [column, setColumn] = useState<HTMLElement | null>(null);
  const [top, setTop] = useState<HTMLElement | null>(null);
  const [foot, setFoot] = useState<HTMLElement | null>(null);
  const [zoom, setZoom] = useState<HTMLElement | null>(null);
  const [thumbnails, setThumbnails] = useState<HTMLElement | null>(null);
  const [insets, setInsets] = useState<Insets>(NO_INSETS);

  useEffect(() => {
    if (!column) return;
    const measure = () => {
      const stage = column.getBoundingClientRect();
      const over = (element: HTMLElement | null) => {
        if (!element) return null;
        const rect = element.getBoundingClientRect();
        const drawn = rect.width > 0 && rect.height > 0;
        const across = rect.left < stage.right && rect.right > stage.left;
        return drawn && across ? rect : null;
      };
      const header = over(top);
      const nextTop = header
        ? clamp(header.bottom - stage.top, 0, stage.height)
        : 0;
      let nextBottom = 0;
      for (const element of [foot, zoom, thumbnails]) {
        const rect = over(element);
        // Only what sits in the stage's lower half is chrome at its foot.
        if (!rect || rect.top <= stage.top + stage.height / 2) continue;
        nextBottom = Math.max(nextBottom, stage.bottom - rect.top);
      }
      setInsets((previous) =>
        previous.top === nextTop && previous.bottom === nextBottom
          ? previous
          : { top: nextTop, bottom: nextBottom },
      );
    };
    const observer = new ResizeObserver(measure);
    for (const element of [column, top, foot, zoom, thumbnails]) {
      if (element) observer.observe(element);
    }
    // The first measure is a frame away, as an observer's would be, so it
    // reads the layout the browser has just made rather than setting state
    // in the effect itself.
    const frame = requestAnimationFrame(measure);
    window.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [column, top, foot, zoom, thumbnails]);

  return {
    insets,
    column: setColumn,
    top: setTop,
    foot: setFoot,
    zoom: setZoom,
    thumbnails: setThumbnails,
  };
}

function Key({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded-md px-1 font-mono text-2xs text-white/80 ring-1 ring-white/25">
      {children}
    </kbd>
  );
}

/**
 * Focus goes back to whatever opened the viewer.
 *
 * A dialog returns focus to its own `Trigger`, and this one has none: it is
 * opened by whichever thumbnail or row the call site draws, and by the time it
 * closes there is nothing left of it to remember which that was. So the element holding focus when it opens is kept,
 * and handed focus again on the way out.
 *
 * A layout effect, because Base UI moves focus into the dialog only once every
 * one of those has run: this one still sees the opener focused.
 */
function useFocusReturn(open: boolean): () => HTMLElement | true {
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const active = document.activeElement;
    opener.current =
      active instanceof HTMLElement && active !== document.body ? active : null;
  }, [open]);
  return useCallback(() => {
    const target = opener.current;
    opener.current = null;
    return target?.isConnected ? target : true;
  }, []);
}

/** History-state key marking the entry the viewer pushed. */
export const HISTORY_KEY = "__balanciaImageViewer";

/**
 * Back closes the viewer, and closing the viewer takes back its history entry.
 *
 * Opening pushes one entry, marked with this viewer's id, at the same address.
 * Back pops it: the `popstate` finds the marker gone and closes the viewer,
 * and the expense underneath is still there. Closing any other way — Escape,
 * the ✕, a swipe down — leaves the marked entry on top, and the cleanup goes
 * back over it once, so a later Back leaves the expense rather than reopening
 * nothing. By then the listener is gone, so that `history.back()` does not
 * close the viewer a second time.
 *
 * React's strict mode runs an effect, its cleanup and the effect again on
 * mount. The cleanup therefore waits a microtask and goes back only if no
 * later run has claimed the entry, and a run that finds its marker already on
 * top does not push another.
 */
function useBackCloses(open: boolean, onClose: () => void) {
  const token = useId();
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  const generation = useRef(0);

  useEffect(() => {
    if (!open) return;
    const runs = generation;
    const mine = ++runs.current;
    const ours = () =>
      (window.history.state as Record<string, unknown> | null)?.[
        HISTORY_KEY
      ] === token;

    if (!ours()) {
      // No address: the entry is the same page. Next copies its own router
      // state into it, so Forward back onto it is a traversal it knows.
      window.history.pushState({ [HISTORY_KEY]: token }, "");
    }

    const onPopState = () => {
      if (ours()) return;
      close.current();
    };
    window.addEventListener("popstate", onPopState);

    return () => {
      window.removeEventListener("popstate", onPopState);
      queueMicrotask(() => {
        if (runs.current !== mine) return;
        if (ours()) window.history.back();
      });
    };
  }, [open, token]);
}

/**
 * Fetch the pictures either side of this one while nothing else is happening,
 * so a swipe lands on a picture rather than on a skeleton.
 */
function usePreloadNeighbours(items: readonly ViewerItem[], index: number) {
  useEffect(() => {
    // A PDF is not a picture the browser can preload; it is opened when it
    // is arrived at.
    const neighbours = [items[index - 1], items[index + 1]].filter(
      (item): item is ViewerItem =>
        item !== undefined && fileKindOf(item.contentType) !== "pdf",
    );
    if (neighbours.length === 0) return;
    const load = () => {
      for (const item of neighbours) {
        const image = new Image();
        image.decoding = "async";
        image.src = item.src;
      }
    };
    if (typeof window.requestIdleCallback === "function") {
      const handle = window.requestIdleCallback(load, { timeout: 2000 });
      return () => window.cancelIdleCallback(handle);
    }
    const handle = setTimeout(load, 300);
    return () => clearTimeout(handle);
  }, [items, index]);
}

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function subscribeToMotion(onChange: () => void): () => void {
  const media = window.matchMedia(REDUCED_MOTION);
  media.addEventListener?.("change", onChange);
  return () => media.removeEventListener?.("change", onChange);
}

/** Whether the reader asked for less motion; the server assumes not. */
function useReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribeToMotion,
    () => window.matchMedia(REDUCED_MOTION).matches,
    () => false,
  );
}
