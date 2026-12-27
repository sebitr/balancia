import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowLeft, X } from "lucide-react";
import { POP } from "@/components/motion/transitions";
import { cn } from "@/lib/utils";

/**
 * The line a screen opens with: what this is, and the way back out of it.
 *
 * One row, and the arrow is part of the title rather than a control floating
 * above it — the settings hub's screens were drawn this way first and it is
 * the shape every pushed screen now uses. A "← Back" button on its own line
 * said only that there was a way back; it never said where you had landed, and
 * it cost a whole row to say it.
 *
 * Two shapes, and which one you get follows from the arrow:
 *
 *   with a back arrow — the title is a row label beside it, `text-base`, the
 *     way a native stack titles a screen it pushed.
 *   without one — the title is the page's own name and gets the room to say
 *     so, `text-2xl`.
 *
 * One exception, on a desk only: under a group's header (`underGroup`) the
 * pushed screen's title is a step larger, being the page's own heading
 * standing under the group's name rather than a row in a phone's stack.
 *
 * So a screen does not choose a size; it says whether it is somewhere you
 * arrived from somewhere else. Which is also why the back link always carries
 * `POP`: this is the way *out*, and it is the one motion that never depends on
 * where the link points.
 *
 * The header carries no padding of its own. It sits in whatever column its
 * screen already has — `<Screen>`'s for a page inside the app shell, and the
 * settings surface's own gutter for the screens that draw to the top edge —
 * and `className` is where a surface that needs to stick, or to clear a safe
 * area, says so.
 */
export function PageHeader({
  title,
  titleUntil,
  back,
  badge,
  trailing,
  meta,
  underGroup = false,
  className,
}: {
  /**
   * What this screen is. Omitted only by a screen that opens with a hero
   * naming itself — repeating the name a centimetre above it is not a title,
   * it is an echo.
   */
  title?: string;
  /**
   * `"lg"` draws the title below `lg` only, for a screen that a lit tab or
   * button above already names from there up. Saying it twice wastes a line,
   * but the screen keeps its heading for a screen reader, so the words are
   * hidden from the eye alone. With nothing else on the row, the whole header
   * steps out of the layout and leaves no gap behind.
   */
  titleUntil?: "lg";
  /**
   * The way back. Its label is what a screen reader announces on the arrow.
   *
   * `until: "lg"` draws the arrow below `lg` only, for a screen whose way back
   * stands beside it from there up — a settings screen, with the hub as the
   * pane to its left. Without the arrow the screen is no longer somewhere you
   * arrived from, so from `lg` its title leads, as it does in a header that
   * never had an arrow.
   */
  back?: { href: string; label: string; until?: "lg" };
  /**
   * A chip that belongs to the title, drawn straight after the words rather
   * than at the far end of the row: it says what the title names, so it reads
   * with the title and not with the controls.
   */
  badge?: ReactNode;
  /** A control at the far end of the row. `<PageHeaderClose>`, or nothing. */
  trailing?: ReactNode;
  /**
   * A line of facts under the title — a date, who paid, a category — drawn
   * from `lg` up only.
   *
   * A phone's header is the one row this component is built around, and the
   * screen under it already says each of those facts in its own place. A
   * desk window has the width to state them where the reader's eye lands
   * first, beside the actions the header carries there too, so the line is
   * the desktop's addition and nothing below `lg` changes.
   */
  meta?: ReactNode;
  /**
   * The screen is one thing inside a group, with the group's header drawn
   * above it from `lg` up. Said by the screen rather than worked out here: the
   * other pushed screens have no such header and keep the row label.
   */
  underGroup?: boolean;
  className?: string;
}) {
  const leadsFromLg = back?.until === "lg";
  const hiddenFromLg = titleUntil === "lg";
  // Nothing left to draw from `lg`: the arrow is gone too and no control or
  // fact shares the row.
  const emptyFromLg =
    hiddenFromLg && (!back || leadsFromLg) && !badge && !trailing && !meta;

  // The title and its badge, as one row whatever else the header holds.
  const heading =
    title === undefined ? null : (
      // The title takes only the width its words need, so a badge sits
      // against them; the row it shares carries the `flex-1`, which is what
      // still pushes a trailing control to the far end.
      <div
        className={cn(
          "flex min-w-0 items-center gap-2",
          meta ? !hiddenFromLg && "lg:min-h-8.5" : "flex-1",
        )}
      >
        <h1
          className={cn(
            "min-w-0 truncate font-heading font-semibold",
            back ? "text-base" : "text-2xl tracking-tight",
            leadsFromLg && "lg:text-2xl lg:tracking-tight",
            underGroup && "lg:text-xl",
            hiddenFromLg && "lg:sr-only",
          )}
        >
          {title}
        </h1>
        {badge}
      </div>
    );

  return (
    <header
      className={cn(
        "flex items-center gap-2",
        // Two lines beside the arrow: the arrow and the actions stay on the
        // title's line rather than floating between the two.
        // With the title gone the facts are the row, level with its control.
        meta && !hiddenFromLg && "lg:items-start",
        emptyFromLg && "lg:sr-only",
        className,
      )}
    >
      {back && (
        <Link
          href={back.href}
          transitionTypes={POP}
          aria-label={back.label}
          className={cn(
            "tap-target flex size-8.5 shrink-0 items-center justify-center rounded-full text-foreground transition-colors hover:bg-wash-2 focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none",
            leadsFromLg && "lg:hidden",
          )}
        >
          <ArrowLeft aria-hidden="true" className="size-4.5" />
        </Link>
      )}

      {/* Untitled, the row still has to hold its height and push the trailing
          control to the far end, so the space stays even when nothing fills it. */}
      {heading === null ? (
        <span aria-hidden="true" className="min-h-8.5 flex-1" />
      ) : meta ? (
        <div className="flex min-w-0 flex-1 flex-col">
          {heading}
          <div className="hidden min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground lg:flex">
            {meta}
          </div>
        </div>
      ) : (
        heading
      )}

      {trailing}
    </header>
  );
}

/**
 * The way out of a surface, rather than back one step inside it.
 *
 * Filled where the arrow is bare, because it does something different: an
 * arrow returns to the screen behind this one, a ✕ closes the whole surface.
 * Settings is the only place that has one.
 *
 * It moves as the arrow does, a `POP`. Closing uncovers the screen the surface
 * was opened over — the one the avatar pushed it from — so it is the way back
 * out, whatever it points at.
 */
export function PageHeaderClose({
  href,
  label,
}: {
  href: string;
  label: string;
}) {
  return (
    <Link
      href={href}
      transitionTypes={POP}
      aria-label={label}
      className="tap-target flex size-8.5 shrink-0 items-center justify-center rounded-full bg-wash-2 text-foreground transition-colors hover:bg-wash-4 focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none"
    >
      <X aria-hidden="true" className="size-4" strokeWidth={2.2} />
    </Link>
  );
}
