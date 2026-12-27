# Searching a long list keeps up with the typing, and a phone downloads less

Merged: 2026-12-27 in #662

The search field waited for every row to be drawn again before showing a letter,
and lost letters typed quickly. It now runs ahead of the list, and dates and
amounts are written by formatters made once. Home on a phone fetches the two
most recently used groups ahead rather than every one in view, and the category
keyword list goes only to the form that guesses with it.

What is left is the cost of the others: a group that was not fetched ahead takes
about twice as long to open on a slow phone.
