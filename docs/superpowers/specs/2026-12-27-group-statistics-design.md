# Group statistics, reworked

Mockup: https://claude.ai/artifact/VG3hA8997RwZvVobzchZDQ (approved, tooltips included).

## Why

The page showed nine cards of equal weight and answered nothing first. Several
figures were wrong or empty: the per-person figure divided a year by 12 while
the chart beside it divided by 13 bars, a growth of 3,287% was printed as if it
meant something, "0.0%" stood next to a real amount, "longest stretch
unsettled" was the group's age, and an old trip opened on an empty year.
Nothing on it could be opened.

## Goals

- Say what the group spent and what made it that much, before anything else.
- Every figure that is made of entries opens those entries.
- One divisor and one set of dates for everything on the screen.
- A five-entry trip gets a short page, not nine cards about nothing.

## Non-goals

- Filtering the whole page by a pressed bar or category (approach C).
- The per-person statistics screen and `GET /api/groups/:id/stats`. Both keep
  the figures they have.

## Approaches

- **A. Fix the cards.** Correct the figures, leave the layout. Cheapest; the
  page still answers nothing first.
- **B. The mockup. Picked.** One main card, then where the money went, who
  paid, and the largest expenses.
- **C. B plus cross-filtering.** Later, if B is used.

## The page

1. **Period.** The dates in words, and a control: 3 months, 12 months, a
   calendar year, all time. "12 months" is this month and the eleven before, so
   it draws twelve bars. It opens on 12 months, or on all time when those hold
   nothing. No control when every period would say the same.
2. **Main card.** Total over a double rule; one or two sentences (which one or
   two months made most of it; how it compares with the same dates one period
   earlier, only if the group existed for all of that period); the reader's
   share and what they paid. Then the chart, the pressed bar's readout, and
   four facts: per person and month, an ordinary month (the median), income,
   repayments.
3. **Chart.** Linear, `--chart-1`. A pointer or keyboard focus shows a tooltip
   with the month, its number of expenses, its amount and, when one entry is at
   least half of it, that entry. A touch shows the readout instead. Pressing a
   bar moves the readout, which links to that month's expenses.
4. **Where the money went.** Ranked bars. When one category is over 80%, it is
   open on its subcategories and the others fold into one line.
5. **Who paid.** Paid as a bar, their share as a tick on it, the difference in
   words. A total that the rows add up to. A link to today's balances.
6. **Largest expenses.** Five, and a link to all of them, largest first.

Under three bars, or up to seven entries, there is no chart, no facts and no
list of largest expenses.

## Rules it keeps

- Currencies never add up. More than one gets a switch that shows each total.
- Repayments and income are never spending.
- No amount here is a balance, so none is green or red, and none is the accent.
- The period and currency live in the address, so Back from an entry returns to
  the same view.
- A link says a number of expenses only when the list it opens will hold that
  number: the list has no currency filter, so a group with several gets none.

## Removed

Rhythm, records, the median entry, "Net of income", "Open", the trend
percentage, and the separate flows card.
