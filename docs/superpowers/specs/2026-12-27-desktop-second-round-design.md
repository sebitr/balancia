# The desktop layout, second round

Mockups: <https://claude.ai/artifact/WQ3ssFVJw3MKxyHx3AaoJr> (private).

## Why

The first round gave a computer its own layout. Walking every screen of it at
1024, 1280, 1440 and 1920 pixels found places where the phone still shows
through (sheets with a drag handle, "tap to open"), where the frame loses the
reader (four of a group's screens light no tab, and an entry removes the
group's header), and where room is spent badly (cut-off words beside an empty
column, a form that scrolls because of a gap in it).

**Goals.** Every group screen says where it is. Nothing is cut off that has
room. Nothing that opens on a computer looks like a phone's sheet. Common
screens fit without scrolling at 1440 by 900.

**Not goals.** Moving anything below 1024 pixels, except the three fixes to
shared content (5, 6 and 7). New features. The public pages.

**It has failed if** a phone screen moves, typed data is lost, a balance loses
its sign or its word, or a screen loses its page title for a screen reader.

## Approaches

- A. Fix the small faults and leave the frame alone. Cheapest; four screens
  stay outside the tabs.
- **B. Fix the faults, and widen the tabs to six with Settle up as a button in
  the header. Picked.**
- C. Move the group's screens into the side menu. One place for everything,
  but the menu is already a list of groups, and it would grow with each one.

## The work

Desktop means `lg` (1024px) and up.

1. **The menu fits under the demo banner.** The account button is visible at
   every height the menu supports, and a page shorter than the window does not
   scroll. With no banner nothing changes.
2. **Filters are a panel under their button.** From `lg` the "More filters"
   sheet is a popover anchored to its button, with every group of filters in
   view and no drag handle or "tap to open". The toolbar loses its own Add
   button, because the menu's is always there, and holds one row at 1280.
3. **The other sheets are dialogs on a computer**, through `desk` on
   `SheetContent`, wherever a computer can open them.
4. **Transactions columns hold what they say.** In the demo groups nothing in
   Category, Paid by or Split is cut off at 1280, 1440 or 1920. The
   description takes the slack, and gives way first.
5. **A chart starts at the first entry.** With no start date picked, the first
   bar is the period of the first entry in the group. Gaps after it are still
   drawn, and totals and averages do not change.
6. **"Since your last visit" is what other people did.** The reader's own
   actions are left out by the query, before its limit. With nothing left the
   card does not show.
7. **Everybody who paid is amber,** the reader included, and "You" shows the
   reader's own initial rather than a Y.
8. **The palette reaches the group's screens.** Inside a group it offers
   Transactions, People, Statistics, Activity, Recurring, Settle up and
   Settings. The key beside "Add an expense" lines up with the others.
9. **The settings menu stays in view.** Every section shows at 900 pixels high,
   and the menu holds while the pane beside it scrolls. A shorter window
   scrolls the menu on its own.
10. **Adding an expense fits.** The gap under the amount goes, "Say it" shares
    a row, and a split between three people fits at 1440 by 900.
11. **Six tabs and a button.** Overview, Transactions, People, Statistics,
    Activity, Settings. Settle up is a button in the header, lit on its own
    screen and absent from the overview, whose card already has it. Recurring
    belongs to Transactions. An entry and a person keep the group's header. The
    phone's bar keeps the four it has.
12. **One line per repayment, and no title said twice.** Settle up lists each
    repayment on a line with its action at the end. A screen whose tab says its
    name keeps its title for screen readers only. The overview drops the links
    the tabs now carry, and its card says "Your position" and "You get back" or
    "You owe".
13. **The words and the records.** English, French and German; `DESIGN.md`, the
    design system pages, and the item in `todo/`.

What this reverses from the first round: four tabs, a settings menu that
scrolled away, and a second Add button on Transactions.

## Testing

Each change carries unit or component tests for its rule. Layout that only a
browser can prove (1, 4, 9, 10, 11) is checked by the end-to-end suite or by
measuring the running demo at the widths above, in English, French and German
where a label's length matters.
