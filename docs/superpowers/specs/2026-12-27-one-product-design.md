# The same thing drawn the same way

A pass over every desktop screen after #672, measured rather than judged by
eye. The layout holds; what is left is drift, where one screen draws a thing
differently from the next. "Desktop" is `lg` (1024px) and up. Below it only
the corners, the headings and the dark bars change.

## Approaches

1. **Name each thing once and hold it with a test** (chosen). Corners and
   headings drifted because each screen was transcribed from its own drawing;
   without a check they would drift again.
2. Correct the outliers by hand. Fewer lines, and the same list in six months.

## What changes

1. **Corners.** A card is `rounded-xl`. Every other corner is on a step;
   `radius-scale.test.ts` holds it.
2. **Headings.** Two styles. A section on the page is `SECTION_HEADING`:
   `text-sm font-medium`, sentence case, in the text colour. A label over a
   group inside a card, a sheet or a menu is `LABEL`: `text-2xs font-semibold
tracking-[0.08em]`, capitals, muted. Both live in `ui/section-heading.ts`.
   A card's own title keeps the Title style.
3. **Activity.** From `lg`: one line per event across the page, the person's
   face at the start, the time in a column at the end, each day a card.
4. **Buttons.** In a card from `lg`, a button is as wide as its words.
5. **Earlier versions** stands under the group's header and lights Settings.
   Import and merge do not: they are forms, and tabs are a way to lose one.
6. **People.** The table and the group link start on one line; the sentence
   above the table moves under it.
7. **Edges.** A text button at the end of a heading ends where the card under
   it ends. A caption outside a card starts where the card starts.
8. **Spending.** A category's name is not cut while there is room, and every
   bar clears 3:1 against its card, in every theme.
9. **The menu** no longer disagrees with the server's HTML as it wakes up.
