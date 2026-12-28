import type { ComponentProps, ReactNode } from "react";
import { ChevronRight, Download, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { HubLink } from "./hub-link";

/**
 * A row in a settings card, and the shape the whole hub is built from.
 *
 * The value on the right is the point of it. A row that reads
 * "Notifications · All on" answers the question most visits were opened to
 * ask, so the majority of them end without a tap — which is the whole argument
 * for a hub of summaries over three long pages of controls.
 *
 * The icon sits in a tinted tile rather than loose against the label: at 16px
 * a lucide stroke has no weight of its own next to 15px text, and the tile is
 * what gives the column its left edge. Dividers start at that edge too, inset
 * past the tile, so the eye reads a list of labels rather than a stack of
 * boxes.
 */

/** The tile, shared by rows that link and rows that only display. */
function IconTile({
  icon: Icon,
  accent,
  tone,
}: {
  icon: LucideIcon;
  accent?: boolean;
  tone?: "destructive";
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-7.5 shrink-0 items-center justify-center rounded-md",
        // One row in the hub is tinted, and only one: the way you are paid is
        // the only destination there that is about money leaving somebody
        // else's account rather than about how this one is set up.
        accent
          ? "bg-primary/18 text-primary-ink"
          : tone === "destructive"
            ? "bg-destructive/10 text-destructive-ink"
            : "bg-wash-3",
        // The desk's menu draws the bare icon, all of them in the row's ink.
        "in-data-[slot=settings-menu]:size-4 in-data-[slot=settings-menu]:rounded-none in-data-[slot=settings-menu]:bg-transparent in-data-[slot=settings-menu]:text-current",
      )}
    >
      <Icon className="size-4" strokeWidth={1.9} />
    </span>
  );
}

interface RowContent {
  readonly icon?: LucideIcon;
  readonly label: string;
  /**
   * The live value, computed from current state. Absent where there is none.
   * Words, or something that draws only words: a date counting down.
   */
  readonly summary?: ReactNode;
  /**
   * The rest of a summary, which only the phone's row has room for: the desk's
   * menu says `summary` and stops.
   */
  readonly detail?: string;
  /**
   * A summary that is not words — the overlapping payment marks, an accent
   * dot before the theme's name. Drawn instead of `summary`, and left
   * un-truncated, because a ring around a tile is what `truncate` would clip.
   */
  readonly trailing?: ReactNode;
  /**
   * A sentence under the label, wrapped over as many lines as it needs. For the
   * one row that explains itself; a *value* belongs in `summary`, which stays
   * on the label's line and is not meant to wrap.
   */
  readonly description?: string;
  /** A badge after the label — "Admin" on the administration row. */
  readonly badge?: ReactNode;
  /** Tints the icon tile with the accent. The payouts row, and only it. */
  readonly accent?: boolean;
  /** For the one row on a screen that cannot simply be pressed back. */
  readonly tone?: "destructive";
}

function RowBody({
  icon,
  label,
  summary,
  detail,
  description,
  trailing,
  badge,
  accent,
  tone,
  chevron,
  htmlFor,
}: RowContent & {
  chevron: boolean;
  /** The control at the row's end, which its label then names. */
  htmlFor?: string;
}) {
  const Label = htmlFor ? "label" : "span";
  return (
    <>
      {icon && <IconTile icon={icon} accent={accent} tone={tone} />}
      {/* Label and summary share one line while they both fit, and the summary
          drops to a second line when they do not.

          Shortening each a little was the previous rule, and it produced rows
          where neither half could be read: French "Connexion et sécurité"
          wants 153px of the 134 it was given, and its "Aucune clé d'accès"
          wants 113 of 99, so the row rendered as two ellipses in a trench
          coat. Wrapping is what `flex-wrap` plus an unshrinkable summary buys:
          a row that fits is untouched and stays 44px tall, and only a row that
          genuinely cannot fit pays a second line — at which point the label
          has the full width and stops truncating at all.

          The label keeps `flex-auto` so that, on the one-line rows, its growth
          is still what pushes the summary to the right edge. */}
      <span className="flex min-w-0 flex-auto flex-wrap items-center gap-x-3 gap-y-0.5">
        <span className="flex min-w-0 flex-auto items-center gap-2">
          <Label
            htmlFor={htmlFor}
            className={cn(
              "truncate text-sm font-medium",
              tone === "destructive" && "text-destructive-ink",
            )}
          >
            {label}
          </Label>
          {badge}
        </span>
        {!trailing && summary && (
          <span className="shrink-0 text-xs whitespace-nowrap text-muted-foreground">
            {summary}
            {detail && (
              <span className="in-data-[slot=settings-menu]:hidden">
                {" "}
                · {detail}
              </span>
            )}
          </span>
        )}
        {description && (
          <span className="basis-full text-xs text-pretty text-muted-foreground">
            {description}
          </span>
        )}
      </span>
      {trailing}
      {chevron && (
        <ChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground in-data-[slot=settings-menu]:hidden"
          strokeWidth={2}
        />
      )}
    </>
  );
}

