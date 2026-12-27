/**
 * The two ways a screen names what follows, kept here so that they stay two:
 * drawn screen by screen, they had drifted to a dozen trackings and weights.
 */

/**
 * The heading of a section standing on the page itself, outside any card.
 * Written in sentence case.
 */
export const SECTION_HEADING = "text-sm font-medium";

/**
 * The label over a group inside a card, a sheet, a popover or a menu. The
 * capitals and the muted ink keep it from reading as the group's first row.
 */
export const LABEL =
  "text-2xs font-semibold tracking-[0.08em] text-muted-foreground uppercase";

/**
 * `LABEL` again, for a heading that is only a label inside the desk's settings
 * menu. Spelled out because Tailwind cannot put a variant on a constant.
 */
export const LABEL_IN_SETTINGS_MENU =
  "in-data-[slot=settings-menu]:text-2xs in-data-[slot=settings-menu]:font-semibold in-data-[slot=settings-menu]:tracking-[0.08em] in-data-[slot=settings-menu]:text-muted-foreground in-data-[slot=settings-menu]:uppercase";