/**
 * The row's padding and hit area.
 *
 * `min-h-11` is not decoration: every tappable row owes a finger 44px, and the
 * text alone does not always reach it. In the desk's menu the row is drawn
 * 40px high, so that the whole menu fits a window, and `tap-target` gives the
 * pointer the 44 back. Its focus ring is drawn inward there: the menu scrolls,
 * and would cut off one drawn around the row.
 */
const ROW_BOX = "flex min-h-11 w-full items-center gap-3 px-4 py-3.5 text-left";

const ROW = cn(
  "tap-target",
  ROW_BOX,
  "transition-colors hover:bg-wash-1 focus-visible:ring-3",
  "focus-visible:ring-ring focus-visible:outline-none focus-visible:-outline-offset-2",
  "in-data-[slot=settings-menu]:min-h-10 in-data-[slot=settings-menu]:rounded-xl in-data-[slot=settings-menu]:px-3 in-data-[slot=settings-menu]:py-1.5 in-data-[slot=settings-menu]:focus-visible:ring-inset",
);

/**
 * The row whose screen stands beside the hub, from `lg` up.
 *
 * A wash a step past the hover's, so the row being pointed at and the row
 * being shown never look alike — and a wash rather than the accent, because
 * the summary beside the label is muted ink and has to stay legible on it.
 * Hovering it keeps it as it is.
 */
const ROW_CURRENT = "bg-wash-3 hover:bg-wash-3";

/** A row that goes somewhere. */
export function SettingsLinkRow({
  href,
  ...content
}: RowContent & { href: string }) {
  return (
    <HubLink href={href} className={ROW} currentClassName={ROW_CURRENT}>
      <RowBody {...content} chevron />
    </HubLink>
  );
}

/** A row that does something here, rather than going anywhere. */
export function SettingsButtonRow({
  className,
  chevron = false,
  icon,
  label,
  summary,
  detail,
  description,
  trailing,
  badge,
  accent,
  tone,
  ...props
}: RowContent &
  ComponentProps<"button"> & {
    /** Set where the button opens a picker rather than acting at once. */
    chevron?: boolean;
  }) {
  return (
    <button type="button" className={cn(ROW, className)} {...props}>
      <RowBody
        icon={icon}
        label={label}
        summary={summary}
        detail={detail}
        description={description}
        trailing={trailing}
        badge={badge}
        accent={accent}
        tone={tone}
        chevron={chevron}
      />
    </button>
  );
}

/** A row that hands over a file. A plain anchor: the browser fetches it. */
export function SettingsDownloadRow({
  href,
  onClick,
  ...content
}: RowContent & { href: string; onClick?: () => void }) {
  return (
    <a href={href} download onClick={onClick} className={ROW}>
      <RowBody
        {...content}
        chevron={false}
        trailing={
          <Download
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground"
          />
        }
      />
    </a>
  );
}

/**
 * A row that opens nothing: something that is so and cannot be changed here,
 * or a switch, which is `trailing` and is named by the label through
 * `htmlFor`. Drawn without a hover or a chevron, so it does not ask for a tap.
 */
export function SettingsFactRow({
  htmlFor,
  ...content
}: RowContent & { htmlFor?: string }) {
  return (
    <div className={ROW_BOX}>
      <RowBody {...content} htmlFor={htmlFor} chevron={false} />
    </div>
  );
}

/**
 * A row carrying a control — a switch, a pill button — rather than a
 * destination. The control is the tap target, so the row itself is not one.
 */
export function SettingsControlRow({
  label,
  description,
  htmlFor,
  control,
  className,
}: {
  label: string;
  description?: string;
  /** Ties the label to the control, so tapping the words works too. */
  htmlFor?: string;
  control: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex min-h-11 items-start justify-between gap-4",
        className,
      )}
    >
      <div className="min-w-0 space-y-0.5">
        <label
          htmlFor={htmlFor}
          className="block text-sm font-medium text-pretty"
        >
          {label}
        </label>
        {description && (
          <p className="text-xs text-pretty text-muted-foreground">
            {description}
          </p>
        )}
      </div>
      <div className="shrink-0 pt-0.5">{control}</div>
    </div>
  );
}
